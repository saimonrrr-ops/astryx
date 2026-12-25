// Copyright (c) Meta Platforms, Inc. and affiliates.

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

export const STATE_LABEL: Record<OrbState, string> = {
  idle: '待機中',
  listening: '聞いています',
  thinking: '考えています',
  speaking: '話しています',
};

/** The light circle. The label carries the same state for everyone. */
export function Orb({state, label}: {state: OrbState; label?: string}) {
  return (
    <div className={`orb orb-${state}`}>
      <div className="orb-light" aria-hidden="true">
        <span className="orb-ring" />
        <span className="orb-ring orb-ring-inner" />
        <span className="orb-core" />
      </div>
      <p className="orb-label" role="status" data-testid="state">
        {label ?? STATE_LABEL[state]}
      </p>
    </div>
  );
}
