// Copyright (c) Meta Platforms, Inc. and affiliates.

import {useLayoutEffect, useRef} from 'react';
import {AlertDialog} from '@astryxdesign/core/AlertDialog';

/** A second click of a double-click must not answer the next question. */
const READ_DELAY_MS = 700;

export function ConfirmDialog({
  id,
  summary,
  onAnswer,
}: {
  id: string | null;
  summary: string;
  onAnswer: (approved: boolean) => void;
}) {
  const shownAt = useRef(0);
  useLayoutEffect(() => {
    shownAt.current = performance.now();
  }, [id]);

  return (
    <AlertDialog
      isOpen={id !== null}
      onOpenChange={isOpen => {
        if (!isOpen) {
          onAnswer(false);
        }
      }}
      title="確認"
      description={summary}
      cancelLabel="いいえ"
      actionLabel="はい"
      actionVariant="destructive"
      onAction={() => {
        if (performance.now() - shownAt.current >= READ_DELAY_MS) {
          onAnswer(true);
        }
      }}
    />
  );
}
