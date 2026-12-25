// Copyright (c) Meta Platforms, Inc. and affiliates.

// @vitest-environment jsdom
import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {installFakeServer, makeItem} from '../testing/fakeServer.ts';
import {useJarvis} from './useJarvis.ts';

afterEach(cleanup);

async function setup(items = [makeItem({id: 'a'})]) {
  const server = installFakeServer(items);
  const onText = vi.fn();
  const onDone = vi.fn();
  const hook = renderHook(() => useJarvis({onText, onDone}));
  await waitFor(() => expect(hook.result.current.items).toEqual(items));
  const jarvis = () => hook.result.current;
  const send = async (text: string) => {
    const before = server.stream;
    act(() => void jarvis().send(text));
    await waitFor(() => expect(server.stream).not.toBe(before));
  };
  return {server, jarvis, send, onText, onDone};
}

test('文字の追加が1つの返事にまとまり、出典も付く', async () => {
  const {server, jarvis, send, onText, onDone} = await setup();
  await send(' こんにちは ');
  expect(jarvis().busy).toBe(true);
  server.emit(
    {type: 'activity', label: 'ウェブで調べています'},
    {type: 'text', delta: 'はい。'},
  );
  await waitFor(() => expect(jarvis().messages).toHaveLength(2));
  server.emit(
    {type: 'text', delta: 'どうも。'},
    {type: 'source', title: '例', url: 'https://example.com/'},
  );
  server.finish();
  await waitFor(() => expect(jarvis().busy).toBe(false));
  expect(jarvis().messages).toMatchObject([
    {role: 'user', text: 'こんにちは'},
    {
      role: 'jarvis',
      text: 'はい。どうも。',
      sources: [{title: '例', url: 'https://example.com/'}],
    },
  ]);
  expect(jarvis().activity).toBeNull();
  expect(onText.mock.calls).toEqual([['はい。'], ['どうも。']]);
  expect(onDone).toHaveBeenCalledTimes(1);
});

test('確認が現れ、答えると消える', async () => {
  const {server, jarvis, send} = await setup();
  await send('消して');
  server.emit({type: 'confirm', id: 'k', summary: '消しますか？'});
  await waitFor(() =>
    expect(jarvis().confirmation).toEqual({id: 'k', summary: '消しますか？'}),
  );
  await act(() => jarvis().answer(false));
  expect(server.answers).toEqual([{id: 'k', approved: false}]);
  expect(jarvis().confirmation).toBeNull();
});

test('一覧の変化を読み直す', async () => {
  const {server, jarvis, send} = await setup();
  await send('追加して');
  server.items = [...server.items, makeItem({id: 'b'})];
  server.emit({type: 'items-changed'});
  await waitFor(() => expect(jarvis().items).toHaveLength(2));
  await act(() => jarvis().updateItem('b', {done: true}));
  expect(jarvis().items[1].done).toBe(true);
  await act(() => jarvis().removeItem('b'));
  expect(jarvis().items).toHaveLength(1);
});

test('通信が切れるとエラーが入り、また話せる', async () => {
  const {server, jarvis, send} = await setup();
  await send('こんにちは');
  server.emit({type: 'confirm', id: 'k', summary: '消しますか？'});
  await waitFor(() => expect(jarvis().confirmation).not.toBeNull());
  act(() => server.stream!.error(new TypeError('network')));
  await waitFor(() => expect(jarvis().busy).toBe(false));
  expect(jarvis().messages.at(-1)?.error).toBe(
    'ジャービスにつながりません。起動しているか確認してください。',
  );
  expect(jarvis().confirmation).toBeNull();
});

test('空白だけの発言は送らない', async () => {
  const {server, jarvis} = await setup();
  await act(() => jarvis().send(' 　\n'));
  expect(server.sent).toEqual([]);
  expect(jarvis().messages).toEqual([]);
});

test('止めるとエラーなしで終わり、次の発言が届く', async () => {
  const {server, jarvis, send, onDone} = await setup();
  await send('長い話をして');
  server.emit({type: 'text', delta: '昔々'});
  await waitFor(() => expect(jarvis().messages).toHaveLength(2));
  act(() => jarvis().stop());
  await waitFor(() => expect(jarvis().busy).toBe(false));
  expect(jarvis().messages.at(-1)).toMatchObject({text: '昔々'});
  expect(jarvis().messages.at(-1)?.error).toBeUndefined();
  expect(onDone).not.toHaveBeenCalled();
  server.failures = [409];
  await send('次');
  expect(server.sent.at(-1)?.text).toBe('次');
});

test('サーバーが再起動していたら会話を作り直して送る', async () => {
  const {server, send} = await setup();
  server.failures = [404];
  await send('こんにちは');
  expect(server.sent).toEqual([{conversation: 'c2', text: 'こんにちは'}]);
});

test('新しい会話で画面も相手も新しくなる', async () => {
  const {server, jarvis, send} = await setup();
  await send('こんにちは');
  await act(() => jarvis().newConversation());
  expect(jarvis().messages).toEqual([]);
  await waitFor(() => expect(jarvis().busy).toBe(false));
  await send('はじめまして');
  expect(server.sent.at(-1)?.conversation).toBe('c2');
  expect(jarvis().messages).toHaveLength(1);
});
