// Copyright (c) Meta Platforms, Inc. and affiliates.

import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {request as httpRequest, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ChatEvent} from '../shared/events.ts';
import {createApp} from './app.ts';
import type {Conversation} from './conversation.ts';
import {Store} from './store.ts';

type Send = Conversation['send'];

let dir: string;
let store: Store;
let server: Server;
let base: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jarvis-'));
  store = await Store.open(join(dir, 'store.json'));
  await mkdir(join(dir, 'dist'));
  await writeFile(join(dir, 'dist', 'index.html'), '<title>JARVIS</title>');
  await writeFile(join(dir, '.env'), 'SECRET');
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(dir, {recursive: true});
});

async function start(
  send: Send = async (_text, emit) => emit({type: 'done'}),
): Promise<string> {
  server = createApp({
    store,
    newConversation: () => ({send}),
    distDir: join(dir, 'dist'),
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const created = await post('/api/conversations');
  return ((await created.json()) as {id: string}).id;
}
const call = (method: string, path: string, body?: unknown) =>
  fetch(base + path, {
    method,
    headers: {'content-type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (path: string, body: unknown = {}) => call('POST', path, body);
const say = (id: string, text = 'こんにちは') =>
  post(`/api/conversations/${id}/messages`, {text});

function reader(response: Response) {
  const stream = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = '';
  return {
    async next(): Promise<ChatEvent> {
      while (!buffer.includes('\n\n')) {
        const {value, done} = await stream.read();
        if (done) {
          throw new Error('stream ended');
        }
        buffer += value;
      }
      const end = buffer.indexOf('\n\n');
      const event = JSON.parse(buffer.slice('data: '.length, end)) as ChatEvent;
      buffer = buffer.slice(end + 2);
      return event;
    },
    cancel: () => stream.cancel(),
  };
}

test('イベントを順に流す', async () => {
  const id = await start(async (text, emit) => {
    emit({type: 'text', delta: `「${text}」\nですね`});
    emit({type: 'done'});
  });
  const response = await say(id);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const events = reader(response);
  expect(await events.next()).toEqual({
    type: 'text',
    delta: '「こんにちは」\nですね',
  });
  expect(await events.next()).toEqual({type: 'done'});
});

test.each([true, false])('確認への答え %s が1回だけ届く', async approved => {
  const id = await start(async (_text, emit, confirm) => {
    emit({type: 'text', delta: String(await confirm('消しますか？'))});
    emit({type: 'done'});
  });
  const events = reader(await say(id));
  const asked = await events.next();
  expect(asked).toMatchObject({type: 'confirm', summary: '消しますか？'});
  const path = `/api/confirmations/${(asked as {id: string}).id}`;
  expect((await post(path, {approved: 'はい'})).status).toBe(400);
  expect((await post(path, {approved})).status).toBe(204);
  expect(await events.next()).toEqual({type: 'text', delta: String(approved)});
  expect((await post(path, {approved: true})).status).toBe(404);
});

test('接続を切ると中断が伝わり、確認にはもう答えられない', async () => {
  const aborted = Promise.withResolvers<void>();
  const id = await start(async (_text, emit, confirm, signal) => {
    signal.addEventListener('abort', () => aborted.resolve());
    void confirm('消しますか？');
    await aborted.promise;
    emit({type: 'done'});
  });
  const events = reader(await say(id));
  const asked = (await events.next()) as {id: string};
  await events.cancel();
  await aborted.promise;
  const late = await post(`/api/confirmations/${asked.id}`, {approved: true});
  expect(late.status).toBe(404);
});

test('応答中の2通目は409、終わればまた話せる', async () => {
  const gate = Promise.withResolvers<void>();
  const id = await start(async (_text, emit) => {
    emit({type: 'text', delta: 'あ'});
    await gate.promise;
    emit({type: 'done'});
  });
  const first = await say(id);
  expect((await say(id)).status).toBe(409);
  gate.resolve();
  await first.text();
  expect((await say(id)).status).toBe(200);
});

test.each(['', '   ', 'あ'.repeat(8001)])(
  '空または長すぎる発言は400',
  async text => {
    const id = await start();
    expect((await say(id, text)).status).toBe(400);
  },
);

test('ない会話は404、壊れたJSONは400', async () => {
  const id = await start();
  expect((await say('ない')).status).toBe(404);
  const broken = await fetch(`${base}/api/conversations/${id}/messages`, {
    method: 'POST',
    body: '{',
  });
  expect(broken.status).toBe(400);
});

test('一覧を取り、変え、消せる', async () => {
  await start();
  const item = await store.add('todo', '洗濯');
  expect(await (await call('GET', '/api/items')).json()).toEqual([item]);
  const patched = await call('PATCH', `/api/items/${item.id}`, {done: true});
  expect(await patched.json()).toEqual({...item, done: true});
  expect(
    (await call('PATCH', `/api/items/${item.id}`, {kind: 'x'})).status,
  ).toBe(400);
  expect((await call('PATCH', '/api/items/none', {done: true})).status).toBe(
    404,
  );
  expect((await call('DELETE', `/api/items/${item.id}`)).status).toBe(204);
  expect((await call('DELETE', `/api/items/${item.id}`)).status).toBe(404);
  expect(store.list()).toEqual([]);
});

function raw(path: string, headers: Record<string, string>) {
  return new Promise<{status: number; body: string}>((resolve, reject) => {
    const {port} = new URL(base);
    httpRequest({host: '127.0.0.1', port, path, headers}, async res => {
      let body = '';
      for await (const chunk of res) {
        body += chunk;
      }
      resolve({status: res.statusCode!, body});
    })
      .on('error', reject)
      .end();
  });
}

test('ほかのサイトからの呼び出しを拒む', async () => {
  await start();
  const {host} = new URL(base);
  expect((await raw('/api/items', {host: 'evil.example'})).status).toBe(403);
  expect(
    (await raw('/api/items', {host, origin: 'https://evil.example'})).status,
  ).toBe(403);
  expect((await raw('/api/items', {host, origin: base})).status).toBe(200);
});

test('画面を返し、外側のファイルは返さない', async () => {
  await start();
  const {host} = new URL(base);
  expect((await raw('/', {host})).body).toContain('JARVIS');
  for (const path of ['/../.env', '/%2e%2e/.env', '/..%2f.env', '/%00', '/%']) {
    const response = await raw(path, {host});
    expect(response.status).toBe(404);
    expect(response.body).not.toContain('SECRET');
  }
});
