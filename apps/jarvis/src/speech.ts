// Copyright (c) Meta Platforms, Inc. and affiliates.

const SENTENCE_END = /[。！？\n]/;

/** Reads a streamed reply aloud, one sentence at a time. */
export class Speaker {
  #buffer = '';
  #enabled = true;
  // Browsers can drop an utterance that nothing refers to, so keep them here.
  #active = new Set<SpeechSynthesisUtterance>();
  #onSpeakingChange: (speaking: boolean) => void;
  readonly supported = Boolean(globalThis.speechSynthesis);

  constructor(onSpeakingChange: (speaking: boolean) => void) {
    this.#onSpeakingChange = onSpeakingChange;
  }

  get enabled() {
    return this.#enabled;
  }
  set enabled(value: boolean) {
    this.#enabled = value;
    if (!value) {
      this.stop();
    }
  }

  push(delta: string) {
    this.#buffer += delta;
    let end: number;
    while ((end = this.#buffer.search(SENTENCE_END)) >= 0) {
      this.#speak(this.#buffer.slice(0, end + 1));
      this.#buffer = this.#buffer.slice(end + 1);
    }
  }

  flush() {
    this.#speak(this.#buffer);
    this.#buffer = '';
  }

  stop() {
    this.#buffer = '';
    if (!this.#active.size) {
      return;
    }
    this.#active.clear();
    speechSynthesis.cancel();
    this.#onSpeakingChange(false);
  }

  #speak(sentence: string) {
    const text = sentence
      .replace(/https?:\/\/[^\s）」]+/g, '')
      .replace(/[*#`_]/g, '')
      .trim();
    if (!this.supported || !this.#enabled || !/[\p{L}\p{N}]/u.test(text)) {
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ja-JP';
    const voices = speechSynthesis
      .getVoices()
      .filter(voice => voice.lang.startsWith('ja'));
    // A local voice keeps the reply on this computer.
    utterance.voice =
      voices.find(voice => voice.localService) ?? voices[0] ?? null;
    const finish = () => {
      if (this.#active.delete(utterance) && !this.#active.size) {
        this.#onSpeakingChange(false);
      }
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    this.#active.add(utterance);
    if (this.#active.size === 1) {
      this.#onSpeakingChange(true);
    }
    speechSynthesis.speak(utterance);
  }
}
