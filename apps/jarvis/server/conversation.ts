// Copyright (c) Meta Platforms, Inc. and affiliates.

import Anthropic from '@anthropic-ai/sdk';
import type {ChatEvent} from '../shared/events.ts';
import {PERSONA} from './persona.ts';
import type {Store} from './store.ts';
import {runTool, toolDefinitions, type Confirm} from './tools.ts';

type Message = Anthropic.Beta.Messages.BetaMessage;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
type Emit = (event: ChatEvent) => void;

const MAX_RESUMES = 5;
const MAX_TOOL_ROUNDS = 20;
const GENERIC_ERROR = 'うまく応答できませんでした。もう一度お試しください。';

/** One turn in progress. */
interface Turn {
  messages: MessageParam[];
  /** Text already shown to the user that is not in messages yet. */
  partial: string;
}

/** An error whose message is ready to show to the user. */
class ReplyError extends Error {}
class RefusalError extends ReplyError {}

export interface ConversationDeps {
  client: Anthropic;
  store: Store;
  now?: () => Date;
  log?: (message: string) => void;
}

export class Conversation {
  #deps: ConversationDeps;
  #history: MessageParam[] = [];
  #container: string | undefined;
  #cutShort = false;
  #memoryRevision: number;

  constructor(deps: ConversationDeps) {
    this.#deps = deps;
    this.#memoryRevision = deps.store.memoryRevision;
  }

  async send(
    text: string,
    emit: Emit,
    confirm: Confirm,
    signal: AbortSignal,
  ): Promise<void> {
    this.#forgetDeletedMemories();
    const turn: Turn = {
      partial: '',
      messages: [
        ...this.#history,
        {
          role: 'user',
          content: [
            {type: 'text', text: this.#context()},
            {type: 'text', text},
          ],
        },
      ],
    };
    try {
      await this.#run(turn, emit, confirm, signal);
      this.#history = turn.messages;
      this.#cutShort = false;
    } catch (error) {
      this.#keepUnfinished(turn, error, signal.aborted);
      if (!signal.aborted) {
        this.#deps.log?.(error instanceof Error ? error.message : `${error}`);
        emit({type: 'error', message: toUserMessage(error)});
      }
    }
    emit({type: 'done'});
  }

  /**
   * The user saw the partial reply, and its tools already ran, so Claude must
   * know about both. A turn that did nothing is dropped, for a clean retry.
   */
  #keepUnfinished({messages, partial}: Turn, error: unknown, stopped: boolean) {
    const kept = [...messages];
    let shown = partial;
    // A paused search cannot be followed by a new user message.
    while (kept.at(-1)?.role === 'assistant') {
      const {content} = kept.pop()!;
      if (Array.isArray(content)) {
        const text = content.map(block =>
          block.type === 'text' ? block.text : '',
        );
        shown = text.join('') + shown;
      }
    }
    const ranTools = kept.length > this.#history.length + 1;
    const refused = error instanceof RefusalError;
    if (!ranTools && (refused || (!stopped && !shown.trim()))) {
      return;
    }
    if (shown.trim()) {
      kept.push({role: 'assistant', content: [{type: 'text', text: shown}]});
    }
    this.#history = kept;
    this.#cutShort = true;
  }

