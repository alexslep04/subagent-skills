import { basename } from 'node:path';
import { next, type Plan, type State } from './loop.ts';
import type { Settings } from './setup.ts';
import type { Recovery } from './recover.ts';
import type { Binding } from './pi.ts';
import type { RecordV1 } from './store.ts';

export type SafeEvent = State['phase'] | 'child started' | 'awaiting activity' | 'pausing';
export const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
export function label(model: Binding) {
  return clean(`${model.provider}/${model.id}${model.thinking ? ` (${model.thinking})` : ''}`);
}
function brief(text: string, limit = 72) {
  const line = clean(text).replace(/\s+/g,' ').trim();
  return line.length > limit ? line.slice(0,limit-1) + '…' : line;
}

export function deferredSummary(plan: Plan) {
  if (!plan.deferred?.length) return [];
  return ['Deferred — not part of this run:', ...plan.deferred.map(d=>`  ${clean(d.id)}: ${clean(d.reason)}`),
    'Resolve the gate and prepare again to continue.'];
}

export function validationSummary(plan: Plan, path: string, source: string, settings: Settings) {
  const { tasks, finalChecks } = plan;
  const titles = new Map<string,string>();
  for (const match of source.matchAll(/^#{1,6} +(?:Task +\d+: *)?([\w.-]+) +[—–-] +(.+)$/gmi)) {
    titles.set(match[1]!,match[2]!);
  }
  const sameChecks = tasks.every(t=>JSON.stringify(t.checks) === JSON.stringify(finalChecks));
  const list = (ids: string[]) => ids.join(', ') || 'none';
  const lines = [`${brief(basename(path))} · ${brief(plan.methodology)} · ${tasks.length} task${tasks.length===1 ? '' : 's'}`, ''];
  for (const [i,t] of tasks.slice(0,6).entries()) {
    const title = titles.get(t.id) ?? t.requirements.replace(/^Implement:\s*/i,'');
    const deps = t.dependsOn.length ? ` (after ${brief(list(t.dependsOn),30)})` : '';
    lines.push(`${i+1}. ${brief(t.id,24)} — ${brief(title,50)}${deps}`,
      `   ${brief(list(t.scope))}${sameChecks ? '' : ` · checks: ${brief(list(t.checks))}`}`);
  }
  if (tasks.length > 6) lines.push(`… ${tasks.length-6} more tasks in full details`);
  lines.push('',`Review: each task${plan.finalReview ? ' + final branch review' : ''}`);
  const ids = new Set([...tasks.flatMap(t=>t.checks), ...finalChecks]);
  if (!ids.size) lines.push('Automated checks: none');
  else {
    if (!sameChecks) lines.push(`Final checks: ${brief(list(finalChecks))}`);
    for (const id of ids) {
      const check = settings.checks[id]!;
      const command = [check.executable,...check.argv].map(arg=>/^[\w./:-]+$/.test(arg) ? arg : JSON.stringify(arg)).join(' ');
      lines.push(`${sameChecks ? 'After each task and at completion' : brief(id)}: ${clean(command)}`);
    }
  }
  return [...lines,...deferredSummary(plan)].join('\n');
}

type Resume = Extract<Recovery, { proposed: State }>;

export function resumeImpact(proposal: Resume, compact = false) {
  const lines: string[] = [];
  function add(label: string, values?: string[] | 'unknown') {
    if (!values?.length) return;
    const list = values === 'unknown' ? values : values.map(clean).join(', ');
    lines.push(`${label}: ${compact ? brief(list) : list}`);
  }
  add('Changed',proposal.changed);
  add('Affected tasks',proposal.affected);
  add('Repeat',proposal.invalidated);
  return lines;
}

export function resumeSummary(prior: RecordV1, proposal: Resume) {
  const state = proposal.proposed;
  const action = next(state);
  const title = state.task ? `Task ${state.history.length+1}/${state.plan.tasks.length} · ${brief(state.task.id,40)}` : 'Final verification';
  const retryReview = prior.phase === 'blocked' && (action.kind === 'review' || action.kind === 'final-review');
  const lines = [`Resume · ${title}`];
  if (retryReview) {
    lines.push(action.kind === 'review' ? 'Retry review' : 'Retry final review',
      'Unchanged since verification. Only the reviewer will restart.');
  } else {
    lines.push(clean(proposal.reason));
  }
  if ('model' in action) {
    const role = action.kind !== 'implement' ? 'Reviewer' : action.role === 'fallback' ? 'Fallback' : 'Worker';
    lines.push(`${role}: ${label(action.model)}`);
  } else if ('checks' in action) {
    lines.push(`Checks: ${brief(action.checks.join(', ') || 'none')}`);
  } else if (action.kind === 'checkpoint') lines.push('Next: save the approved local checkpoint.');
  return [...lines,...resumeImpact(proposal,true)].join('\n');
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
    ...deferredSummary(state.plan),
    phase === 'complete' ? `Ready for manual integration: ${clean(ws.branch)}` : undefined,
  ].filter(Boolean).join('\n');
}
