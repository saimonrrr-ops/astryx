// Copyright (c) Meta Platforms, Inc. and affiliates.

import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {basename, dirname} from 'node:path';
import {z} from 'zod';
import type {Item, Kind} from '../shared/items.ts';

const FileSchema = z.object({
  version: z.literal(1),
  items: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(['note', 'todo', 'memory']),
      text: z.string(),
      done: z.boolean(),
      createdAt: z.string(),
    }),
  ),
});

export class Store {
  #file: string;
  #items: Item[];
  /** Goes up each time a memory is deleted or reworded, so old conversations can be dropped. */
  memoryRevision = 0;
  #queue: Promise<unknown> = Promise.resolve();
  readonly warning: string | null;

  private constructor(file: string, items: Item[], warning: string | null) {
    this.#file = file;
    this.#items = items;
    this.warning = warning;
  }

  static async open(file: string): Promise<Store> {
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return new Store(file, [], null);
      }
      throw error;
    }
    try {
      return new Store(file, FileSchema.parse(JSON.parse(raw)).items, null);
    } catch {
      const broken = `${file}.broken-${Date.now()}`;
      await rename(file, broken);
      return new Store(
        file,
        [],
        `保存ファイルを読めなかったため、${basename(broken)} という名前で残し、新しく始めました。`,
      );
    }
  }

  list(kind?: Kind): Item[] {
    return this.#items.filter(item => !kind || item.kind === kind);
  }

  get(id: string): Item | undefined {
    return this.#items.find(item => item.id === id);
  }

  add(kind: Kind, text: string): Promise<Item> {
    const item: Item = {
      id: randomUUID(),
      kind,
      text,
      done: false,
      createdAt: new Date().toISOString(),
    };
    return this.#change(items => [[...items, item], item]);
  }

  async update(
    id: string,
    patch: {text?: string; done?: boolean},
  ): Promise<Item> {
    const before = this.get(id);
    const updated = await this.#change<Item>(items => {
      const current = items.find(item => item.id === id);
      if (!current) {
        throw new Error('指定された項目が見つかりません。');
      }
      const next = {
        ...current,
        text: patch.text ?? current.text,
        done: patch.done ?? current.done,
      };
      return [items.map(item => (item.id === id ? next : item)), next];
    });
    if (updated.kind === 'memory' && updated.text !== before?.text) {
      this.memoryRevision += 1;
    }
    return updated;
  }

  async remove(id: string): Promise<boolean> {
    const isMemory = this.get(id)?.kind === 'memory';
    const removed = await this.#change(items => {
      const next = items.filter(item => item.id !== id);
      return [next, next.length !== items.length];
    });
    if (removed && isMemory) {
      this.memoryRevision += 1;
    }
    return removed;
  }

  /** Runs changes one at a time. Memory changes only after the file is safe. */
  #change<T>(change: (items: Item[]) => [Item[], T]): Promise<T> {
    const result = this.#queue.then(async () => {
      const [next, value] = change(this.#items);
      await mkdir(dirname(this.#file), {recursive: true});
      const temporary = `${this.#file}.tmp`;
      await writeFile(
        temporary,
        JSON.stringify({version: 1, items: next}, null, 2),
        {mode: 0o600},
      );
      await rename(temporary, this.#file);
      this.#items = next;
      return value;
    });
    this.#queue = result.catch(() => {});
    return result;
  }
}
