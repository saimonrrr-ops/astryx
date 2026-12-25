// Copyright (c) Meta Platforms, Inc. and affiliates.

import {useCallback, useEffect, useRef, useState} from 'react';
import type {Item} from '../shared/items.ts';
import {api, ApiError, readEvents} from './api.ts';

export interface Message {
  id: string;
  role: 'user' | 'jarvis';
  text: string;
  sources: {title: string; url: string}[];
  error?: string;
}

const OFFLINE = 'ジャービスにつながりません。起動しているか確認してください。';
const BUSY_RETRIES = 20;
const BUSY_WAIT_MS = 100;

const describe = (error: unknown) =>
  error instanceof ApiError ? error.message : OFFLINE;
const newMessage = (role: Message['role'], text = ''): Message => ({
  id: crypto.randomUUID(),
  role,
  text,
  sources: [],
});

export function useJarvis(options: {
  onText(delta: string): void;
  onDone(): void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    id: string;
    summary: string;
  } | null>(null);

  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  const conversation = useRef<Promise<string> | null>(null);
  const turn = useRef<AbortController | null>(null);

  const openConversation = useCallback(() => {
    const opened = api.createConversation().then(created => {
      if (created.warning) {
        setWarning(created.warning);
      }
      return created.id;
    });
    conversation.current = opened;
    // A failed attempt must not block the next one.
    opened.catch(() => {
      if (conversation.current === opened) {
        conversation.current = null;
      }
    });
    return opened;
  }, []);

  const refreshItems = useCallback(async () => {
    try {
      setItems(await api.listItems());
    } catch (error) {
      setWarning(describe(error));
    }
  }, []);

  useEffect(() => {
    void refreshItems();
    void (conversation.current ?? openConversation()).catch(() => {});
    return () => turn.current?.abort();
  }, [openConversation, refreshItems]);

  /** The server needs a moment to finish a stopped turn (409). */
  const post = useCallback(
    async (text: string, signal: AbortSignal) => {
      let reopened = false;
      for (let attempt = 0; ; attempt++) {
        const id = await (conversation.current ?? openConversation());
        signal.throwIfAborted();
        try {
          return await api.sendMessage(id, text, signal);
        } catch (error) {
          const status = error instanceof ApiError ? error.status : 0;
          if (status === 404 && !reopened) {
            reopened = true;
            conversation.current = null;
          } else if (status === 409 && attempt < BUSY_RETRIES) {
            await new Promise(resolve => setTimeout(resolve, BUSY_WAIT_MS));
          } else {
            throw error;
          }
        }
      }
    },
    [openConversation],
  );

  const stop = useCallback(() => {
    turn.current?.abort();
    turn.current = null;
    setBusy(false);
    setActivity(null);
    setConfirmation(null);
  }, []);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text) {
        return;
      }
      stop();
      const controller = new AbortController();
      const {signal} = controller;
      turn.current = controller;
      const reply = newMessage('jarvis');
      const updateReply = (change: (message: Message) => Partial<Message>) =>
        setMessages(all => {
          const current = all.find(message => message.id === reply.id);
          const next = {...reply, ...current};
          Object.assign(next, change(next));
          return current
            ? all.map(message => (message.id === reply.id ? next : message))
            : [...all, next];
        });

      const question = newMessage('user', text);
      setMessages(all => [...all, question]);
      setBusy(true);
      let finished = false;
      try {
        const response = await post(text, signal);
        for await (const event of readEvents(response.body!)) {
          if (signal.aborted) {
            return;
          }
          switch (event.type) {
            case 'text':
              setActivity(null);
              updateReply(message => ({text: message.text + event.delta}));
              latest.current.onText(event.delta);
              break;
            case 'activity':
              setActivity(event.label);
              break;
            case 'source':
              updateReply(message => ({
                sources: [
                  ...message.sources,
                  {title: event.title, url: event.url},
                ],
              }));
              break;
            case 'confirm':
              setConfirmation({id: event.id, summary: event.summary});
              break;
            case 'items-changed':
              void refreshItems();
              break;
            case 'error':
              updateReply(() => ({error: event.message}));
              break;
            case 'done':
              finished = true;
              latest.current.onDone();
              break;
          }
        }
        if (!finished) {
          throw new Error('disconnected');
        }
      } catch (error) {
        if (!signal.aborted) {
          updateReply(() => ({error: describe(error)}));
          latest.current.onDone();
        }
      } finally {
        if (turn.current === controller) {
          stop();
        }
      }
    },
    [post, refreshItems, stop],
  );

  const answer = useCallback(
    async (approved: boolean) => {
      if (!confirmation) {
        return;
      }
      setConfirmation(null);
      try {
        await api.confirm(confirmation.id, approved);
      } catch (error) {
        setWarning(describe(error));
      }
    },
    [confirmation],
  );

  const newConversation = useCallback(async () => {
    stop();
    setMessages([]);
    await openConversation().catch(error => setWarning(describe(error)));
  }, [openConversation, stop]);

  const changeItem = useCallback(
    async (change: Promise<unknown>) => {
      try {
        await change;
        setWarning(null);
      } catch (error) {
        setWarning(describe(error));
        if (!(error instanceof ApiError)) {
          return;
        }
      }
      await refreshItems();
    },
    [refreshItems],
  );

  return {
    messages,
    items,
    busy,
    activity,
    warning,
    confirmation,
    send,
    answer,
    stop,
    newConversation,
    updateItem: (id: string, patch: {text?: string; done?: boolean}) =>
      changeItem(api.updateItem(id, patch)),
    removeItem: (id: string) => changeItem(api.removeItem(id)),
  };
}

export type Jarvis = ReturnType<typeof useJarvis>;
