import {additionalPaths,type ScopeCheck} from './scope.ts';
import {testIdentifier} from './evidence.ts';
import { inScope, type Snapshot } from './git.ts';
import { apply, attemptsExhausted, next, noChange, revise, stalledReason, stallLimit, type Plan, type State } from './loop.ts';
import { legacyBlocker, legacyReviewerBlocker } from './protocol.ts';
import type { RecordV1 } from './store.ts';

export type Inputs = Pick<Plan, 'sourceFingerprint' | 'instructions'>;
export type Observed = Inputs & { snapshot: Snapshot; scope?:ScopeCheck; scopedContent?:boolean; newPathsOnly?:boolean; changed?: string[]; process: 'clear' | 'alive' | 'unknown' };
type Impact = string[] | 'unknown';
export type Recovery = { evidenceOnly?:boolean; reviewStop?:RecordV1['reviewBlock']; workerHandoff?:boolean; modeChoice?: 'optional' | 'required'; affected?: Impact; changed?: string[]; invalidated?: string[] } & (
  | { kind: 'blocked' | 'reprepare'; reason: string }
  | { kind: 'continue' | 'inspect'; reason: string; proposed: State });

export function affected(plan: Plan, paths: string[], touched: RecordV1['touched'] = {}): Impact {
  const impacted = new Set<string>();
  for (const path of paths) {
    const owners = plan.tasks.filter(t => inScope(path, t.scope) ||
      (Object.hasOwn(touched, t.id) && touched[t.id]!.includes(path)));
    if (!owners.length) return 'unknown';
    for (const task of owners) impacted.add(task.id);
  }
  let previous;
  do {
    previous = impacted.size;
    for (const task of plan.tasks) if (task.dependsOn.some(id => impacted.has(id))) impacted.add(task.id);
  } while (impacted.size !== previous);
  return plan.tasks.filter(task => impacted.has(task.id)).map(task => task.id);
}

// A worker handoff needs a separate human decision. Never infer it from
// arbitrary model text. Older controllers emitted one exact fixed reason.
export function workerHandoff(record:RecordV1) {
  const {state,lastResult}=record;
  if (record.phase!=='blocked' || state.phase!=='blocked' || !state.task?.checks.length ||
      record.child || record.intent || record.cleanupUnverified || record.recovered ||
      record.unapprovedPaths?.length || record.reason!==state.reason) return false;
  if (lastResult==='blocked') return !record.reviewBlock && (state.reason===legacyBlocker ||
    (state.workerStop && state.reason?.startsWith('Worker reported a blocker: '))) &&
    record.reservations.includes(`${state.plan.runId}:${state.sequence-1}`);
  return !!state.workerStop && (lastResult==='unavailable' ||
    (lastResult==='checked' && state.reason==='Verification failed after worker blocker'));
}

// Older exhausted runs have no toolchain classification.
export function retryableCheck(record:RecordV1) {
  const {state,lastResult}=record;
  if (record.phase!=='blocked' || state.phase!=='blocked' || record.child || record.intent ||
      record.cleanupUnverified || record.recovered || record.unapprovedPaths?.length) return;
  if (lastResult==='checked' && state.repairCheck && state.task?.checks.length &&
      state.reason==='Verification failed after workspace repair') return 'check';
  if (lastResult!=='unavailable' && !(lastResult==='checked' && state.task &&
      state.reason==='Implementation attempts exhausted' && attemptsExhausted(state))) return;
  if (state.task) return state.task.checks.length ? 'check' : undefined;
  if (state.history.length===state.plan.tasks.length && state.plan.finalChecks.length) return 'final-check';
}

// A rejected review can only resume as a new implementation, never as a
// check-only retry. Only offer escalation for a genuine exhausted decision.
export function continuationChoice(record:RecordV1) {
  const {state,lastResult}=record;
  if (!state.task || record.phase!=='blocked' || state.phase!=='blocked' || record.intent ||
      record.child || record.cleanupUnverified || record.recovered || record.unapprovedPaths?.length) return;
  const stalled=state.autonomy && state.autonomy.stalls>=stallLimit && state.reason===stalledReason;
  if (!stalled && !(attemptsExhausted(state) && state.reason==='Implementation attempts exhausted')) return;
  if (lastResult==='checked' && state.task.checks.length) return 'optional';
  if ((lastResult==='changes_requested' || lastResult==='no_progress') && record.reservations.includes(`${state.plan.runId}:${state.sequence-1}`)) return 'required';
}

