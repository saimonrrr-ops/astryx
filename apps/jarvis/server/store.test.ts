// Copyright (c) Meta Platforms, Inc. and affiliates.

import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from './store.ts';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jarvis-'));
  file = join(dir, 'data', 'store.json');
});
afterEach(() => rm(dir, {recursive: true}));

test('開き直しても残る', async () => {
  const item = await (
    await Store.open(file)
  ).add('memory', 'コーヒーはブラック');
  expect((await Store.open(file)).list('memory')).toEqual([item]);
});

test('同時に追加しても失われない', async () => {
  const store = await Store.open(file);
  await Promise.all(
    Array.from({length: 20}, (_, i) => store.add('todo', `${i}`)),
  );
  expect((await Store.open(file)).list('todo')).toHaveLength(20);
});

test('壊れたファイルは退避する', async () => {
  const flat = join(dir, 'store.json');
  await writeFile(flat, '{壊れ');
  const store = await Store.open(flat);
  expect(store.list()).toEqual([]);
  expect(store.warning).toContain('store.json.broken-');
  const kept = (await readdir(dir)).find(name =>
    name.startsWith('store.json.broken-'),
  );
  expect(await readFile(join(dir, kept!), 'utf8')).toBe('{壊れ');
});

test('変更と削除も残る', async () => {
  const store = await Store.open(file);
  const a = await store.add('todo', '洗濯');
  const b = await store.add('note', '牛乳');
  await store.update(a.id, {done: true});
  expect(await store.remove(b.id)).toBe(true);
  expect(await store.remove(b.id)).toBe(false);
  expect((await Store.open(file)).list()).toEqual([{...a, done: true}]);
});

test('ないidの変更は例外になる', async () => {
  const store = await Store.open(file);
  await expect(store.update('ない', {done: true})).rejects.toThrow();
});

test('書き込めなければ変更をなかったことにする', async () => {
  const store = await Store.open(file);
  const item = await store.add('note', '牛乳');
  await rm(join(dir, 'data'), {recursive: true});
  await writeFile(join(dir, 'data'), 'フォルダではない');
  await expect(store.remove(item.id)).rejects.toThrow();
  expect(store.list()).toEqual([item]);
});

test('記憶が消えたときだけ版が進む', async () => {
  const store = await Store.open(file);
  const memory = await store.add('memory', '猫が好き');
  const note = await store.add('note', '牛乳');
  await store.remove(note.id);
  expect(store.memoryRevision).toBe(0);
  await store.remove(memory.id);
  expect(store.memoryRevision).toBe(1);
});
