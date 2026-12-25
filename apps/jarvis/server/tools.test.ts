// Copyright (c) Meta Platforms, Inc. and affiliates.

import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from './store.ts';
import {runTool} from './tools.ts';

let dir: string;
let store: Store;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jarvis-'));
  store = await Store.open(join(dir, 'store.json'));
});
afterEach(() => rm(dir, {recursive: true}));

test('断られたら消さない', async () => {
  const item = await store.add('note', '牛乳');
  const confirm = vi.fn().mockResolvedValue(false);
  const result = await runTool('delete_item', {id: item.id}, store, confirm);
  expect(confirm).toHaveBeenCalledWith('メモ「牛乳」を削除しますか？');
  expect(store.get(item.id)).toEqual(item);
  expect(result).toMatchObject({isError: true});
});

test('はいと答えたら消す', async () => {
  const item = await store.add('memory', '猫が好き');
  const result = await runTool(
    'delete_item',
    {id: item.id},
    store,
    async () => true,
  );
  expect(store.get(item.id)).toBeUndefined();
  expect(result).toMatchObject({isError: false});
});

test.each([
  ['add_item', {kind: 'note'}],
  ['add_item', {kind: 'note', text: '  '}],
  ['delete_item', {id: 'ない'}],
  ['unknown', {}],
])('%s の不正な呼び出しは確認も変更もしない', async (name, input) => {
  const confirm = vi.fn();
  expect((await runTool(name, input, store, confirm)).isError).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(store.list()).toEqual([]);
});

test('追加、一覧、完了ができる', async () => {
  const no = async () => false;
  await runTool('add_item', {kind: 'todo', text: '洗濯'}, store, no);
  await runTool('add_item', {kind: 'note', text: '牛乳'}, store, no);
  const listed = await runTool('list_items', {kind: 'todo'}, store, no);
  const [todo] = store.list('todo');
  expect(JSON.parse(listed.content)).toEqual([todo]);
  await runTool('update_item', {id: todo.id, done: true}, store, no);
  expect(store.get(todo.id)).toMatchObject({text: '洗濯', done: true});
});

test('確認している間に書き換わった項目は消さない', async () => {
  const item = await store.add('note', '牛乳');
  const result = await runTool(
    'delete_item',
    {id: item.id},
    store,
    async () => {
      await store.update(item.id, {text: '大事なメモ'});
      return true;
    },
  );
  expect(result.isError).toBe(true);
  expect(store.get(item.id)?.text).toBe('大事なメモ');
});
