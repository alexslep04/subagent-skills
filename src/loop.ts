import type { Binding } from './pi.ts';
import { matchesKey, type AssignmentKey, type Result } from './protocol.ts';

export type Task = {
  id: string;
  dependsOn: string[];
  requirements: string;
  acceptance: string[];
  scope: string[];
  checks: string[];
  implement: string;
  review: string;
  reReview: string;
};
export type Plan = {
  version: 1;
  runId: string;
  baseline: string;
  sourceFingerprint: string;
  methodology: string;
  instructions: { path: string; fingerprint: string }[];
  tasks: Task[];
  deferred?: { id:string; reason:string }[];
  finalChecks: string[];
  finalReview?: string;
  completion: string[];
};
export type Roles = {
  worker: Binding;
  reviewer: Binding;
  architect?: Binding;
  fallback?: Binding;
  fallbackEnabled?: boolean;
};

export type ExecutionMode = 'bounded' | 'autonomous';
type Progress = { passed:number; failed?:number; total?:number };
type Autonomy = { stalls:number; fallback:boolean; best?:Progress; rechecking?:boolean };

type Assignment = { key: AssignmentKey; model: Binding; instructions: string; feedback: string[] };
type Local = { id: string; snapshot: string };
export type Effect =
  | (Assignment & { kind: 'implement'; taskId: string; role: 'worker' | 'fallback' })
  | (Assignment & { kind:'architect'; evidence:string[] })
  | (Assignment & { kind: 'review'; taskId: string; evidence: string[] })
  | (Assignment & { kind: 'final-review'; evidence: string[] })
  | (Local & { kind: 'check'; taskId: string; checks: string[] })
  | (Local & { kind: 'final-check'; checks: string[] })
  | (Local & { kind: 'checkpoint'; taskId: string })
  | { kind: 'blocked'; reason: string }
  | { kind: 'complete' };
export type Outcome =
  | { kind: 'result'; result: Result; snapshot: string; additionalPaths?:string[]; noChange?:'missing'|'existing'|'rejected' }
  | (Local & { kind: 'unavailable'; reason:string })
  | (Local & { kind: 'skipped' })
  | (Local & { kind: 'checked'; passed: boolean; summary: string; progress?:Progress; reports?:string[]; matched?:boolean; structural?:boolean })
  | (Local & { kind: 'saved'; commit: string })
  | { kind: 'error'; reason: string; missingDecision?:boolean };

// Serializable state only. The driver persists intent before executing the next effect.
export type State = {
  plan: Plan;
  roles: Roles;
  history: { taskId: string; snapshot: string; commit: string }[];
  sequence: number;
  snapshot: string;
  task?: Task;
  attempt: number;
  autonomy?: Autonomy;
  retriedDecision?:string;
  consultation?: {question:string;returnTo:'implement'|'review'|'final-review'};
  advice?: {snapshot:string;message:string};
  reviewedPaths?: {snapshot:string;paths:string[]};
  feedback: string[];
  previousReview?: string[];
  rejectedSnapshot?: string;
  refresh?: {snapshot:string;testName:string};
  workerStop?: true;
  repairCheck?: true;
  evidence: string[];
  phase: Effect['kind'];
  reason?: string;
};
function block(s: State, reason: string): State {
  return { ...s, phase: 'blocked', reason };
}
function schedule(s: State): State {
  delete s.consultation;
  delete s.retriedDecision;
  delete s.advice;
  delete s.reviewedPaths;
  delete s.rejectedSnapshot;
  delete s.refresh;
  const completed = new Set(s.history.map(item => item.taskId));
  const tasks = s.plan.tasks;
  if (!tasks.length || new Set(tasks.map(task => task.id)).size !== tasks.length) {
    return block(s, 'Empty or duplicate tasks');
  }
  if (completed.size === tasks.length) return { ...s, task: undefined, phase: 'final-check' };
  const task = tasks.find(t => !completed.has(t.id) && t.dependsOn.every(id => completed.has(id)));
  if (!task) return block(s, 'No dependency-ready task');
  return { ...s, task, phase: 'implement', attempt: 1, feedback: [], previousReview: undefined, evidence: [],
    ...(s.autonomy && {autonomy:{stalls:0,fallback:false}}) };
}
export function initial(plan: Plan, roles: Roles, mode:ExecutionMode='bounded'): State {
  return schedule({ plan, roles, history: [], sequence: 1, snapshot: plan.baseline,
    ...(mode==='autonomous' && {autonomy:{stalls:0,fallback:false}}),
    attempt: 0, feedback: [], evidence: [], phase: 'implement' });
}

