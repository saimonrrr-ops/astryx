// Copyright (c) Meta Platforms, Inc. and affiliates.

import Anthropic from '@anthropic-ai/sdk';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ChatEvent} from '../shared/events.ts';
import {
  callTools,
  say,
  startFakeClaude,
  type FakeReply,
  type FakeScript,
} from '../testing/fakeClaude.ts';
import {Conversation} from './conversation.ts';
import {Store} from './store.ts';

let dir: string;
let store: Store;
let fake: Awaited<ReturnType<typeof startFakeClaude>>;
let events: ChatEvent[];
let conversation: Conversation;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jarvis-'));
  store = await Store.open(join(dir, 'store.json'));
  events = [];
});
afterEach(async () => {
  await fake?.close();
  await rm(dir, {recursive: true});
});

async function start(script: FakeScript | FakeReply[]) {
  fake = await startFakeClaude(
    Array.isArray(script) ? (_, index) => script[index] : script,
  );
  conversation = new Conversation({
    client: new Anthropic({apiKey: 'test', baseURL: fake.url, maxRetries: 0}),
    store,
    now: () => new Date('2026-12-25T13:00:00Z'),
  });
}
const send = (
  text: string,
  confirm = async () => true,
  signal = new AbortController().signal,
) => conversation.send(text, event => events.push(event), confirm, signal);
const lastText = (index: number) => {
  const content = fake.requests[index].messages.at(-1)!.content;
  return JSON.stringify(content);
};
const errors = () =>
  events.flatMap(event => (event.type === 'error' ? [event.message] : []));

test('文字を順に流し最後にdoneを1回だけ出す', async () => {
  await start([say('こんばんは。', '何かご用ですか。')]);
  await send('こんばんは');
  expect(events).toEqual([
    {type: 'text', delta: 'こんばんは。'},
    {type: 'text', delta: '何かご用ですか。'},
    {type: 'done'},
  ]);
  expect(fake.requests[0]).toMatchObject({
    model: 'claude-opus-5-6',
    output_config: {effort: 'low'},
    fallbacks: 'default',
  });
});

test('日時と記憶を発言に添える', async () => {
  await store.add('memory', 'コーヒーはブラック');
  await start([say('はい。')]);
  await send('おすすめは？');
  expect(lastText(0)).toContain('2026');
  expect(lastText(0)).toContain('コーヒーはブラック');
  expect(lastText(0)).toContain('おすすめは？');
});

test('ツールの結果を1つのuserメッセージで返す', async () => {
  await start([
    callTools(
      {name: 'add_item', input: {kind: 'todo', text: '洗濯'}},
      {name: 'add_item', input: {kind: 'note', text: '牛乳'}},
    ),
    say('承知しました。'),
  ]);
  await send('2つ覚えて');
  expect(fake.requests[1].messages.at(-1)).toMatchObject({
    role: 'user',
    content: [
      {type: 'tool_result', tool_use_id: 'toolu_0'},
      {type: 'tool_result', tool_use_id: 'toolu_1'},
    ],
  });
  expect(store.list()).toHaveLength(2);
  expect(events).toContainEqual({type: 'items-changed'});
});

test('2回目の要求は1回目の履歴をそのまま先頭に持つ', async () => {
  await start([say('はい。'), say('ええ。')]);
  await send('1つ目');
  await send('2つ目');
  const [first, second] = fake.requests;
  expect(second.messages.slice(0, first.messages.length)).toEqual(
    first.messages,
  );
  expect(second.messages).toHaveLength(3);
  expect(second.system).toEqual(first.system);
  expect(second.tools).toEqual(first.tools);
});

test('pause_turnは続きを頼みcontainerを引き継ぐ', async () => {
  await start([
    {...say('調べます。'), stopReason: 'pause_turn', container: 'c1'},
    say('わかりました。'),
  ]);
  await send('調べて');
  expect(fake.requests[1].container).toBe('c1');
  expect(fake.requests[1].messages.at(-1)?.role).toBe('assistant');
  expect(errors()).toEqual([]);
});

test('pause_turnの再開は5回まで', async () => {
  await start(() => ({...say('…'), stopReason: 'pause_turn'}));
  await send('調べて');
  expect(fake.requests).toHaveLength(6);
  expect(errors()).toHaveLength(1);
});

test('ツールを際限なく呼び続けたら止める', async () => {
  await start(() => callTools({name: 'list_items', input: {}}));
  await send('一覧');
  expect(fake.requests.length).toBeLessThanOrEqual(30);
  expect(errors()).toHaveLength(1);
});

test('max_tokensで切れたツールは実行しない', async () => {
  await start([
    {
      ...callTools({name: 'add_item', input: {kind: 'note', text: '途中'}}),
      stopReason: 'max_tokens',
    },
  ]);
  await send('メモして');
  expect(store.list()).toEqual([]);
  expect(errors()).toHaveLength(1);
});

