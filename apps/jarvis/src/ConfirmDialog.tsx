// Copyright (c) Meta Platforms, Inc. and affiliates.

import {AlertDialog} from '@astryxdesign/core/AlertDialog';

export function ConfirmDialog({
  summary,
  onAnswer,
}: {
  summary: string | null;
  onAnswer: (approved: boolean) => void;
}) {
  return (
    <AlertDialog
      isOpen={summary !== null}
      onOpenChange={isOpen => {
        if (!isOpen) {
          onAnswer(false);
        }
      }}
      title="確認"
      description={summary ?? ''}
      cancelLabel="いいえ"
      actionLabel="はい"
      actionVariant="destructive"
      onAction={() => onAnswer(true)}
    />
  );
}
