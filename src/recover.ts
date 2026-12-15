import type { Snapshot } from './git.ts';
import { apply, next, type Plan, type State } from './loop.ts';
import type { RecordV1 } from './store.ts';

export type Inputs = Pick<Plan, 'sourceFingerprint' | 'instructions'>;
export type Observed = Inputs & { snapshot: Snapshot; process: 'clear' | 'alive' | 'unknown' };
export type Recovery =
  | { kind: 'blocked' | 'reprepare'; reason: string }
  | { kind: 'continue' | 'inspect'; reason: string; proposed: State };

// Pure proposal only. The driver must obtain confirmation before persisting or executing it.
export function reconcile(record: RecordV1, actual: Observed): Recovery {
  const { state, intent } = record;
  const { snapshot } = actual;
  if (actual.process !== 'clear' || record.recovered) {
    return { kind: 'blocked', reason: 'Uncertain ownership or incomplete history; inspect manually' };
  }
  if (actual.sourceFingerprint !== state.plan.sourceFingerprint ||
      JSON.stringify(actual.instructions) !== JSON.stringify(state.plan.instructions)) {
    return { kind: 'reprepare', reason: 'Plan or selected instructions changed' };
  }
  const effect = next(state);
  if (effect.kind === 'blocked' || effect.kind === 'complete') {
    return { kind: 'blocked', reason: state.reason ?? 'Run already complete' };
  }
  if (intent && (intent.kind !== effect.kind || intent.id !== ('key' in effect ? effect.key.attemptId : effect.id))) {
    return { kind: 'blocked', reason: 'Unmatched action in checkpoint' };
  }
  if (intent && effect.kind === 'checkpoint' && snapshot.head !== intent.head) {
    if (snapshot.parents.length !== 1 || snapshot.parents[0] !== intent.head ||
        snapshot.headTree !== effect.snapshot || snapshot.tree !== effect.snapshot) {
      return { kind: 'blocked', reason: 'Unexpected commit after interruption' };
    }
    const proposed = apply(state, { kind: 'saved', id: effect.id, snapshot: snapshot.tree, commit: snapshot.head });
    return { kind: 'inspect', reason: 'Reviewed commit exists; record it without replay', proposed };
  }
  if (snapshot.head !== record.head || snapshot.tree !== state.snapshot) {
    return { kind: 'blocked', reason: 'Unreconciled workspace changes' };
  }
  if (intent && 'key' in effect) {
    if (effect.kind === 'implement' && (effect.role === 'fallback' ||
        (state.attempt >= 3 && !(state.roles.fallbackEnabled && state.roles.fallback)))) {
      return { kind: 'blocked', reason: 'Interrupted attempt exhausted the authorized limit' };
    }
    const proposed = { ...state, sequence: state.sequence + 1,
      attempt: state.attempt + (effect.kind === 'implement' ? 1 : 0) };
    return { kind: 'inspect', reason: 'Interrupted assignment consumed; launch a fresh attempt?', proposed };
  }
  return { kind: intent ? 'inspect' : 'continue', reason: intent ? `Retry interrupted ${effect.kind}?` : 'Resume verified state?', proposed: state };
}