// A terminal blocker is not a failed session or a change request. Only the
// controller's previous review reservation and matching evidence permit retry.
export function reviewerStop(record:RecordV1):RecordV1['reviewBlock'] {
  const {state,reviewBlock}=record;
  if (record.phase!=='blocked' || state.phase!=='blocked' || record.lastResult!=='blocked' ||
      record.reason!==state.reason || state.workerStop || record.child || record.intent || record.retryReview ||
      record.cleanupUnverified || record.recovered || record.unapprovedPaths?.length ||
      !record.reservations.includes(state.plan.runId+':'+(state.sequence-1))) return;
  const stage=state.task?'review':'final-review';
  if (!state.task && (!state.plan.finalReview || state.history.length!==state.plan.tasks.length)) return;
  const checks=state.task?.checks ?? state.plan.finalChecks;
  const expected=checks.length ? checks.map(name=>name+' passed').join('; ') : 'No checks configured; verification not executed';
  if (state.evidence.at(-1)!==expected) return;
  if (!reviewBlock && state.reason===legacyReviewerBlocker) return {stage,count:1,reviewer:state.roles.reviewer};
  if (reviewBlock?.stage===stage && Number.isSafeInteger(reviewBlock.count) && reviewBlock.count>0 &&
      state.reason?.startsWith('Reviewer reported a blocker: ')) return reviewBlock;
}

export function legacyNoChange(record:RecordV1) {
  const {state}=record;
  return !!state.task && record.phase==='blocked' && state.phase==='blocked' &&
    record.lastResult==='error' && state.reason==='Worker finished with no changes to review.' &&
    record.reason===state.reason && !record.intent && !record.child && !record.cleanupUnverified &&
    !record.recovered && !record.unapprovedPaths?.length && !record.retryReview && !record.reviewBlock &&
    !state.workerStop && !state.repairCheck &&
    record.reservations.includes(state.plan.runId+':'+(state.sequence-1));
}

export function interruptedWorker(record:RecordV1) {
  const {state,intent}=record;
  return (record.phase==='running'||record.phase==='paused'||record.phase==='interrupted') &&
    !record.cleanupUnverified && !record.recovered && !record.unapprovedPaths?.length &&
    !!state.task && state.phase==='implement' && intent?.kind==='implement' &&
    intent.head===record.head && intent.tree===state.snapshot &&
    intent.id===state.plan.runId+':'+state.sequence && record.reservations.includes(intent.id);
}

