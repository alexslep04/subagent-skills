import {stat} from 'node:fs/promises';
import {ownerStatus,lastActivity,type Store} from './store.ts';
import {processStatus} from './process.ts';
import { basename,join } from 'node:path';
import { next, stallLimit, usingFallback, type Plan, type State } from './loop.ts';
import type { Settings } from './setup.ts';
import { continuationChoice, legacyNoChange, reviewerStop, workerHandoff, retryableCheck, type Recovery } from './recover.ts';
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
  if (proposal.reviewStop) {
    lines.push('Review blocked · '+proposal.reviewStop.count,clean(proposal.reason),
      'Unchanged snapshot. Retry independent review without repeating checks or implementation.');
  } else if (retryReview) {
    lines.push(action.kind === 'review' ? 'Retry review' : 'Retry final review',
      'Unchanged since verification. Only the reviewer will restart.');
  } else {
    lines.push(clean(proposal.reason));
  }
  if ('model' in action) {
    const role = action.kind==='architect'?'Architect':action.kind !== 'implement' ? 'Reviewer' : action.role === 'fallback' ? 'Fallback' : 'Worker';
    lines.push(`${role}: ${label(action.model)}`);
  } else if ('checks' in action) {
    lines.push(`Checks: ${brief(action.checks.join(', ') || 'none')}`);
  } else if (action.kind === 'checkpoint') lines.push('Next: save the approved local checkpoint.');
  return [...lines,...resumeImpact(proposal,true)].join('\n');
}

function attemptLabel(state:State) {
  if (state.autonomy) return `autonomous · attempt ${state.attempt} · ${state.autonomy.stalls}/${stallLimit} stalled`;
  return usingFallback(state) ? 'fallback' : `revision ${state.attempt-1}/2`;
}

export function render(state: State, events: SafeEvent[]): string[] {
  const action = next(state);
  const progress = `${state.history.length}/${state.plan.tasks.length}`;
  const parts = [progress, state.task && clean(state.task.id).slice(0,64), action.kind];
  if ('model' in action) parts.push(label(action.model));
  if (state.task) parts.push(attemptLabel(state));
  return [parts.filter(Boolean).join(' · '), ...events.slice(-3).map(event => `  › ${event}`)];
}
export async function liveStatus(store:Store,details=false,probe=processStatus) {
  const record=await store.read();
  if (!record) return status(null);
  const file=join(store.dir,record.recovered?'previous.json':'current.json');
  const stamp=await stat(file).then(s=>s.mtime.toISOString(),()=>undefined);
  const activity=record.child?await lastActivity(store.dir,record):undefined;
  const time=(stamp?'\nLast checkpoint: '+stamp:'')+(activity?'\nLast child activity: '+activity:'');
  if (record.phase!=='running' && record.phase!=='ready') return status(record,details)+(details?time:'');
  const [controller,child]=await Promise.all([ownerStatus(store.dir),
    record.child?probe(record.child.pid):Promise.resolve('absent')]);
  if (controller==='alive' && (child==='alive'||child==='absent')) return status(record,details)+time;
  if (controller==='clear' && !record.cleanupUnverified &&
      (child==='clear'||(child==='absent'&&(!record.intent||record.intent.kind==='checkpoint')))) {
    return status({...record,phase:'interrupted',reason:'No active controller or recorded process tree.'},details)+time;
  }
  return 'uncertain · '+(record.state.task?clean(record.state.task.id):'final')+
    ' · controller: '+controller+' · child tree: '+child+time+
    '\nInspect process ownership before resuming. Do not reset or delete the workspace.';
}

export function status(record: RecordV1 | null, details = false) {
  if (!record) return 'No orchestration run. Use /orchestrate setup, then /orchestrate start.';
  const { state, ws, phase, reason, lastResult, unapprovedPaths = [] } = record;
  const { task, plan, roles } = state;
  const action = next(state);
  const progress = `${state.history.length}/${plan.tasks.length} tasks`;
  const lines = [[phase, task && brief(task.id,40), progress].filter(Boolean).join(' · ')];
  const review=reviewerStop(record);
  if (review) {
    lines.push('Reviewer: '+label(review.reviewer)+' · blocked '+review.count+' time(s)');
  } else if ('model' in action && action.kind !== 'implement') {
    lines.push(`${action.kind==='architect'?'Architect':'Reviewer'}: ${label(action.model)}`);
  } else if (task) {
    const fallback=usingFallback(state) && roles.fallback;
    lines.push(fallback ? `Fallback: ${label(fallback)}` : `Worker: ${label(roles.worker)}`);
    if (!fallback && !state.autonomy) lines[1]+=' · '+attemptLabel(state);
  }
  if (task && state.autonomy) lines.push(attemptLabel(state));
  if (action.kind !== 'blocked' && action.kind !== 'complete') lines.push('Stage: '+action.kind);
  if (reason) lines.push('Reason: '+clean(reason).slice(0,240));
  const choice=continuationChoice(record);
  if (review) {
    if (!record.reviewBlock) lines.push('Original explanation unavailable (legacy run).');
    lines.push('Next: Inspect the blocker, then /orchestrate resume to retry independent review.');
  } else if (workerHandoff(record)) {
    if (state.feedback[0] && state.task?.checks.some(name=>state.feedback[0]!.startsWith(name+' failed (exit '))) {
      lines.push(brief(state.feedback[0],details ? 320 : 160));
    }
    lines.push('Next: Inspect the workspace and resolve the blocker, then /orchestrate resume to retry verification.');
  } else if (legacyNoChange(record)) {
    lines.push('Next: /orchestrate resume to inspect existing work or retry the empty attempt.');
  } else if (lastResult==='preflight' && phase==='blocked') {
    lines.push('No worker dispatched. Fix the environment, then /orchestrate resume to repeat preflight.');
  } else if (choice || retryableCheck(record)) {
    if ((lastResult==='checked' || lastResult==='no_progress') && state.feedback[0]) lines.push(brief(state.feedback[0],details ? 320 : 160));
    lines.push(choice ? 'Next: /orchestrate resume to inspect continuation options.' :
      'Next: Check the environment, then /orchestrate resume to retry checks on unchanged work.');
  } else if (unapprovedPaths.length) {
    const shown = details ? unapprovedPaths : unapprovedPaths.slice(0,3);
    lines.push(...shown.map(path=>'  '+(details ? clean(path) : brief(path,120))));
    if (shown.length < unapprovedPaths.length) lines.push(`  … ${unapprovedPaths.length-shown.length} more`);
    lines.push('Next: Review out-of-scope changes with /orchestrate status --details. For misplaced Swift output use /orchestrate reset.');
  } else if (reason==='implement: Session or workspace verification failed.' ||
      reason==='Verified build output quarantined; fresh verification required.') {
    lines.push('Next: /orchestrate resume to verify unchanged work, or /orchestrate reset to inspect repair options.');
  } else if (reason === 'Worker changed unapproved paths') {
    lines.push('Next: Use /orchestrate resume to check for verified build output.');
  } else if (phase === 'paused' || phase === 'interrupted') {
    lines.push('Next: Inspect /orchestrate resume.');
  }
  if (details) {
    lines.push(clean(ws.path));
    if (lastResult) lines.push('Last result: '+clean(lastResult));
    lines.push(...deferredSummary(plan));
  }
  if (phase === 'complete') lines.push('Ready for manual integration: '+clean(ws.branch));
  return lines.join('\n');
}
