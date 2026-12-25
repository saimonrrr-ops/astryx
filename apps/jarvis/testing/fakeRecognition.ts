// Copyright (c) Meta Platforms, Inc. and affiliates.

/** A SpeechRecognition stand-in that the test drives by hand. */
export class FakeRecognition {
  static current: FakeRecognition;
  lang = '';
  continuous = true;
  interimResults = false;
  aborted = false;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: {error: string}) => void) | null = null;

  start() {
    FakeRecognition.current = this;
    this.onstart?.();
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.aborted = true;
    this.onerror?.({error: 'aborted'});
    this.onend?.();
  }
  hear(...parts: [text: string, isFinal: boolean][]) {
    this.onresult?.({
      results: parts.map(([transcript, isFinal]) =>
        Object.assign([{transcript}], {isFinal}),
      ),
    });
  }
}
