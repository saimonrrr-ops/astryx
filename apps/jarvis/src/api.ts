// Copyright (c) Meta Platforms, Inc. and affiliates.

import type {ChatEvent} from '../shared/events.ts';
import type {Item} from '../shared/items.ts';

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request(
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await fetch(`/api/${path}`, {
    method,
    signal,
    headers: {'content-type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const {message} = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    throw new ApiError(response.status, message ?? '処理に失敗しました。');
  }
  return response;
}

export const api = {
  createConversation: async () =>
    (await request('POST', 'conversations', {})).json() as Promise<{
      id: string;
      warning: string | null;
    }>,
  sendMessage: (conversation: string, text: string, signal: AbortSignal) =>
    request('POST', `conversations/${conversation}/messages`, {text}, signal),
  confirm: (id: string, approved: boolean) =>
    request('POST', `confirmations/${id}`, {approved}),
  listItems: async () =>
    (await request('GET', 'items')).json() as Promise<Item[]>,
  updateItem: (id: string, patch: {text?: string; done?: boolean}) =>
    request('PATCH', `items/${id}`, patch),
  removeItem: (id: string) => request('DELETE', `items/${id}`),
};

/** Reads server-sent events. A chunk can end inside a character or an event. */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {value, done} = await reader.read();
    if (done) {
      return;
    }
    buffer += decoder.decode(value, {stream: true});
    const parts = buffer.split('\n\n');
    buffer = parts.pop()!;
    for (const part of parts) {
      yield JSON.parse(part.slice('data: '.length)) as ChatEvent;
    }
  }
}
