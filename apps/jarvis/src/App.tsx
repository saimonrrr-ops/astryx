// Copyright (c) Meta Platforms, Inc. and affiliates.

import {useState} from 'react';
import {Banner} from '@astryxdesign/core/Banner';
import {Button} from '@astryxdesign/core/Button';
import {
  ChatComposer,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
} from '@astryxdesign/core/Chat';
import {Drawer} from '@astryxdesign/core/Drawer';
import {Icon} from '@astryxdesign/core/Icon';
import {Link} from '@astryxdesign/core/Link';
import {Heading, Text} from '@astryxdesign/core/Text';
import {ToggleButton} from '@astryxdesign/core/ToggleButton';
import {InternationalizationProvider} from '@astryxdesign/core/i18n';
import japanese from '@astryxdesign/core/locales/ja-JP.generated.js';
import {Theme} from '@astryxdesign/core/theme';
import {neutralTheme} from '@astryxdesign/theme-neutral/built';
import {KIND_LABEL, type Item} from '../shared/items.ts';
import {ConfirmDialog} from './ConfirmDialog.tsx';
import {ItemsPanel} from './ItemsPanel.tsx';
import {Orb, STATE_LABEL, type OrbState} from './Orb.tsx';
import {Speaker} from './speech.ts';
import {useJarvis, type Message} from './useJarvis.ts';
import {useVoiceInput} from './useVoiceInput.ts';

const MESSAGES = {'ja-JP': japanese};
const OVERRIDES = {'ja-JP': {'@astryx.chatSendButton.stop': '止める'}};

export function App() {
  return (
    <InternationalizationProvider
      locale="ja-JP"
      messages={MESSAGES}
      overrides={OVERRIDES}>
      <Theme theme={neutralTheme} mode="dark">
        <Jarvis />
      </Theme>
    </InternationalizationProvider>
  );
}

function Jarvis() {
  const [speaking, setSpeaking] = useState(false);
  const [speaker] = useState(() => new Speaker(setSpeaking));
  const [voiceOn, setVoiceOn] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [removing, setRemoving] = useState<Item | null>(null);

  const jarvis = useJarvis({
    onText: delta => speaker.push(delta),
    onDone: () => speaker.flush(),
  });
  const silence = () => {
    speaker.stop();
    jarvis.stop();
  };
  const send = (text: string) => {
    speaker.stop();
    void jarvis.send(text);
  };
  const voice = useVoiceInput(send);

  const state: OrbState = voice.listening
    ? 'listening'
    : speaking
      ? 'speaking'
      : jarvis.busy
        ? 'thinking'
        : 'idle';
  const label =
    state === 'thinking' && jarvis.activity
      ? jarvis.activity
      : STATE_LABEL[state];

  // The question on screen stays until it is answered. Its dialog blocks the
  // list, so only a question from the list can already be open.
  const question = removing
    ? {
        id: `item:${removing.id}`,
        summary: `${KIND_LABEL[removing.kind]}「${removing.text}」を削除しますか？`,
      }
    : jarvis.confirmation;
  const answer = (approved: boolean) => {
    if (!removing) {
      void jarvis.answer(approved);
      return;
    }
    if (approved) {
      void jarvis.removeItem(removing.id);
    }
    setRemoving(null);
  };

  const panel = (
    <ItemsPanel
      items={jarvis.items}
      onToggle={(item, done) => void jarvis.updateItem(item.id, {done})}
      onRemove={setRemoving}
    />
  );

  return (
    <div className="app">
      <header className="top">
        <Heading level={1}>JARVIS</Heading>
        <div className="top-actions">
          {speaker.supported && (
            <ToggleButton
              label="声で返事"
              isPressed={voiceOn}
              onPressedChange={on => {
                speaker.enabled = on;
                setVoiceOn(on);
              }}>
              {voiceOn ? '声で返事：入' : '声で返事：切'}
            </ToggleButton>
          )}
          <Button
            label="新しい会話"
            variant="secondary"
            onClick={() => {
              voice.cancel();
              speaker.stop();
              void jarvis.newConversation();
            }}
          />
          <div className="panel-button">
            <Button
              label="記録"
              variant="secondary"
              onClick={() => setPanelOpen(true)}
            />
          </div>
        </div>
      </header>

      <main className="talk">
        {jarvis.warning && <Banner status="warning" title={jarvis.warning} />}
        <Orb state={state} label={label} />
        <p className="heard">{voice.interim}</p>
        <div className="chat">
          <ChatLayout
            composer={
              <>
                <ChatComposer
                  placeholder="文字で入力…"
                  onSubmit={text => {
                    voice.cancel();
                    send(text);
                  }}
                  isStopShown={jarvis.busy || speaking}
                  onStop={silence}
                  status={
                    voice.error
                      ? {type: 'warning', message: voice.error}
                      : undefined
                  }
                  footerActions={
                    voice.supported && (
                      <Button
                        label={voice.listening ? '話し終える' : '話す'}
                        icon={<Icon icon="microphone" />}
                        variant={voice.listening ? 'primary' : 'secondary'}
                        aria-describedby="voice-note"
                        onClick={() => {
                          if (!voice.listening) {
                            silence();
                          }
                          voice.toggle();
                        }}
                      />
                    )
                  }
                />
                {(voice.supported || speaker.supported) && (
                  <p id="voice-note" className="voice-note">
                    声を使うと、音声や返事の文がブラウザの提供元に送られることがあります。
                  </p>
                )}
              </>
            }
            emptyState={
              jarvis.messages.length === 0 ? (
                <Text color="secondary">
                  お帰りなさいませ。ご用件をどうぞ。
                </Text>
              ) : undefined
            }>
            {jarvis.messages.length > 0 && (
              <ChatMessageList isStreaming={jarvis.busy}>
                {jarvis.messages.map(message => (
                  <Bubble key={message.id} message={message} />
                ))}
              </ChatMessageList>
            )}
          </ChatLayout>
        </div>
      </main>

      <aside className="panel" aria-label="記録">
        {panel}
      </aside>
      {panelOpen && (
        <Drawer isOpen label="記録" onOpenChange={setPanelOpen}>
          <div className="drawer">
            <Button
              label="閉じる"
              variant="secondary"
              onClick={() => setPanelOpen(false)}
            />
            {panel}
          </div>
        </Drawer>
      )}
      <ConfirmDialog
        id={question?.id ?? null}
        summary={question?.summary ?? ''}
        onAnswer={answer}
      />
    </div>
  );
}

function Bubble({message}: {message: Message}) {
  const isUser = message.role === 'user';
  const sources = message.sources.filter(({url}) => /^https?:\/\//i.test(url));
  return (
    <ChatMessage sender={isUser ? 'user' : 'assistant'}>
      <ChatMessageBubble variant={isUser ? 'filled' : 'ghost'}>
        {message.text && <div className="message-text">{message.text}</div>}
        {sources.length > 0 && (
          <ul className="sources" aria-label="出典">
            {sources.map(({title, url}) => (
              <li key={url}>
                <Link href={url} target="_blank" rel="noreferrer">
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {message.error && <Banner status="error" title={message.error} />}
      </ChatMessageBubble>
    </ChatMessage>
  );
}
