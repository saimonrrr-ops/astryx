// Copyright (c) Meta Platforms, Inc. and affiliates.

import {useCallback, useEffect, useRef, useState} from 'react';

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onend: (() => void) | null;
  onresult:
    | ((event: {results: ArrayLike<ArrayLike<{transcript: string}>>}) => void)
    | null;
  onerror: ((event: {error: string}) => void) | null;
}

function getRecognition(): (new () => Recognition) | undefined {
  const scope = globalThis as unknown as Record<
    string,
    (new () => Recognition) | undefined
  >;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

const DENIED =
  'マイクの使用が許可されていません。ブラウザの設定をご確認ください。';
const ERRORS: Record<string, string> = {
  'not-allowed': DENIED,
  'service-not-allowed': DENIED,
  'audio-capture': 'マイクが見つかりません。接続をご確認ください。',
  'no-speech': '聞き取れませんでした。もう一度お話しください。',
};
const OTHER_ERROR = '音声を聞き取れませんでした。文字でもお使いいただけます。';

export function useVoiceInput(onUtterance: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const latest = useRef(onUtterance);
  useEffect(() => {
    latest.current = onUtterance;
  });

  const cancel = useCallback(() => {
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
    setListening(false);
    setInterim('');
  }, []);
  useEffect(() => cancel, [cancel]);

  const toggle = useCallback(() => {
    if (current.current) {
      current.current.stop();
      return;
    }
    const Recognition = getRecognition();
    if (!Recognition) {
      return;
    }
    const recognition = new Recognition();
    recognition.lang = 'ja-JP';
    recognition.continuous = false;
    recognition.interimResults = true;

    // Each event repeats every result so far. Hand over the text once, at the
    // end, because some browsers report the same final result again.
    let heard = '';
    recognition.onresult = event => {
      heard = Array.from(event.results, result => result[0].transcript).join(
        '',
      );
      setInterim(heard);
    };
    recognition.onerror = event => {
      if (current.current === recognition) {
        setError(ERRORS[event.error] ?? OTHER_ERROR);
      }
    };
    recognition.onend = () => {
      if (current.current !== recognition) {
        return;
      }
      current.current = null;
      setListening(false);
      setInterim('');
      if (heard.trim()) {
        latest.current(heard.trim());
      }
    };
    setError(null);
    current.current = recognition;
    setListening(true);
    try {
      recognition.start();
    } catch {
      current.current = null;
      setListening(false);
      setError(OTHER_ERROR);
    }
  }, []);

  return {
    supported: getRecognition() !== undefined,
    listening,
    interim,
    error,
    toggle,
    cancel,
  };
}