  /** Old turns can quote a deleted memory, so they must not be sent again. */
  #forgetDeletedMemories() {
    const {memoryRevision} = this.#deps.store;
    if (memoryRevision !== this.#memoryRevision) {
      this.#history = [];
      this.#container = undefined;
      this.#cutShort = false;
      this.#memoryRevision = memoryRevision;
    }
  }

  #context(): string {
    const now = (this.#deps.now?.() ?? new Date()).toLocaleString('ja-JP', {
      dateStyle: 'full',
      timeStyle: 'short',
    });
    const memories = this.#deps.store
      .list('memory')
      .map(item => `- ${item.text}`);
    return [
      '<context>',
      `現在の日時: ${now}`,
      '覚えていること:',
      ...(memories.length ? memories : ['- まだありません']),
      ...(this.#cutShort
        ? ['前の返事は、利用者の操作または不具合により途中で止まりました。']
        : []),
      '</context>',
    ].join('\n');
  }

  async #run(turn: Turn, emit: Emit, confirm: Confirm, signal: AbortSignal) {
    const {messages} = turn;
    const sources = new Set<string>();
    let resumes = 0;
    let toolRounds = 0;
    let needsBreak = false;
    while (true) {
      const message = await this.#request(messages, signal, {
        onText: delta => {
          turn.partial += delta;
          emit({type: 'text', delta: needsBreak ? `\n\n${delta}` : delta});
          needsBreak = false;
        },
        onSearch: () => emit({type: 'activity', label: 'ウェブで調べています'}),
        onSource: (title, url) => {
          if (!sources.has(url)) {
            sources.add(url);
            emit({type: 'source', title, url});
          }
        },
      });
      this.#container = message.container?.id ?? this.#container;
      const content = withoutDeclinedCalls(message.content);
      const keep = () => {
        if (content.length) {
          messages.push({role: 'assistant', content});
        }
        turn.partial = '';
      };

      switch (message.stop_reason) {
        case 'end_turn':
        case 'stop_sequence':
          keep();
          return;
        case 'pause_turn':
          keep();
          if (++resumes > MAX_RESUMES) {
            throw new ReplyError(GENERIC_ERROR);
          }
          continue;
        case 'tool_use':
          keep();
          break;
        case 'refusal':
          throw new RefusalError(
            '申し訳ありません。そのご依頼にはお答えできません。',
          );
        case 'model_context_window_exceeded':
          throw new ReplyError(
            '会話が長くなりすぎました。「新しい会話」を押してください。',
          );
        case 'max_tokens':
          throw new ReplyError(
            '返事が長くなりすぎて途中で止まりました。範囲を絞ってお試しください。',
          );
        default:
          throw new ReplyError(GENERIC_ERROR);
      }

      needsBreak = content.some(block => block.type === 'text');
      emit({type: 'activity', label: '記録を確認しています'});
      messages.push({
        role: 'user',
        content: await this.#runTools(content, emit, confirm, signal),
      });
      signal.throwIfAborted();
      if (++toolRounds > MAX_TOOL_ROUNDS) {
        throw new ReplyError(GENERIC_ERROR);
      }
    }
  }

  async #request(
    messages: MessageParam[],
    signal: AbortSignal,
    on: {
      onText: (delta: string) => void;
      onSearch: () => void;
      onSource: (title: string, url: string) => void;
    },
  ): Promise<Message> {
    const stream = this.#deps.client.beta.messages.stream(
      {
        model: 'claude-opus-5-6',
        max_tokens: 64000,
        output_config: {effort: 'low'},
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        cache_control: {type: 'ephemeral'},
        system: PERSONA,
        tools: toolDefinitions,
        messages: [...messages],
        ...(this.#container ? {container: this.#container} : {}),
      },
      {signal},
    );
    stream.on('text', on.onText);
    stream.on('streamEvent', event => {
      if (
        event.type === 'content_block_start' &&
        event.content_block.type === 'server_tool_use'
      ) {
        on.onSearch();
      }
    });
    stream.on('citation', citation => {
      if (citation.type === 'web_search_result_location') {
        on.onSource(citation.title ?? citation.url, citation.url);
      }
    });
    return stream.finalMessage();
  }

  /** Every call gets a result, also after a stop, so the history stays valid. */
  async #runTools(
    content: ContentBlock[],
    emit: Emit,
    confirm: Confirm,
    signal: AbortSignal,
  ) {
    const results: Anthropic.Beta.Messages.BetaToolResultBlockParam[] = [];
    for (const block of content) {
      if (block.type !== 'tool_use') {
        continue;
      }
      if (signal.aborted) {
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: '利用者が止めたため、実行しませんでした。',
          is_error: true,
        });
        continue;
      }
      const outcome = await runTool(
        block.name,
        block.input,
        this.#deps.store,
        summary => orDeclined(confirm(summary), signal),
      );
      if (!outcome.isError && block.name !== 'list_items') {
        emit({type: 'items-changed'});
      }
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: outcome.content,
        is_error: outcome.isError,
      });
    }
    return results;
  }
}

/** Leaving the page while a confirmation is open counts as "no". */
function orDeclined(
  answer: Promise<boolean>,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const decline = () => resolve(false);
    if (signal.aborted) {
      decline();
      return;
    }
    signal.addEventListener('abort', decline, {once: true});
    answer
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', decline));
  });
}

/**
 * After a switch to a fallback model, the declined model's thinking and its
 * unfinished calls must not run or be sent back. The fallback block must stay.
 */
function withoutDeclinedCalls(content: ContentBlock[]): ContentBlock[] {
  const boundary = content.findLastIndex(block => block.type === 'fallback');
  if (boundary < 0) {
    return content;
  }
  const answered = new Set(
    content.flatMap(block =>
      'tool_use_id' in block ? [block.tool_use_id] : [],
    ),
  );
  return content.filter((block, index) => {
    if (index >= boundary) {
      return true;
    }
    switch (block.type) {
      case 'thinking':
      case 'redacted_thinking':
      case 'tool_use':
        return false;
      case 'server_tool_use':
        return answered.has(block.id);
      default:
        return true;
    }
  });
}

function toUserMessage(error: unknown): string {
  if (error instanceof ReplyError) {
    return error.message;
  }
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError ||
    error instanceof Anthropic.CredentialsError
  ) {
    return 'Claudeに接続できません。APIキーの設定を確認してください。';
  }
  if (error instanceof Anthropic.RateLimitError) {
    return 'ただいま利用が集中しています。少し待ってからもう一度お試しください。';
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Claudeにつながりません。インターネット接続を確認してください。';
  }
  if (error instanceof Anthropic.APIError && isBillingProblem(error)) {
    return 'Claudeの残高または利用上限に達しています。Claude Consoleの支払い設定を確認してください。';
  }
  return GENERIC_ERROR;
}

/** An empty balance arrives as a plain 400, so only its message tells. */
function isBillingProblem(error: InstanceType<typeof Anthropic.APIError>) {
  return (
    error.type === 'billing_error' ||
    (error.status === 400 &&
      /credit balance|usage limits?/i.test(error.message))
  );
}
