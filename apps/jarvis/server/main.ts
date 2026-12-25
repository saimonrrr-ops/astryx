// Copyright (c) Meta Platforms, Inc. and affiliates.

import Anthropic from '@anthropic-ai/sdk';
import {fileURLToPath} from 'node:url';
import {createApp} from './app.ts';
import {Conversation} from './conversation.ts';
import {Store} from './store.ts';

const PORT = 4310;
const path = (relative: string) =>
  fileURLToPath(new URL(relative, import.meta.url));

// An empty line copied from .env.example must not hide other sign-ins.
if (!process.env.ANTHROPIC_API_KEY) {
  delete process.env.ANTHROPIC_API_KEY;
}

const store = await Store.open(
  process.env.JARVIS_DATA_FILE ?? path('../data/store.json'),
);
if (store.warning) {
  console.warn(store.warning);
}
const client = new Anthropic();
const server = createApp({
  store,
  newConversation: () =>
    new Conversation({
      client,
      store,
      log: message => console.error(`[Claude] ${message}`),
    }),
  distDir: path('../dist'),
});

server.on('error', error => {
  const inUse = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
  console.error(
    inUse
      ? `ポート${PORT}は使用中です。ジャービスがすでに動いていないか確認してください。`
      : error.message,
  );
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () =>
  console.log(`ジャービスの準備ができました: http://localhost:${PORT}`),
);
