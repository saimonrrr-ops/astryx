export type Kind = 'note' | 'todo' | 'memory';

export interface Item {
  id: string;
  kind: Kind;
  text: string;
  done: boolean;
  createdAt: string;
}

export const KIND_LABEL: Record<Kind, string> = {
  note: 'メモ',
  todo: 'やること',
  memory: '記憶',
};
