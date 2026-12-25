// Copyright (c) Meta Platforms, Inc. and affiliates.

import type {ChatEvent} from '../shared/events.ts';
import {readEvents} from './api.ts';

const events: ChatEvent[] = [
  {type: 'text', delta: 'かしこまりました。\n🎩'},
  {type: 'done'},
];
const bytes = new TextEncoder().encode(
  events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
);

test.each([1, 2, 7, 1000])(
  '%dバイトずつ届いても正しく読む',
  async chunkSize => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunkSize) {
          controller.enqueue(bytes.slice(i, i + chunkSize));
        }
        controller.close();
      },
    });
    expect(await Array.fromAsync(readEvents(body))).toEqual(events);
  },
);
