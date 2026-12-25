// Copyright (c) Meta Platforms, Inc. and affiliates.

import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

/** A Messages API stand-in, so tests use the real SDK without the network. */

interface Block {
  type: string;
  [key: string]: unknown;
}

export interface FakeReply {
  status?: number;
  error?: {type: string; message: string};
  content?: Block[];
  stopReason?: string;
  container?: string;
  /** Sends the content, then never ends the message. */
  hang?: boolean;
}

export interface FakeRequest {
  model: string;
  system: unknown;
  tools: {name: string}[];
  messages: {role: string; content: string | Block[]}[];
  container?: string;
  fallbacks?: unknown;
  output_config?: unknown;
}

export type FakeScript = (request: FakeRequest, index: number) => FakeReply;

export async function startFakeClaude(script: FakeScript) {
  const requests: FakeRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(chunk as Buffer);
    }
    const request = JSON.parse(
      Buffer.concat(chunks).toString('utf8'),
    ) as FakeRequest;
    requests.push(request);
    const reply = script(request, requests.length - 1);
    if (reply.status) {
      res.writeHead(reply.status, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          type: 'error',
          error: reply.error ?? {type: 'api_error', message: 'fake failure'},
        }),
      );
      return;
    }
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const send = (type: string, data: object) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`);
    const usage = {input_tokens: 1, output_tokens: 1};
    send('message_start', {
      message: {
        id: `msg_${requests.length}`,
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
    (reply.content ?? []).forEach((block, index) => {
      const delta = (value: object) =>
        send('content_block_delta', {index, delta: value});
      if (block.type === 'text') {
        const {text, citations, ...rest} = block;
        send('content_block_start', {
          index,
          content_block: {...rest, text: '', citations: null},
        });
        for (const piece of text as string[] | string) {
          delta({type: 'text_delta', text: piece});
        }
        for (const citation of (citations as object[] | undefined) ?? []) {
          delta({type: 'citations_delta', citation});
        }
      } else if (block.type === 'tool_use') {
        const {input, ...rest} = block;
        send('content_block_start', {
          index,
          content_block: {...rest, input: {}},
        });
        delta({type: 'input_json_delta', partial_json: JSON.stringify(input)});
      } else {
        send('content_block_start', {index, content_block: block});
      }
      send('content_block_stop', {index});
    });
    if (reply.hang) {
      return;
    }
    send('message_delta', {
      delta: {
        stop_reason: reply.stopReason ?? 'end_turn',
        stop_sequence: null,
        container: reply.container
          ? {id: reply.container, expires_at: '2030-01-01T00:00:00Z'}
          : null,
      },
      usage,
    });
    send('message_stop', {});
    res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const say = (...pieces: string[]): FakeReply => ({
  content: [{type: 'text', text: pieces}],
});

export const callTools = (
  ...calls: {name: string; input: unknown}[]
): FakeReply => ({
  stopReason: 'tool_use',
  content: calls.map((call, index) => ({
    type: 'tool_use',
    id: `toolu_${index}`,
    ...call,
  })),
});
