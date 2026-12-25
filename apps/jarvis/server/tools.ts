// Copyright (c) Meta Platforms, Inc. and affiliates.

import type Anthropic from '@anthropic-ai/sdk';
import {z} from 'zod';
import {KIND_LABEL} from '../shared/items.ts';
import type {Store} from './store.ts';

export type Confirm = (summary: string) => Promise<boolean>;

export interface ToolOutcome {
  content: string;
  isError: boolean;
}

const kind = z
  .enum(['note', 'todo', 'memory'])
  .describe('note はメモ、todo はやること、memory は次回以降も覚えておくこと');
const text = z.string().trim().min(1).max(2000);

const schemas = {
  add_item: z.strictObject({kind, text}),
  list_items: z.strictObject({kind: kind.optional()}),
  update_item: z.strictObject({
    id: z.string(),
    text: text.optional(),
    done: z.boolean().optional(),
  }),
  delete_item: z.strictObject({id: z.string()}),
};
type ToolName = keyof typeof schemas;

const descriptions: Record<ToolName, string> = {
  add_item: 'メモ、やること、記憶を1件追加する。',
  list_items:
    '保存済みの項目をidつきで返す。変更や削除の前に、対象のidを調べるために使う。',
  update_item:
    '項目の文を変える、またはやることの完了を切り替える。内容を忘れる、消すという頼みには使わず、delete_item を使う。',
  delete_item:
    '項目を1件削除する。実行前に、画面が利用者に確認を求める。会話の中で重ねて確認しなくてよい。',
};

export const toolDefinitions: Anthropic.Beta.Messages.BetaToolUnion[] = [
  ...(Object.keys(schemas) as ToolName[]).map(name => ({
    name,
    description: descriptions[name],
    input_schema: z.toJSONSchema(schemas[name], {
      io: 'input',
    }) as Anthropic.Beta.Messages.BetaTool.InputSchema,
    eager_input_streaming: true,
  })),
  {type: 'web_search_20260318', name: 'web_search', max_uses: 5},
];

const ok = (content: string): ToolOutcome => ({content, isError: false});
const fail = (content: string): ToolOutcome => ({content, isError: true});

export async function runTool(
  name: string,
  input: unknown,
  store: Store,
  confirm: Confirm,
): Promise<ToolOutcome> {
  try {
    switch (name) {
      case 'add_item': {
        const args = schemas.add_item.parse(input);
        return ok(JSON.stringify(await store.add(args.kind, args.text)));
      }
      case 'list_items':
        return ok(
          JSON.stringify(store.list(schemas.list_items.parse(input).kind)),
        );
      case 'update_item': {
        const {id, ...patch} = schemas.update_item.parse(input);
        return ok(JSON.stringify(await store.update(id, patch)));
      }
      case 'delete_item': {
        const {id} = schemas.delete_item.parse(input);
        const item = store.get(id);
        if (!item) {
          return fail('指定された項目が見つかりません。');
        }
        const approved = await confirm(
          `${KIND_LABEL[item.kind]}「${item.text}」を削除しますか？`,
        );
        if (!approved) {
          return fail('利用者が削除を断りました。項目は残っています。');
        }
        if (store.get(id)?.text !== item.text) {
          return fail('確認の間に項目が変わったため、削除しませんでした。');
        }
        await store.remove(id);
        return ok('削除しました。');
      }
      default:
        return fail(`${name} というツールはありません。`);
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return fail(`入力が正しくありません: ${z.prettifyError(error)}`);
    }
    return fail(
      error instanceof Error ? error.message : '実行に失敗しました。',
    );
  }
}