export const stalledReason = 'Autonomous execution stalled; inspect before continuing';
const workerAttempts = 3;
export const stallLimit = 3;
export function usingFallback(s:State) {
  return s.autonomy?.fallback ?? (s.attempt > workerAttempts);
}
export function attemptsExhausted(s:State) {
  return !s.autonomy && s.attempt >= workerAttempts + (s.roles.fallbackEnabled && s.roles.fallback ? 1 : 0);
}

// Compare against the task's best result, not the previous attempt. Oscillation,
// file churn and reworded review feedback must not keep a task alive forever.
function measure(current:Autonomy, result:Progress):Autonomy {
  const best=current.best;
  const sameStage=best && result.passed===best.passed;
  const improved=best && (result.passed>best.passed || (sameStage &&
    result.failed!==undefined && best.failed!==undefined && result.failed<best.failed &&
    result.total!==undefined && best.total!==undefined && result.total>=best.total));
  const baseline=!best || (sameStage && best.failed===undefined && result.failed!==undefined);
  return {fallback:current.fallback,stalls:improved || current.rechecking ? 0 : current.stalls+1,
    best:improved || baseline ? result : best};
}

export function canConsult(s:State) {
  return !!s.autonomy && !s.consultation && s.advice?.snapshot!==s.snapshot;
}

function consult(s:State,question:string,returnTo:NonNullable<State['consultation']>['returnTo']):State {
  return {...s,phase:'architect',consultation:{question,returnTo}};
}

export function revise(s: State, feedback: string[], progress:Progress={passed:0}): State {
  // Verification-only recovery keeps the original exhausted budget, even
  // if a check improves or the independent reviewer requests a revision.
  if (s.autonomy && s.autonomy.stalls>=stallLimit) return block({...s,feedback},stalledReason);
  if (attemptsExhausted(s)) return block({ ...s, feedback }, 'Implementation attempts exhausted');
  if (s.autonomy) {
    let autonomy=measure(s.autonomy,progress);
    if (autonomy.stalls>=stallLimit) {
      if (autonomy.fallback || !s.roles.fallbackEnabled || !s.roles.fallback) {
        return block({...s,autonomy,feedback},stalledReason);
      }
      autonomy={...autonomy,fallback:true,stalls:0};
    }
    s={...s,autonomy};
  }
  const retry:State={ ...s, phase: 'implement', attempt: s.attempt + 1, feedback, evidence: [] };
  if (s.autonomy?.stalls===stallLimit-1 && s.roles.architect && !s.advice) {
    return consult(retry,'Repeated stalls. Diagnose the outstanding findings and suggest a different concrete approach.','implement');
  }
  return retry;
}

// The caller already consumed the worker reservation. Reuse the same
// revision limits and preserve outstanding findings without stacking hints.
export function noChange(s:State,kind:'missing'|'existing'|'rejected'):State {
  if (kind==='existing') return {...s,phase:'check',evidence:['Git: no task diff; inspect existing in-scope files.']};
  const hint=kind==='rejected'
    ? 'No changes addressed the outstanding review. Use the editing tools to implement the requested fixes within scope.'
    : 'No changes to review and no existing implementation found in scope. Use the editing tools to implement the task, not just describe it.';
  const feedback=[hint,...(kind==='rejected'?s.previousReview ?? []:s.feedback).filter(item=>item!==hint)];
  return revise({...s,evidence:[]},feedback);
}

