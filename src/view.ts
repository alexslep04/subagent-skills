import { next, type State } from './loop.ts';
import type { Binding } from './pi.ts';
import type { RecordV1 } from './store.ts';

export type SafeEvent = State['phase'] | 'child started' | 'awaiting activity' | 'pausing';
export const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
export function label(model: Binding) {
  return clean(`${model.provider}/${model.id}${model.thinking ? ` (${model.thinking})` : ''}`);
}
export function render(state: State, events: SafeEvent[]): string[] {
  const action = next(state);
  const progress = `${state.history.length}/${state.plan.tasks.length}`;
  const parts = [progress, state.task && clean(state.task.id).slice(0,64), action.kind];
  if ('model' in action) parts.push(label(action.model));
  if (state.task) parts.push(state.attempt > 3 ? 'fallback' : `revision ${state.attempt - 1}/2`);
  return [parts.filter(Boolean).join(' · '), ...events.slice(-3).map(event => `  › ${event}`)];
}
export function status(record: RecordV1 | null) {
  if (!record) return 'No orchestration run. Use /orchestrate setup, then /orchestrate start.';
  const { state, ws, phase, reason, lastResult } = record;
  return [`${phase} · ${render(state, [])[0]}`, clean(ws.path),
    lastResult && `Last result: ${clean(lastResult)}`,
    reason && `Reason: ${clean(reason).slice(0, 240)}`,
    phase === 'complete' ? `Ready for manual integration: ${clean(ws.branch)}` : undefined,
  ].filter(Boolean).join('\n');
}
