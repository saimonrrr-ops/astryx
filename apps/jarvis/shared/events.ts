// Copyright (c) Meta Platforms, Inc. and affiliates.

export type ChatEvent =
  | {type: 'text'; delta: string}
  | {type: 'activity'; label: string}
  | {type: 'source'; title: string; url: string}
  | {type: 'confirm'; id: string; summary: string}
  | {type: 'items-changed'}
  | {type: 'error'; message: string}
  | {type: 'done'};