export function next(s: State): Effect {
  const { phase: kind, plan, roles, snapshot, task } = s;
  const id = `${plan.runId}:${s.sequence}`;
  const key = (stage: AssignmentKey['stage']): AssignmentKey => ({
    runId: plan.runId, taskId: task?.id ?? '$final', attemptId: id, stage, snapshot,
  });
  switch (kind) {
    case 'blocked': return { kind, reason: s.reason ?? 'Blocked' };
    case 'complete': return { kind };
    case 'architect':
      if (!s.autonomy || !s.consultation) return {kind:'blocked',reason:'Missing architecture assignment'};
      return {kind,key:key('architect'),model:roles.architect??roles.reviewer,
        instructions:'Advise on the engineering question within the approved requirements. Never grant permissions, approve work or implement it.',
        feedback:[s.consultation.question,...s.feedback],evidence:s.evidence};
    case 'final-check': return { kind, id, snapshot, checks: plan.finalChecks };
    case 'final-review':
      if (!plan.finalReview) return { kind: 'blocked', reason: 'Missing final review instructions' };
      return { kind, model: roles.reviewer, key: key('final'), instructions: plan.finalReview,
        evidence: s.evidence, feedback: s.refresh ? ['Verify the requested test: '+s.refresh.testName] : [] };
  }
  if (!task) return { kind: 'blocked', reason: 'Missing task' };
  const taskId = task.id;
  switch (kind) {
    case 'implement': {
      const fallback = usingFallback(s);
      const model = fallback ? roles.fallbackEnabled && roles.fallback : roles.worker;
      if (!model) return { kind: 'blocked', reason: 'Fallback not authorized' };
      return { kind, taskId, model, role: fallback ? 'fallback' : 'worker',
        key: key('implement'), instructions: task.implement, feedback: s.feedback };
    }
    case 'check': return { kind, taskId, id, snapshot, checks: task.checks };
    case 'review': return { kind, taskId, key: key('review'), model: roles.reviewer,
      instructions: s.previousReview ? task.reReview : task.review,
      feedback: s.previousReview ?? [], evidence: s.evidence };
    case 'checkpoint': return { kind, taskId, id, snapshot };
  }
}

