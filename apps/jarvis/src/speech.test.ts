// Copyright (c) Meta Platforms, Inc. and affiliates.

import {Speaker} from './speech.ts';

class FakeUtterance {
  lang = '';
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  text: string;
  constructor(text: string) {
    this.text = text;
  }
}
const remote = {lang: 'ja-JP', name: 'Remote', localService: false};
const japanese = {lang: 'ja-JP', name: 'Kyoko', localService: true};
let queue: FakeUtterance[];
let spoken: string[];
let changes: boolean[];
let speaker: Speaker;

beforeEach(() => {
  queue = [];
  spoken = [];
  changes = [];
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [{lang: 'en-US', name: 'Alex'}, remote, japanese],
    speak: (utterance: FakeUtterance) => {
      queue.push(utterance);
      spoken.push(utterance.text);
    },
    cancel: () => {
      const cancelled = queue;
      queue = [];
      cancelled.forEach(utterance => utterance.onerror?.());
    },
  });
  speaker = new Speaker(speaking => changes.push(speaking));
});
const finishOne = () => queue.shift()!.onend?.();

test('文ごとに区切り、パソコン内の日本語の声を優先して読む', () => {
  speaker.push('かしこ');
  expect(spoken).toEqual([]);
  speaker.push('まりました。次');
  expect(spoken).toEqual(['かしこまりました。']);
  speaker.flush();
  expect(spoken).toEqual(['かしこまりました。', '次']);
  expect(queue[0]).toMatchObject({lang: 'ja-JP', voice: japanese});
});

test('話し始めと話し終わりを1回ずつ知らせる', () => {
  speaker.push('はい。どうぞ。');
  expect(changes).toEqual([true]);
  finishOne();
  expect(changes).toEqual([true]);
  finishOne();
  expect(changes).toEqual([true, false]);
});

test('URLと記号だけの部分は読まない', () => {
  speaker.push('**詳細**は https://example.com/a?b=1 です。\n---\n');
  expect(spoken).toEqual(['詳細は  です。']);
});

test('止めたら残りを読まず、次の返事は読む', () => {
  speaker.push('はい。途中');
  speaker.stop();
  expect(queue).toEqual([]);
  expect(changes).toEqual([true, false]);
  speaker.flush();
  expect(spoken).toEqual(['はい。']);
  speaker.push('次です。');
  expect(spoken.at(-1)).toBe('次です。');
  expect(changes).toEqual([true, false, true]);
});

test('声を切ると止まり、その後も読まない', () => {
  speaker.push('はい。');
  speaker.enabled = false;
  expect(queue).toEqual([]);
  speaker.push('読まない。');
  speaker.flush();
  expect(spoken).toEqual(['はい。']);
});

test('読み上げに非対応でも壊れない', () => {
  vi.stubGlobal('speechSynthesis', undefined);
  const silent = new Speaker(() => {});
  expect(silent.supported).toBe(false);
  silent.push('はい。');
  silent.stop();
});