test('記憶を消したら次の発言は新しい履歴になる', async () => {
  const memory = await store.add('memory', '猫が好き');
  await start([
    callTools({name: 'delete_item', input: {id: memory.id}}),
    say('忘れました。'),
    say('はい。'),
  ]);
  await send('猫の話は忘れて');
  await send('私の好きな動物は？');
  expect(fake.requests[2].messages).toHaveLength(1);
  expect(JSON.stringify(fake.requests[2])).not.toContain('猫');
});

test('一覧から記憶を消しても次の発言は新しい履歴になる', async () => {
  const memory = await store.add('memory', '猫が好き');
  await start([say('はい。'), say('はい。')]);
  await send('こんにちは');
  await store.remove(memory.id);
  await send('私の好きな動物は？');
  expect(JSON.stringify(fake.requests[1])).not.toContain('猫');
});

test('失敗した発言は履歴に残らない', async () => {
  await start([say('はい。'), {status: 500}, say('はい。')]);
  await send('1つ目');
  await send('失敗する発言');
  await send('3つ目');
  expect(fake.requests[2].messages).toHaveLength(3);
  expect(JSON.stringify(fake.requests[2])).not.toContain('失敗する発言');
});

async function sendAndStopAt(text: string, type: ChatEvent['type']) {
  const controller = new AbortController();
  await conversation.send(
    text,
    event => {
      events.push(event);
      if (event.type === type) {
        controller.abort();
      }
    },
    async () => true,
    controller.signal,
  );
}
const roles = (index: number) =>
  fake.requests[index].messages.map(message => message.role);

test('途中で止めても、見せたところまでは次の発言に引き継ぐ', async () => {
  await start([{...say('長い話'), hang: true}, say('はい。'), say('はい。')]);
  await sendAndStopAt('話して', 'text');
  expect(errors()).toEqual([]);
  expect(events.at(-1)).toEqual({type: 'done'});
  await send('もっと短く');
  const {messages} = fake.requests[1];
  expect(roles(1)).toEqual(['user', 'assistant', 'user']);
  expect(messages[1].content).toEqual([{type: 'text', text: '長い話'}]);
  expect(lastText(1)).toContain('途中で止まりました');
  await send('次');
  expect(lastText(2)).not.toContain('途中で止まりました');
});

test('ツールの後で止めても、済んだことを次の発言に引き継ぐ', async () => {
  await start([
    callTools({name: 'add_item', input: {kind: 'note', text: '牛乳'}}),
    {...say('承知'), hang: true},
    say('はい。'),
  ]);
  await sendAndStopAt('牛乳をメモして', 'text');
  await send('それを卵に変えて');
  expect(roles(2)).toEqual(['user', 'assistant', 'user', 'assistant', 'user']);
  expect(fake.requests[2].messages[2].content).toMatchObject([
    {type: 'tool_result', tool_use_id: 'toolu_0', is_error: false},
  ]);
});

test('ツールの途中で止めたら残りは実行せず、全部に結果を付ける', async () => {
  await start([
    callTools(
      {name: 'add_item', input: {kind: 'note', text: '1つ目'}},
      {name: 'add_item', input: {kind: 'note', text: '2つ目'}},
    ),
    say('はい。'),
  ]);
  await sendAndStopAt('2つメモして', 'items-changed');
  expect(store.list().map(item => item.text)).toEqual(['1つ目']);
  await send('次');
  expect(roles(1)).toEqual(['user', 'assistant', 'user', 'user']);
  expect(fake.requests[1].messages[2].content).toMatchObject([
    {tool_use_id: 'toolu_0', is_error: false},
    {tool_use_id: 'toolu_1', is_error: true},
  ]);
});

test('ツールの後で失敗しても、やり直しで二重にならないよう引き継ぐ', async () => {
  await start([
    callTools({name: 'add_item', input: {kind: 'todo', text: '洗濯'}}),
    {status: 500},
    say('もう入っています。'),
  ]);
  await send('洗濯を入れて');
  await send('洗濯を入れて');
  expect(JSON.stringify(fake.requests[2].messages[2])).toContain('洗濯');
  expect(roles(2)).toEqual(['user', 'assistant', 'user', 'user']);
});

test('検索の途中で止めたら、終わっていない検索は送り直さない', async () => {
  await start([
    {
      stopReason: 'pause_turn',
      content: [
        {type: 'text', text: ['調べます。']},
        {type: 'server_tool_use', id: 's1', name: 'web_search', input: {}},
      ],
    },
    {...say('結果は'), hang: true},
    say('はい。'),
  ]);
  const controller = new AbortController();
  await conversation.send(
    '調べて',
    event => {
      if (event.type === 'text' && event.delta === '結果は') {
        controller.abort();
      }
    },
    async () => true,
    controller.signal,
  );
  await send('次');
  expect(roles(2)).toEqual(['user', 'assistant', 'user']);
  expect(fake.requests[2].messages[1].content).toEqual([
    {type: 'text', text: '調べます。結果は'},
  ]);
});

