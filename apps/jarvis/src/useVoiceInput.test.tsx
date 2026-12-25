// Copyright (c) Meta Platforms, Inc. and affiliates.

// @vitest-environment jsdom
import {act, cleanup, renderHook} from '@testing-library/react';
import {FakeRecognition} from '../testing/fakeRecognition.ts';
import {useVoiceInput} from './useVoiceInput.ts';

afterEach(cleanup);

function setup() {
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
  const onUtterance = vi.fn();
  const hook = renderHook(() => useVoiceInput(onUtterance));
  const voice = () => hook.result.current;
  const act1 = (run: () => void) => act(run);
  return {voice, onUtterance, act1, hook};
}

test('途中経過を見せ、確定した文を1回だけ渡す', () => {
  const {voice, onUtterance, act1} = setup();
  act1(() => voice().toggle());
  const mic = FakeRecognition.current;
  expect(mic).toMatchObject({
    lang: 'ja-JP',
    continuous: false,
    interimResults: true,
  });
  expect(voice().listening).toBe(true);
  act1(() => mic.hear(['明日', false]));
  act1(() => mic.hear(['明日の', false]));
  act1(() => mic.hear(['明日の天気', false]));
  expect(voice().interim).toBe('明日の天気');
  act1(() => mic.hear(['明日の天気は', true]));
  act1(() => mic.stop());
  expect(onUtterance.mock.calls).toEqual([['明日の天気は']]);
  expect(voice()).toMatchObject({listening: false, interim: ''});
});

test('分かれて確定した文をつなげる', () => {
  const {voice, onUtterance, act1} = setup();
  act1(() => voice().toggle());
  act1(() => FakeRecognition.current.hear(['明日の', true], ['天気は', true]));
  act1(() => voice().toggle());
  expect(onUtterance.mock.calls).toEqual([['明日の天気は']]);
});

test('何も聞こえなければ渡さない', () => {
  const {voice, onUtterance, act1} = setup();
  act1(() => voice().toggle());
  act1(() => FakeRecognition.current.onerror!({error: 'no-speech'}));
  act1(() => FakeRecognition.current.stop());
  expect(onUtterance).not.toHaveBeenCalled();
  expect(voice().error).toBe('聞き取れませんでした。もう一度お話しください。');
});

test('マイクの拒否を知らせ、次に押すと消える', () => {
  const {voice, act1} = setup();
  act1(() => voice().toggle());
  act1(() => FakeRecognition.current.onerror!({error: 'not-allowed'}));
  act1(() => FakeRecognition.current.stop());
  expect(voice().error).toBe(
    'マイクの使用が許可されていません。ブラウザの設定をご確認ください。',
  );
  act1(() => voice().toggle());
  expect(voice().error).toBeNull();
});

test('取り消しと画面を閉じたときは渡さず、マイクを止める', () => {
  const {voice, onUtterance, act1, hook} = setup();
  act1(() => voice().toggle());
  act1(() => FakeRecognition.current.hear(['明日', false]));
  act1(() => voice().cancel());
  expect(voice()).toMatchObject({listening: false, error: null});
  act1(() => voice().toggle());
  act1(() => FakeRecognition.current.hear(['明日', false]));
  hook.unmount();
  expect(FakeRecognition.current.aborted).toBe(true);
  expect(onUtterance).not.toHaveBeenCalled();
});

test('非対応のブラウザでは使えないと知らせる', () => {
  const hook = renderHook(() => useVoiceInput(() => {}));
  expect(hook.result.current.supported).toBe(false);
  act(() => hook.result.current.toggle());
  expect(hook.result.current.listening).toBe(false);
});
