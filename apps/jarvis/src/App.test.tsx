// Copyright (c) Meta Platforms, Inc. and affiliates.

// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {FakeRecognition} from '../testing/fakeRecognition.ts';
import {installFakeServer, makeItem} from '../testing/fakeServer.ts';
import {App} from './App.tsx';

const cancelSpeech = vi.fn();
let utterances: {onend: (() => void) | null}[];

beforeEach(() => {
  utterances = [];
  cancelSpeech.mockClear();
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), {media, matches: false}),
  );
  Element.prototype.scrollTo ??= () => {};
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      onend = null;
    },
  );
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [],
    speak: (utterance: {onend: null}) => utterances.push(utterance),
    cancel: cancelSpeech,
  });
  vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
});
afterEach(cleanup);

async function setup(items = [makeItem({id: 'a'})]) {
  const server = installFakeServer(items);
  const user = userEvent.setup();
  render(<App />);
  await waitFor(() => expect(server.conversations).toBe(1));
  const type = async (text: string) => {
    const before = server.stream;
    await user.click(screen.getByRole('textbox'));
    await user.keyboard(`${text}{Enter}`);
    await waitFor(() => expect(server.stream).not.toBe(before));
  };
  return {server, user, type};
}
/** The time a person takes to read a question before answering. */
const read = () => act(() => new Promise(resolve => setTimeout(resolve, 750)));
const state = () => screen.getByTestId('state').textContent;
const button = (name: string | RegExp) => screen.getByRole('button', {name});

test('状態が待機、聞く、考える、話す、待機と変わる', async () => {
  const {server, user} = await setup();
  expect(state()).toBe('待機中');
  await user.click(button('話す'));
  expect(state()).toBe('聞いています');
  act(() => FakeRecognition.current.hear(['こんにちは', true]));
  expect(screen.getByText('こんにちは')).toBeTruthy();
  act(() => FakeRecognition.current.stop());
  await waitFor(() => expect(server.sent[0]?.text).toBe('こんにちは'));
  expect(state()).toBe('考えています');
  server.emit({type: 'text', delta: 'ご機嫌よう。'});
  await waitFor(() => expect(state()).toBe('話しています'));
  server.finish();
  await waitFor(() => expect(utterances).toHaveLength(1));
  act(() => utterances[0].onend!());
  await waitFor(() => expect(state()).toBe('待機中'));
});

test('検索中はその内容を見せる', async () => {
  const {server, type} = await setup();
  await type('天気は');
  server.emit({type: 'activity', label: 'ウェブで調べています'});
  await waitFor(() => expect(state()).toBe('ウェブで調べています'));
});

test.each([
  ['はい', true],
  ['いいえ', false],
])('確認の「%s」が1回だけ届く', async (name, approved) => {
  const {server, user, type} = await setup();
  await type('消して');
  server.emit({
    type: 'confirm',
    id: 'k',
    summary: 'メモ「牛乳」を削除しますか？',
  });
  const dialog = await screen.findByRole('alertdialog');
  expect(within(dialog).getByText('メモ「牛乳」を削除しますか？')).toBeTruthy();
  expect(document.activeElement?.textContent).toBe('いいえ');
  await read();
  await user.click(within(dialog).getByRole('button', {name}));
  await waitFor(() => expect(server.answers).toEqual([{id: 'k', approved}]));
  server.finish();
  await waitFor(() => expect(server.answers).toHaveLength(1));
});

test('話しかけると読み上げと応答が止まる', async () => {
  const {server, user, type} = await setup();
  await type('長い話');
  server.emit({type: 'text', delta: '昔々。'});
  await waitFor(() => expect(state()).toBe('話しています'));
  await user.click(button('話す'));
  expect(cancelSpeech).toHaveBeenCalled();
  expect(state()).toBe('聞いています');
});

test('応答中は止められる', async () => {
  const {type, user} = await setup();
  await type('長い話');
  await user.click(button('止める'));
  expect(state()).toBe('待機中');
  expect(screen.queryByRole('button', {name: '止める'})).toBeNull();
});

test('声を切ると読み上げない', async () => {
  const {server, user, type} = await setup();
  await user.click(button('声で返事'));
  await type('こんにちは');
  server.emit({type: 'text', delta: 'はい。'});
  server.finish();
  await screen.findByText('はい。');
  expect(utterances).toEqual([]);
});