export function apply(state: State, outcome: Outcome): State {
  const effect = next(state);
  if (effect.kind === 'complete' || effect.kind === 'blocked') return state;
  const s = { ...state, sequence: state.sequence + 1 };
  if (outcome.kind === 'error') {
    const stage=effect.kind+':'+s.snapshot;
    if (s.autonomy && outcome.missingDecision && 'key' in effect && effect.kind!=='implement' && s.retriedDecision!==stage) {
      return {...s,retriedDecision:stage};
    }
    return block(s, outcome.reason);
  }
  if (!outcome.snapshot || (effect.kind !== 'implement' && outcome.snapshot !== s.snapshot)) {
    return block(s, 'Workspace changed; revalidate before continuing');
  }
  if (outcome.kind === 'result' && 'key' in effect) {
    const result = outcome.result;
    if (!matchesKey(result.key, effect.key)) return block(s, 'Stale assignment');
    if (result.decision === 'blocked') {
      if (effect.kind==='implement' && result.workerStop) {
        return block({...s,workerStop:true,snapshot:outcome.snapshot},result.reason);
      }
      return block(s, result.reason);
    }
    if (effect.kind==='architect') {
      if (result.decision!=='guidance'||!s.consultation) return block(s,'Invalid architecture response');
      const {returnTo}=s.consultation;
      delete s.consultation;
      return {...s,phase:returnTo,advice:{snapshot:s.snapshot,message:result.message}};
    }
    if (result.decision==='consult') {
      if (!canConsult(s)) return block(s,'Architecture guidance already supplied or unavailable');
      if (effect.kind==='implement') {
        const retry=revise({...s,snapshot:outcome.snapshot},s.feedback);
        return retry.phase==='blocked'?retry:consult(retry,result.message,'implement');
      }
      return consult(s,result.message,effect.kind);
    }
    if (effect.kind === 'implement') {
      if (result.decision !== 'done') return block(s, 'Invalid worker verdict');
      if (outcome.noChange) return noChange({...s,snapshot:outcome.snapshot},outcome.noChange);
      return { ...s, phase: 'check', snapshot: outcome.snapshot, evidence: result.evidence };
    }
    if (result.decision === 'approved') {
      if (effect.kind==='review' && outcome.additionalPaths?.length) {
        if (!s.autonomy || !s.task?.checks.length) return block(s,'Additional files require verified autonomous review');
        s.reviewedPaths={snapshot:s.snapshot,paths:outcome.additionalPaths};
      }
      return { ...s, phase: effect.kind === 'review' ? 'checkpoint' : 'complete' };
    }
    if (result.decision==='evidence_requested') {
      const final=effect.kind==='final-review';
      if (!(final?s.plan.finalChecks:s.task!.checks).length) return block(s,'Named evidence unavailable: no approved checks');
      if (s.refresh?.snapshot===s.snapshot) return block(s,'Named evidence already refreshed; inspect before continuing');
      const refresh={snapshot:s.snapshot,testName:result.testName};
      const previousReview=[...(s.previousReview??[]),'Verify the requested test: '+result.testName];
      return {...s,refresh,previousReview,phase:final?'final-check':'check',evidence:[]};
    }
    if (result.decision !== 'changes_requested') return block(s, 'Invalid review verdict');
    if (effect.kind === 'final-review') return block({ ...s, feedback: result.feedback }, 'Final review findings');
    return revise({ ...s, previousReview: result.feedback, rejectedSnapshot:s.snapshot }, result.feedback, {passed:s.task!.checks.length});
  }
  if (outcome.kind === 'unavailable' && (effect.kind === 'check' || effect.kind === 'final-check') &&
      effect.id === outcome.id && effect.checks.length) return block(s,outcome.reason);
  if ((outcome.kind === 'checked' || outcome.kind === 'skipped') &&
      (effect.kind === 'check' || effect.kind === 'final-check') && outcome.id === effect.id) {
    if ((outcome.kind === 'skipped') !== !effect.checks.length) return block(s,'Check outcome does not match required checks');
    const summary = outcome.kind === 'skipped' ? 'No checks configured; verification not executed' : outcome.summary;
    const reports=outcome.kind==='checked'?outcome.reports??[]:[];
    if (s.refresh?.snapshot===s.snapshot) {
      if (outcome.kind!=='checked'||!outcome.passed) return block(s,'Evidence refresh failed: '+summary);
      if (!outcome.matched) return block({...s,evidence:[...reports,summary]},'Approved checks did not report a pass for '+s.refresh.testName);
    }
    if (effect.kind === 'final-check') {
      if (outcome.kind === 'checked' && !outcome.passed) return block(s, summary);
      return { ...s, phase: s.plan.finalReview ? 'final-review' : 'complete', evidence: [...reports,summary] };
    }
    if (outcome.kind === 'checked' && !outcome.passed) {
      if (s.repairCheck) return block({...s,feedback:[summary]},'Verification failed after workspace repair');
      if (s.workerStop) return block({...s,feedback:[summary]},'Verification failed after worker blocker');
      return revise(s, [summary], outcome.progress);
    }
    delete s.workerStop;
    delete s.repairCheck;
    const checked:State={ ...s, phase: 'review', evidence: [...s.evidence, ...reports, summary] };
    if (outcome.kind==='checked' && outcome.structural && canConsult(s) && s.roles.architect) {
      return consult(checked,'Assess changes to existing files beyond the plan. Advise the reviewer on compatibility, design and required cleanup.','review');
    }
    return checked;
  }
  if (outcome.kind === 'saved' && effect.kind === 'checkpoint' && outcome.id === effect.id && outcome.commit.trim()) {
    const entry = { taskId: effect.taskId, snapshot: outcome.snapshot, commit: outcome.commit };
    return schedule({ ...s, history: [...s.history, entry] });
  }
  return block(s, 'Unexpected or stale outcome');
}
