// Copyright (c) Meta Platforms, Inc. and affiliates.

import {CheckboxInput} from '@astryxdesign/core/CheckboxInput';
import {Icon} from '@astryxdesign/core/Icon';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Heading, Text} from '@astryxdesign/core/Text';
import {KIND_LABEL, type Item, type Kind} from '../shared/items.ts';

const SECTIONS: {kind: Kind; empty: string; note?: string}[] = [
  {kind: 'todo', empty: '「やることに洗濯を入れて」と頼めます。'},
  {kind: 'note', empty: '「牛乳を買うとメモして」と頼めます。'},
  {
    kind: 'memory',
    empty: '「コーヒーはブラックと覚えて」と頼めます。',
    note: '記憶を消すと、いまの会話の内容も忘れます。',
  },
];

export function ItemsPanel({
  items,
  onToggle,
  onRemove,
}: {
  items: Item[];
  onToggle: (item: Item, done: boolean) => void;
  onRemove: (item: Item) => void;
}) {
  return (
    <div className="items">
      {SECTIONS.map(({kind, empty, note}) => {
        const own = items.filter(item => item.kind === kind);
        return (
          <section key={kind} aria-label={KIND_LABEL[kind]}>
            <Heading level={2}>{KIND_LABEL[kind]}</Heading>
            {own.length === 0 && <Text color="secondary">{empty}</Text>}
            <ul>
              {own.map(item => (
                <li key={item.id}>
                  <div className={item.done ? 'item-done' : undefined}>
                    {kind === 'todo' ? (
                      <CheckboxInput
                        label={item.text}
                        value={item.done}
                        onChange={done => onToggle(item, done)}
                      />
                    ) : (
                      <Text>{item.text}</Text>
                    )}
                  </div>
                  <IconButton
                    label={`「${item.text}」を削除`}
                    icon={<Icon icon="close" />}
                    variant="ghost"
                    size="sm"
                    onClick={() => onRemove(item)}
                  />
                </li>
              ))}
            </ul>
            {note && (
              <Text type="supporting" color="secondary">
                {note}
              </Text>
            )}
          </section>
        );
      })}
    </div>
  );
}