test('声に非対応でも文字で話せる', async () => {
  vi.stubGlobal('webkitSpeechRecognition', undefined);
  vi.stubGlobal('speechSynthesis', undefined);
  const {server, type} = await setup();
  expect(screen.queryByRole('button', {name: '話す'})).toBeNull();
  expect(screen.queryByRole('button', {name: '声で返事'})).toBeNull();
  await type('こんにちは');
  server.emit({type: 'text', delta: 'はい。'});
  server.finish();
  expect(await screen.findByText('はい。')).toBeTruthy();
});

test('一覧からの削除も確認を挟む', async () => {
  const {server, user} = await setup();
  await user.click(await screen.findByRole('button', {name: '「牛乳」を削除'}));
  await user.click(await screen.findByRole('button', {name: 'いいえ'}));
  expect(server.deleted).toEqual([]);
  await user.click(button('「牛乳」を削除'));
  await screen.findByRole('button', {name: 'はい'});
  await read();
  await user.click(button('はい'));
  await waitFor(() => expect(server.deleted).toEqual(['a']));
  await waitFor(() => expect(screen.queryByText('牛乳')).toBeNull());
});

test('やることを完了にできる', async () => {
  const {server, user} = await setup([
    makeItem({id: 'a', kind: 'todo', text: '洗濯'}),
  ]);
  await user.click(await screen.findByRole('checkbox', {name: '洗濯'}));
  await waitFor(() => expect(server.items[0].done).toBe(true));
});

test('知っておくべき注意書きがある', async () => {
  await setup();
  expect(
    screen.getByText('記憶を消すと、いまの会話の内容も忘れます。'),
  ).toBeTruthy();
  expect(
    screen.getByText(
      '声を使うと、音声や返事の文がブラウザの提供元に送られることがあります。',
    ),
  ).toBeTruthy();
});

test('出典はhttpとhttpsだけをリンクにする', async () => {
  const {server, type} = await setup();
  await type('調べて');
  server.emit(
    {type: 'text', delta: 'はい。'},
    {type: 'source', title: '安全', url: 'https://example.com/'},
    {type: 'source', title: '危険', url: 'javascript:alert(1)'},
  );
  server.finish();
  const link = await screen.findByRole('link', {name: /安全/});
  expect(link.getAttribute('href')).toBe('https://example.com/');
  expect(screen.queryByText('危険')).toBeNull();
});

test('エラーを見せる', async () => {
  const {server, type} = await setup();
  await type('こんにちは');
  server.emit({type: 'error', message: '接続できません。'});
  server.finish();
  expect(await screen.findByText('接続できません。')).toBeTruthy();
});

test('保存ファイルが壊れていたことを知らせる', async () => {
  const server = installFakeServer();
  server.warning = '保存ファイルを読めませんでした。';
  render(<App />);
  expect(
    await screen.findByText('保存ファイルを読めませんでした。'),
  ).toBeTruthy();
});

test('続けて出た確認は、読む間もない「はい」では答えない', async () => {
  const {server, user, type} = await setup();
  await type('全部消して');
  server.emit({type: 'confirm', id: 'k1', summary: '1件目を削除しますか？'});
  await screen.findByText('1件目を削除しますか？');
  await read();
  await user.click(button('はい'));
  server.emit({type: 'confirm', id: 'k2', summary: '2件目を削除しますか？'});
  await screen.findByText('2件目を削除しますか？');
  await user.click(button('はい'));
  expect(server.answers).toEqual([{id: 'k1', approved: true}]);
  await read();
  await user.click(button('はい'));
  await waitFor(() => expect(server.answers).toHaveLength(2));
});

test('表示中の確認は、答えるまで別の確認に変わらない', async () => {
  const {server, user, type} = await setup();
  await type('洗濯を消して');
  await user.click(button('「牛乳」を削除'));
  await screen.findByText('メモ「牛乳」を削除しますか？');
  server.emit({type: 'confirm', id: 'k', summary: '洗濯を削除しますか？'});
  await read();
  expect(screen.queryByText('洗濯を削除しますか？')).toBeNull();
  await user.click(button('はい'));
  await waitFor(() => expect(server.deleted).toEqual(['a']));
  expect(await screen.findByText('洗濯を削除しますか？')).toBeTruthy();
  expect(server.answers).toEqual([]);
});
