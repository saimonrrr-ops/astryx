// Copyright (c) Meta Platforms, Inc. and affiliates.

import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type {AddressInfo} from 'node:net';
import {extname, resolve, sep} from 'node:path';
import {z} from 'zod';
import type {ChatEvent} from '../shared/events.ts';
import type {Conversation} from './conversation.ts';
import type {Store} from './store.ts';

const VITE_DEV_PORT = 5173;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_CONVERSATIONS = 20;

const MessageBody = z.object({text: z.string().trim().min(1).max(8000)});
const ConfirmationBody = z.object({approved: z.boolean()});
const ItemPatch = z.strictObject({
  text: z.string().trim().min(1).max(2000).optional(),
  done: z.boolean().optional(),
});

const CONTENT_TYPE: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AppDeps {
  store: Store;
  newConversation: () => Pick<Conversation, 'send'>;
  distDir: string;
}

export function createApp({store, newConversation, distDir}: AppDeps): Server {
  const conversations = new Map<
    string,
    {conversation: Pick<Conversation, 'send'>; busy: boolean}
  >();
  const confirmations = new Map<string, (approved: boolean) => void>();

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = error instanceof HttpError ? error.status : 500;
      const message =
        error instanceof HttpError ? error.message : '処理に失敗しました。';
      sendJson(res, status, {message});
    });
  });

  /** Stops other sites from using this server through the user's browser. */
  function assertLocal(req: IncomingMessage) {
    const {port} = server.address() as AddressInfo;
    const hosts = [port, VITE_DEV_PORT].flatMap(p => [
      `127.0.0.1:${p}`,
      `localhost:${p}`,
    ]);
    const {host, origin} = req.headers;
    const originOk =
      origin === undefined || hosts.some(h => origin === `http://${h}`);
    if (!host || !hosts.includes(host) || !originOk) {
      throw new HttpError(
        403,
        'このパソコンのジャービス以外からは使えません。',
      );
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    assertLocal(req);
    const path = (req.url ?? '/').split('?')[0];
    const [root, collection, id, action] = path.split('/').slice(1);
    if (root !== 'api') {
      if (req.method !== 'GET') {
        throw new HttpError(404, '見つかりません。');
      }
      await sendFile(res, path);
      return;
    }
    const route = [req.method, collection, id && ':id', action]
      .filter(Boolean)
      .join(' ');
    switch (route) {
      case 'POST conversations':
        sendJson(res, 201, {id: createConversation(), warning: store.warning});
        return;
      case 'POST conversations :id messages':
        await chat(id, req, res);
        return;
      case 'POST confirmations :id': {
        const {approved} = await readBody(req, ConfirmationBody);
        const answer = confirmations.get(id);
        if (!answer) {
          throw new HttpError(404, 'この確認は終わっています。');
        }
        confirmations.delete(id);
        answer(approved);
        res.writeHead(204).end();
        return;
      }
      case 'GET items':
        sendJson(res, 200, store.list());
        return;
      case 'PATCH items :id': {
        const patch = await readBody(req, ItemPatch);
        if (!store.get(id)) {
          throw new HttpError(404, '項目が見つかりません。');
        }
        sendJson(res, 200, await store.update(id, patch));
        return;
      }
      case 'DELETE items :id':
        if (!(await store.remove(id))) {
          throw new HttpError(404, '項目が見つかりません。');
        }
        res.writeHead(204).end();
        return;
      default:
        throw new HttpError(404, '見つかりません。');
    }
  }

  function createConversation(): string {
    if (conversations.size >= MAX_CONVERSATIONS) {
      const idle = [...conversations].find(([, entry]) => !entry.busy);
      if (idle) {
        conversations.delete(idle[0]);
      }
    }
    const id = randomUUID();
    conversations.set(id, {conversation: newConversation(), busy: false});
    return id;
  }

  async function chat(id: string, req: IncomingMessage, res: ServerResponse) {
    const {text} = await readBody(req, MessageBody);
    const entry = conversations.get(id);
    if (!entry) {
      throw new HttpError(
        404,
        '会話が見つかりません。ページを開き直してください。',
      );
    }
    if (entry.busy) {
      throw new HttpError(409, '前のご依頼に応答しています。');
    }
    entry.busy = true;

    const controller = new AbortController();
    const asked = new Set<string>();
    res.on('close', () => controller.abort());
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.flushHeaders();
    const emit = (event: ChatEvent) => {
      if (!res.destroyed) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };
    const confirm = (summary: string) =>
      new Promise<boolean>(answer => {
        const confirmationId = randomUUID();
        asked.add(confirmationId);
        confirmations.set(confirmationId, answer);
        emit({type: 'confirm', id: confirmationId, summary});
      });
    controller.signal.addEventListener('abort', () =>
      asked.forEach(key => confirmations.delete(key)),
    );
    try {
      await entry.conversation.send(text, emit, confirm, controller.signal);
    } finally {
      entry.busy = false;
      res.end();
    }
  }

  async function sendFile(res: ServerResponse, urlPath: string) {
    const root = resolve(distDir);
    let content: Buffer;
    let file: string;
    try {
      const decoded = decodeURIComponent(urlPath);
      file = resolve(root, `.${decoded === '/' ? '/index.html' : decoded}`);
      if (!file.startsWith(root + sep)) {
        throw new Error('outside');
      }
      content = await readFile(file);
    } catch {
      throw new HttpError(404, '見つかりません。');
    }
    res.writeHead(200, {
      'content-type': CONTENT_TYPE[extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    res.end(content);
  }

  return server;
}

async function readBody<T>(
  req: IncomingMessage,
  schema: z.ZodType<T>,
): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw new HttpError(400, '内容が長すぎます。');
    }
    chunks.push(chunk);
  }
  try {
    return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new HttpError(400, '内容が正しくありません。');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}