// Pure proposal only. The driver must obtain confirmation before persisting or executing it.
export function reconcile(record: RecordV1, actual: Observed): Recovery {
  const { state, intent } = record;
  const { snapshot } = actual;
  if (record.cleanupUnverified) {
    return { kind: 'blocked', reason: 'Process tree cleanup was not verified; inspect manually' };
  }
  if (actual.process !== 'clear' || record.recovered) {
    return { kind: 'blocked', reason: 'Uncertain ownership or incomplete history; inspect manually' };
  }
  if (actual.sourceFingerprint !== state.plan.sourceFingerprint ||
      JSON.stringify(actual.instructions) !== JSON.stringify(state.plan.instructions)) {
    return { kind: 'reprepare', reason: 'Plan or selected instructions changed' };
  }
  const cleanTask=!snapshot.paths.length && snapshot.head===snapshot.base && snapshot.tree===snapshot.headTree;
  const existing=cleanTask && actual.scopedContent===true;
  const unchanged=snapshot.head===record.head && snapshot.tree===state.snapshot && !actual.changed?.length;
  const extra=additionalPaths(state,snapshot);
  const adaptive=!!state.autonomy && !!state.task?.checks.length && actual.scope?.blocked.length===0 &&
    JSON.stringify(actual.scope.extra)===JSON.stringify(extra);
  const allowed=!extra.length || adaptive;
  const candidate=allowed && (!!snapshot.paths.length || existing);
  const interrupted=interruptedWorker(record);
  const reservedError=state.phase==='blocked' && record.phase==='blocked' && !intent && !record.child &&
    record.lastResult==='error' && record.reservations.includes(state.plan.runId+':'+(state.sequence-1));
  // All verification handoffs discard stale evidence and review authority.
  const recheck=(patch:Partial<State>={}):State=>({...state,phase:'check',sequence:state.sequence+1,
    snapshot:snapshot.tree,reason:undefined,evidence:[],reviewedPaths:undefined,consultation:undefined,...patch});
  // Pre-adaptive versions rejected the entire worker result before saving its
  // new tree. Require matching reservation, reason and exact offending paths.
  const legacyScope=reservedError && record.reason==='Worker changed unapproved paths' &&
    state.reason===record.reason && !state.workerStop && !record.reviewBlock && !record.retryReview &&
    extra.length>0 && JSON.stringify(record.unapprovedPaths)===JSON.stringify(extra);
  if (adaptive && (legacyScope || (interrupted && actual.changed?.length)) &&
      snapshot.head===record.head && snapshot.head===snapshot.base && snapshot.paths.length &&
      snapshot.tree!==state.rejectedSnapshot) {
    return {kind:'inspect',reason:'Keep adaptive project edits and require fresh checks and independent review?',
      changed:actual.changed,invalidated:['checks','review'],
      proposed:recheck()};
  }
  if (legacyNoChange(record)) {
    if (!cleanTask || !unchanged || actual.scopedContent===undefined) {
      return {kind:'blocked',reason:'Cannot recover no-change attempt on a changed or unverified workspace.'};
    }
    // The old controller already advanced sequence and reserved the last
    // attempt. Account for it once, only if this proposal is confirmed.
    const proposed=noChange({...state,reason:undefined},existing?'existing':'missing');
    if (proposed.phase==='blocked') {
      return {kind:'inspect',modeChoice:'required',reason:'The empty attempt exhausted the budget. Authorize more implementation work?',
        proposed:{...proposed,phase:'implement',reason:undefined}};
    }
    return {kind:'inspect',reason:existing?'Verify existing in-scope work and require independent review?':
      'No implementation found. Count the empty attempt and retry with corrective feedback?',proposed};
  }
  // No worker was reserved. Resume only the original assignment; run the
  // preflight again before dispatch, even on an empty initial task tree.
  if (record.lastResult==='preflight' && record.phase==='blocked' && state.phase==='blocked' &&
      state.task && !record.child && !intent && !record.unapprovedPaths?.length) {
    if (!unchanged || !allowed) {
      return {kind:'blocked',reason:'Workspace changed since preflight. Inspect before continuing.'};
    }
    return {kind:'inspect',reason:'Recheck the environment and dispatch the pending worker only if ready?',
      proposed:{...state,phase:'implement',reason:undefined}};
  }
  const reviewStop=reviewerStop(record);
  if (reviewStop) {
    if (!unchanged || (state.task && !candidate)) {
      return {kind:'blocked',reason:'Workspace changed since verification. Cannot retry the blocked review.'};
    }
    const reason=state.reason===legacyReviewerBlocker?'Original reviewer explanation unavailable (legacy run).':state.reason!;
    return {kind:'inspect',reviewStop,reason,
      proposed:{...state,phase:reviewStop.stage,sequence:state.sequence+1,reason:undefined}};
  }
  const modeChoice=continuationChoice(record);
  // Never reinterpret ordinary findings as approval. Only offer an inspected
  // legacy handoff when the rejected work and its last reservation still match.
  if (modeChoice==='required' && record.lastResult==='no_progress' && state.task?.checks.length &&
      state.rejectedSnapshot===state.snapshot && !state.refresh && !state.workerStop && !record.reviewBlock &&
      !record.retryReview && record.reason===state.reason && state.previousReview?.length===1) {
    const finding=state.previousReview[0]!;
    const names=new Set(finding.match(/\btest(?:[A-Z_]\w*)\b/g));
    const [testName]=names;
    if (names.size===1 && testIdentifier(testName) && /\bno (?:code|source) changes? (?:is |are )?(?:needed|required)\b/i.test(finding) &&
        /\b(?:proof|evidence|output|results?)\b/i.test(finding)) {
      if (!unchanged || !candidate) {
        return {kind:'blocked',reason:'Workspace changed since the evidence request. Inspect before resuming.'};
      }
      return {kind:'inspect',evidenceOnly:true,invalidated:['checks','review'],
        reason:'Confirm evidence only for '+testName+'? Repeat approved checks and independent review without granting worker attempts.',
        proposed:recheck({refresh:{snapshot:state.snapshot,testName},feedback:[finding]})};
    }
  }
  const handoff=workerHandoff(record);
  const retry=handoff ? 'check' : retryableCheck(record) ?? (modeChoice && (record.lastResult==='checked' ? 'check' : 'implement'));
  if (retry) {
    if (!unchanged) {
      return {kind:'blocked',reason:'Workspace changed since the failed check. Restore the unchanged snapshot before retrying.'};
    }
    const emptyRetry=cleanTask && retry==='implement' && record.lastResult==='no_progress';
    if (state.task && !emptyRetry && (!candidate || (handoff && !snapshot.paths.length))) {
      return {kind:'blocked',reason:'Cannot retry checks outside the approved task scope'};
    }
    if (handoff) {
      const detail=state.reason===legacyBlocker ? 'Older worker blocker: original reason unavailable.' : state.reason;
      return {kind:'inspect',workerHandoff:true,reason:detail+' Inspect the workspace before retrying.',
        invalidated:['checks','review'],proposed:recheck({workerStop:true})};
    }
    const reason=record.lastResult==='no_progress' ? 'No progress. Authorize additional attempts with corrective feedback?' :
      retry==='implement' ? 'Revise the unchanged work using the outstanding review feedback?' :
      'Rerun approved checks on the unchanged snapshot? No new implementation attempts are granted by verification alone. Required review still applies.';
    return {kind:'inspect',reason,modeChoice,
      proposed:recheck({phase:retry})};
  }
  const effect = next(state);
  const stage = state.task ? 'review' : 'final-review';
  const legacyReview = state.reason === `${stage} failed; inspect provider, executable or workspace`;
  if (reservedError && (record.retryReview === stage || legacyReview)) {
    if (!unchanged || !allowed) {
      return { kind:'blocked', reason:'Workspace changed since verification. Recheck the original snapshot before retrying review.' };
    }
    return { kind:'inspect', reason:`Retry ${stage} on the unchanged verified snapshot? This starts a new reviewer session.`,
      proposed:{...state,phase:stage,sequence:state.sequence+1,reason:undefined} };
  }
  // Older launchers discarded the underlying worker error. Never infer success from it.
  // Offer a verified, user-confirmed handoff of existing edits, not a replay of the worker.
  const scopedWorker=reservedError && snapshot.head===record.head && snapshot.paths.length>0 &&
    !!state.task?.checks.length && allowed;
  if (scopedWorker && (state.reason==='implement: Session or workspace verification failed.' ||
      state.reason==='Verified build output quarantined; fresh verification required.') &&
      record.reason===state.reason && !record.unapprovedPaths?.length && unchanged) {
    return {kind:'inspect',reason:'Verify unchanged work? Failure stops without another worker. Success requires independent review.',
      invalidated:['checks','review'],proposed:recheck({repairCheck:true})};
  }
  const generated = snapshot.generated ?? [];
  const artifact = scopedWorker && state.reason === 'Worker changed unapproved paths' &&
    !record.unapprovedPaths?.length && generated.some(file => {
      const packageDir = file.slice(0,file.lastIndexOf('/')+1);
      return snapshot.paths.some(path=>path.startsWith(packageDir));
    });
  // The failed revision may have produced only a build artifact. Recheck the
  // existing work even if its filtered tree is identical to the last attempt.
  if (artifact && snapshot.tree === state.snapshot) {
    return {kind:'inspect',reason:`Exclude verified Swift test output (${generated.join(', ')}) and run fresh checks and review?`,
      invalidated:['checks','review'],proposed:recheck()};
  }
  const legacyEdits = scopedWorker && snapshot.tree !== state.snapshot &&
    (artifact || state.reason === 'implement failed; inspect provider, executable or workspace');
  if ((effect.kind === 'blocked' && !legacyEdits) || effect.kind === 'complete') {
    return { kind: 'blocked', reason: state.reason ?? 'Run already complete' };
  }
  if (intent && (effect.kind === 'blocked' || intent.kind !== effect.kind || intent.id !== ('key' in effect ? effect.key.attemptId : effect.id))) {
    return { kind: 'blocked', reason: 'Unmatched action in checkpoint' };
  }
  if (intent?.kind==='implement' && !interruptedWorker(record)) {
    return {kind:'blocked',reason:'Cannot verify interrupted worker reservation and snapshot.'};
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
    // Compare to the last observed tree, not the last approved task's entire diff.
    const changed = actual.changed ?? snapshot.paths;
    const impact = affected(state.plan, changed, record.touched);
    const details = { affected: impact, changed, invalidated: ['checks', 'review'] };
    const task = state.task;
    if (snapshot.head!==record.head) return {...details,kind:'blocked',reason:'Unexpected Git HEAD. Inspect before recovery.'};
    const outside=task?changed.filter(path=>!inScope(path,task.scope)):[];
    const preview=(paths:string[])=>paths.slice(0,3).join(', ').slice(0,240)+(paths.length>3?' …':'');
    if (outside.length) return {...details,kind:'blocked',
      reason:'Outside the current task scope: '+preview(outside)+'. Inspect these paths before resuming.'};
    if (!task || !changed.length || impact==='unknown') {
      return { ...details, kind: 'blocked', reason: 'Unknown edit impact; broader verification required' };
    }
    const prior=state.history.filter(item=>impact.includes(item.taskId));
    // An earlier directory declaration alone is not ownership of every future file.
    // Never make this exception for known prior edits, missing inventories or a
    // general manual edit. Require a reserved assignment and explicit file scope.
    const newAssignment=interrupted && actual.newPathsOnly && task.checks.length &&
      changed.every(p=>task.scope.includes(p)) && snapshot.paths.every(p=>inScope(p,task.scope)) &&
      prior.every(({taskId})=>{
        const earlier=state.plan.tasks.find(t=>t.id===taskId);
        return earlier && Object.hasOwn(record.touched,taskId) &&
          !changed.some(p=>earlier.scope.includes(p)||record.touched[taskId]!.includes(p));
      });
    if (prior.length && !newAssignment) {
      return { ...details, kind: 'blocked', reason:'Inspect changes overlapping prior work: '+preview(changed) };
    }
    if ((!snapshot.paths.length && !existing) || snapshot.tree===state.rejectedSnapshot) {
      return {...details,kind:'blocked',reason:'Edits removed the work or restored a rejected snapshot. Inspect before resuming.'};
    }
    const proposed=recheck();
    const reason = legacyEdits
      ? 'Previous worker completion was not verified. Inspect the existing work, then run fresh checks and independent review?'
      : 'Keep edits and repeat checks and review?';
    return { ...details, kind: 'inspect', reason:interrupted
      ? 'Interrupted worker edits. Inspect the changes, repeat approved checks and require independent review?' : reason, proposed };
  }
  if (intent && 'key' in effect) {
    const consumed = { ...state, sequence: state.sequence + 1 };
    const proposed = effect.kind==='implement' ? revise(consumed,state.feedback) : consumed;
    if (proposed.phase==='blocked') return {kind:'blocked',reason:'Interrupted attempt exhausted the authorized limit'};
    return { kind: 'inspect', reason: 'Interrupted assignment consumed; launch a fresh attempt?', proposed };
  }
  return { kind: intent ? 'inspect' : 'continue', reason: intent ? `Retry interrupted ${effect.kind}?` : 'Resume verified state?', proposed: state };
}
