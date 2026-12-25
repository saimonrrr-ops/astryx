// Copyright (c) Meta Platforms, Inc. and affiliates.

import type {ChatEvent} from '../shared/events.ts';
import type {Item} from '../shared/items.ts';

/** Replaces fetch with an in-memory Jarvis server that the test drives. */
export function installFakeServer(initial: Item[] = []) {
  const encoder = new TextEncoder();
  const state = {
    items: initial,
    conversations: 0,
    warning: null as string | null,
    sent: [] as {conversation: string; text: string}[],
    answers: [] as {id: string; approved: boolean}[],
    deleted: [] as string[],
    /** Statuses that the next message requests get before one succeeds. */
    failures: [] as number[],
    stream: null as ReadableStreamDefaultController<Uint8Array> | null,
    emit(...events: ChatEvent[]) {
      for (const event of events) {
        state.stream!.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
      }
    },
    finish() {
      state.emit({type: 'done'});
      state.stream!.close();
    },
  };
  const json = (body: unknown, status = 200) => Response.json(body, {status});

  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [, , collection, id, action] = url.split('/');
    const body = init.body ? JSON.parse(init.body as string) : undefined;
    if (action === 'messages') {
      const failure = state.failures.shift();
      if (failure) {
        return json({message: `失敗 ${failure}`}, failure);
      }
      state.sent.push({conversation: id, text: body.text});
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          state.stream = controller;
          init.signal?.addEventListener('abort', () =>
            controller.error(new DOMException('aborted', 'AbortError')),
          );
        },
      });
      return new Response(stream);
    }
    if (collection === 'conversations') {
      state.conversations += 1;
      return json({id: `c${state.conversations}`, warning: state.warning});
    }
    if (collection === 'confirmations') {
      state.answers.push({id, approved: body.approved});
      return new Response(null, {status: 204});
    }
    if (init.method === 'DELETE') {
      state.deleted.push(id);
      state.items = state.items.filter(item => item.id !== id);
      return new Response(null, {status: 204});
    }
    if (init.method === 'PATCH') {
      state.items = state.items.map(item =>
        item.id === id ? {...item, ...body} : item,
      );
      return json(state.items.find(item => item.id === id));
    }
    return json(state.items);
  });
  return state;
}

export const makeItem = (item: Partial<Item> & Pick<Item, 'id'>): Item => ({
  kind: 'note',
  text: '牛乳',
  done: false,
  createdAt: '2026-12-25T00:00:00Z',
  ...item,
});