test('記憶を書き換えたら、前の内容は送らない', async () => {
  const memory = await store.add('memory', '持病は喘息');
  await start([say('はい。'), say('はい。')]);
  await send('こんにちは');
  await store.update(memory.id, {text: '散歩が好き'});
  await send('私のことを教えて');
  expect(JSON.stringify(fake.requests[1])).not.toContain('喘息');
});

test('中断は確認待ちを断ったことにする', async () => {
  const item = await store.add('note', '牛乳');
  await start([callTools({name: 'delete_item', input: {id: item.id}})]);
  const controller = new AbortController();
  await send(
    '消して',
    () => {
      setTimeout(() => controller.abort(), 0);
      return new Promise<boolean>(() => {});
    },
    controller.signal,
  );
  expect(store.get(item.id)).toEqual(item);
  expect(events.at(-1)).toEqual({type: 'done'});
});

test('検索中であることと出典を知らせ、同じ出典は1回だけ出す', async () => {
  const citation = {
    type: 'web_search_result_location',
    url: 'https://example.com/',
    title: '例',
    cited_text: 'x',
    encrypted_index: 'x',
  };
  await start([
    {
      content: [
        {
          type: 'server_tool_use',
          id: 's1',
          name: 'web_search',
          input: {query: 'x'},
        },
        {type: 'web_search_tool_result', tool_use_id: 's1', content: []},
        {type: 'text', text: ['晴れです。'], citations: [citation, citation]},
      ],
    },
  ]);
  await send('天気は？');
  expect(events).toEqual([
    {type: 'activity', label: 'ウェブで調べています'},
    {type: 'text', delta: '晴れです。'},
    {type: 'source', title: '例', url: 'https://example.com/'},
    {type: 'done'},
  ]);
});

test('代わりのモデルに切り替わる前のツールは実行も再送もしない', async () => {
  await start([
    {
      stopReason: 'tool_use',
      content: [
        {
          type: 'tool_use',
          id: 'old',
          name: 'add_item',
          input: {kind: 'note', text: '前'},
        },
        {type: 'fallback', from: {model: 'a'}, to: {model: 'b'}},
        {
          type: 'tool_use',
          id: 'new',
          name: 'add_item',
          input: {kind: 'note', text: '後'},
        },
      ],
    },
    say('はい。'),
  ]);
  await send('メモして');
  expect(store.list().map(item => item.text)).toEqual(['後']);
  const sent = JSON.stringify(fake.requests[1].messages);
  expect(sent).not.toContain('"old"');
  expect(sent).toContain('"fallback"');
});

test.each<[string, FakeReply, string]>([
  [
    '401',
    {status: 401},
    'Claudeに接続できません。APIキーの設定を確認してください。',
  ],
  [
    '429',
    {status: 429},
    'ただいま利用が集中しています。少し待ってからもう一度お試しください。',
  ],
  [
    '500',
    {status: 500},
    'うまく応答できませんでした。もう一度お試しください。',
  ],
  [
    '残高不足',
    {
      status: 400,
      error: {
        type: 'invalid_request_error',
        message: 'Your credit balance is too low to access the Anthropic API.',
      },
    },
    'Claudeの残高または利用上限に達しています。Claude Consoleの支払い設定を確認してください。',
  ],
  [
    '支払いの問題',
    {status: 402, error: {type: 'billing_error', message: 'x'}},
    'Claudeの残高または利用上限に達しています。Claude Consoleの支払い設定を確認してください。',
  ],
  [
    'refusal',
    {content: [], stopReason: 'refusal'},
    '申し訳ありません。そのご依頼にはお答えできません。',
  ],
  [
    '長すぎる会話',
    {content: [], stopReason: 'model_context_window_exceeded'},
    '会話が長くなりすぎました。「新しい会話」を押してください。',
  ],
])('%s は日本語で知らせて終わる', async (_, reply, message) => {
  await start([reply]);
  await send('こんにちは');
  expect(events).toEqual([{type: 'error', message}, {type: 'done'}]);
});

test('認証情報がなくても日本語で知らせる', async () => {
  vi.stubEnv('HOME', dir);
  vi.stubEnv('ANTHROPIC_API_KEY', undefined);
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', undefined);
  await start([]);
  conversation = new Conversation({
    client: new Anthropic({baseURL: fake.url, maxRetries: 0}),
    store,
  });
  await send('こんにちは');
  vi.unstubAllEnvs();
  expect(errors()).toEqual([
    'Claudeに接続できません。APIキーの設定を確認してください。',
  ]);
});

test('インターネットにつながらなければ、そう知らせる', async () => {
  await start([]);
  await fake.close();
  await send('こんにちは');
  expect(errors()).toEqual([
    'Claudeにつながりません。インターネット接続を確認してください。',
  ]);
});
