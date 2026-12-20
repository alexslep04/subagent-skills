import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, initial, next, type Outcome, type Plan, type State } from '../src/loop.ts';

const worker = { provider: 'local', id: 'worker' };
const reviewer = { provider: 'other', id: 'reviewer' };
const roles = { worker, reviewer };
const task = (id: string, dependsOn: string[] = []) => ({ id, dependsOn, requirements: `implement ${id}`,
  scope: [`src/${id}`], acceptance: ['passes tests'], checks: ['unit'],
  implement: 'use TDD', review: 'check criteria', reReview: 'check fixes' });
const plan: Plan = {
  version: 1, runId: 'run', baseline: 'tree0', sourceFingerprint: 'source', instructions: [],
  methodology: 'plan-only', tasks: [task('B', ['A']), task('A')],
  finalChecks: ['integration'], completion: ['all criteria met'],
};
const single = { ...plan, tasks: [task('A')] };
type Step = 'done' | 'pass' | 'fail' | 'approved' | 'changes_requested' | 'saved';
function advance(s: State, step: Step) {
  const e = next(s);
  let outcome: Outcome;
  if (step === 'pass' || step === 'fail') {
    assert.ok(e.kind === 'check' || e.kind === 'final-check');
    outcome = { kind: 'checked', id: e.id, snapshot: e.snapshot, passed: step === 'pass', summary: 'test evidence' };
  } else if (step === 'saved') {
    assert.equal(e.kind, 'checkpoint');
    outcome = { kind: 'saved', id: e.id, snapshot: e.snapshot, commit: `commit-${e.taskId}` };
  } else {
    assert.ok(e.kind === 'implement' || e.kind === 'review' || e.kind === 'final-review');
    const key = e.key;
    outcome = { kind: 'result', snapshot: step === 'done' ? `tree-${key.attemptId}` : key.snapshot,
      result: step === 'done' ? { key, decision: step, evidence: ['worker notes'] } :
        step === 'approved' ? { key, decision: step } : { key, decision: step, feedback: ['fix boundary'] } };
  }
  return apply(s, outcome);
}
const run = (s: State, ...steps: Step[]) => steps.reduce(advance, s);

test('final evidence requests repeat only final checks, never skip independent approval',()=>{
  const state=run(initial({...single,finalReview:'verify'},roles),'done','pass','approved','saved','pass');
  const action=next(state);
  assert.ok(action.kind==='final-review');
  const refresh=apply(state,{kind:'result',snapshot:state.snapshot,
    result:{key:action.key,decision:'evidence_requested',testName:'testFinal'}});
  const check=next(refresh);
  assert.ok(check.kind==='final-check');
  assert.deepEqual(check.checks,['integration']);
  const checked=apply(refresh,{kind:'checked',snapshot:refresh.snapshot,id:check.id,passed:true,
    summary:'integration passed',reports:['testFinal'],matched:true});
  assert.equal(checked.phase,'final-review');
  assert.equal(advance(checked,'approved').phase,'complete');
});

test('skipping checks is only valid for empty stages and still requires review',()=>{
  for (const checks of [[],['unit']]) {
    const state=advance(initial({...single,tasks:[{...task('A'),checks}]},roles),'done');
    const effect=next(state);
    assert.ok(effect.kind==='check');
    const result=apply(state,{kind:'skipped',id:effect.id,snapshot:effect.snapshot});
    assert.equal(result.phase,checks.length?'blocked':'review');
    if (!checks.length) {
      assert.match(result.evidence.join(' '),/not executed/i);
      const review=next(result);
      assert.ok(review.kind==='review');
      assert.equal(apply(result,{kind:'result',snapshot:result.snapshot,
        result:{key:review.key,decision:'evidence_requested',testName:'testNothing'}}).phase,'blocked');
    }
  }
});

test('check failure skips review; only saved approval unlocks dependent task', () => {
  let s = initial(plan, roles);
  const trace: string[] = [];
  function record() {
    const e = next(s);
    assert.ok('taskId' in e);
    trace.push(`${e.kind === 'implement' ? e.role : e.kind}:${e.taskId}`);
  }
  for (const step of ['done','fail','done','pass','changes_requested','done','pass','approved','saved'] as const) {
    record();
    s = advance(s, step);
  }
  record();
  assert.deepEqual(trace, ['worker:A','check:A','worker:A','check:A','review:A','worker:A','check:A','review:A','checkpoint:A','worker:B']);
  assert.deepEqual(s.history.map(x => x.commit), ['commit-A']);
  assert.equal(next(run(s, 'done','pass','approved','saved','pass')).kind, 'complete');
  assert.equal(s.history.length, 1);
});

test('re-review uses methodology instructions and routes feedback and evidence', () => {
  const first = run(initial(single, roles), 'done','pass');
  assert.partialDeepStrictEqual(next(first), { kind: 'review', instructions: 'check criteria', evidence: ['worker notes','test evidence'] });
  const second = advance(first, 'changes_requested');
  assert.partialDeepStrictEqual(next(second), { kind: 'implement', feedback: ['fix boundary'] });
  assert.partialDeepStrictEqual(next(run(second, 'done','pass')), { kind: 'review', instructions: 'check fixes', feedback: ['fix boundary'] });
  assert.partialDeepStrictEqual(next(run(initial(single, roles), 'done','fail')), { kind: 'implement', feedback: ['test evidence'] });
});

const autoRoles={...roles,fallback:reviewer,fallbackEnabled:true};
function failed(s:State,failed:number,total=20,passed=0) {
  const checking=advance(s,'done');
  const effect=next(checking);
  assert.ok(effect.kind==='check');
  return apply(checking,{kind:'checked',id:effect.id,snapshot:effect.snapshot,passed:false,summary:'failed',
    progress:{passed,failed,total}});
}

test('adaptive guidance respects worker stalls, reservations and role separation',()=>{
  const architect={provider:'local',id:'advisor'};
  const s=failed(failed(initial(single,{...autoRoles,architect},'autonomous'),3),3);
  const action=next(s);
  assert.ok(action.kind==='architect');
  assert.equal(action.model,architect);
  assert.equal(s.attempt,3);
  assert.equal(s.autonomy?.stalls,2);
  const result=(decision:'approved'|'guidance')=>apply(s,{kind:'result',snapshot:s.snapshot,
    result:{key:action.key,decision,message:'Try a new approach'}});
  assert.equal(result('approved').phase,'blocked');
  assert.equal(result('guidance').phase,'implement');
  assert.equal(failed(result('guidance'),3).autonomy?.fallback,true);
});

test('adaptive worker questions use the reviewer as an independent advisor if unset',()=>{
  const s=initial(single,roles,'autonomous');
  const action=next(s);
  assert.ok(action.kind==='implement');
  const asking=apply(s,{kind:'result',snapshot:'partial',result:{key:action.key,decision:'consult',message:'How?'}});
  const advise=next(asking);
  assert.ok(advise.kind==='architect');
  assert.equal(advise.model,roles.reviewer);
  const resume=apply(asking,{kind:'result',snapshot:'partial',result:{key:advise.key,decision:'guidance',message:'Try this'}});
  assert.equal(resume.phase,'implement');
  assert.equal(resume.attempt,2);
  assert.equal(resume.history.length,0);
  assert.equal(resume.snapshot,'partial');
});

test('autonomous improvements extend the worker and fallback; next task resets to the worker',()=>{
  let s=initial(plan,autoRoles,'autonomous');
  for (const n of [12,9,7,5,3]) s=failed(s,n);
  assert.partialDeepStrictEqual(next(s),{kind:'implement',role:'worker'});
  assert.equal(s.autonomy?.stalls,0);
  for (const n of [5,3,4]) s=failed(s,n);
  assert.partialDeepStrictEqual(next(s),{kind:'implement',role:'fallback'});
  for (const n of [3,2,2,2,1]) s=failed(s,n);
  assert.partialDeepStrictEqual(next(s),{kind:'implement',role:'fallback'});
  s=run(s,'done','pass','changes_requested');
  assert.equal(s.autonomy?.stalls,0);
  s=run(s,'done','pass','approved','saved');
  assert.partialDeepStrictEqual(next(s),{kind:'implement',role:'worker',taskId:'B'});
  assert.equal(s.attempt,1);
  assert.equal(s.autonomy?.best,undefined);
});

test('three stalls per authorized model stop; shrinking suites and changed snapshots are not progress',()=>{
  for(const enabled of [false,true]){
    let s=initial(single,{...autoRoles,fallbackEnabled:enabled},'autonomous');
    s=failed(failed(failed(s,5),4,16),2,12);
    if(enabled){
      assert.partialDeepStrictEqual(next(s),{kind:'implement',role:'fallback'});
      s=run(s,'done','fail','done','fail','done','fail');
    }
    assert.equal(s.phase,'blocked');
    assert.match(s.reason!,/stalled/i);
  }
});

test('autonomous mode counts later checks but not repeated changes requested at review',()=>{
  const two={...single,tasks:[{...task('A'),checks:['unit','integration']}]};
  let s=initial(two,roles,'autonomous');
  s=failed(failed(s,1),1);
  s=failed(s,10,20,1);
  assert.equal(s.autonomy?.stalls,0);
  s=run(s,'done','pass','changes_requested');
  assert.equal(s.autonomy?.stalls,0);
  for(let i=0;i<3;i++) s=run(s,'done','pass','changes_requested');
  assert.equal(s.phase,'blocked');
  assert.equal(s.history.length,0);
});

for (const enabled of [false,true]) test(`bounded attempts with fallback enabled=${enabled}`, () => {
  let s = initial(single, { ...roles, fallback: reviewer, fallbackEnabled: enabled });
  const attempts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const e = next(s);
    if (e.kind !== 'implement') { attempts.push(e.kind); break; }
    attempts.push(e.role);
    s = run(s, 'done','fail');
  }
  assert.deepEqual(attempts, enabled ? ['worker','worker','worker','fallback','blocked'] : ['worker','worker','worker','blocked']);
});
test('mixed revision exhaustion launches one fallback and a distinct fresh review on the same model', () => {
  const s = run(initial(single, { ...roles, fallback: reviewer, fallbackEnabled: true }),
    'done','fail','done','pass','changes_requested','done','fail');
  const fallback = next(s);
  assert.equal(fallback.kind, 'implement');
  assert.equal(fallback.role, 'fallback');
  const after = run(s, 'done','pass');
  const review = next(after);
  assert.equal(review.kind, 'review');
  assert.deepEqual(review.model, fallback.model);
  assert.notEqual(review.key.attemptId, fallback.key.attemptId);
  assert.equal(next(advance(after, 'approved')).kind, 'checkpoint');
  assert.equal(next(advance(after, 'changes_requested')).kind, 'blocked');
});

test('stale response, changed tree, invalid verdict, agent block and provider failures halt progression', () => {
  const s = run(initial(single, roles), 'done','pass');
  const review = next(s);
  assert.equal(review.kind, 'review');
  const { key } = review;
  const ok = { kind: 'result', snapshot: key.snapshot, result: { key, decision: 'approved' } } as const;
  const bad: Outcome[] = [
    { ...ok, result: { ...ok.result, key: { ...key, attemptId: 'old' } } },
    { ...ok, snapshot: 'edited' }, { ...ok, result: { key, decision: 'done', evidence: ['bad'] } },
    { ...ok, result: { key, decision: 'blocked', reason: 'missing criteria' } },
    { kind: 'error', reason: 'quota' },
  ];
  for (const outcome of bad) assert.equal(next(apply(s, outcome)).kind, 'blocked');
  const checkpoint = advance(s, 'approved');
  const e = next(checkpoint);
  assert.equal(e.kind, 'checkpoint');
  assert.equal(next(apply(checkpoint, { kind: 'saved', id: e.id, snapshot: 'edited', commit: 'bad' })).kind, 'blocked');
});

test('no ready dependencies, empty plan, infrastructure errors and stale checks never advance', () => {
  for (const tasks of [[], [task('A',['B']),task('B',['A'])]]) assert.equal(next(initial({ ...plan, tasks }, roles)).kind, 'blocked');
  const checking = advance(initial(single, roles), 'done');
  const e = next(checking);
  assert.equal(e.kind, 'check');
  assert.equal(next(apply(checking, { kind: 'error', reason: 'missing executable' })).kind, 'blocked');
  assert.equal(next(apply(checking, { kind: 'checked', id: 'old', passed: true, summary: 'ok', snapshot: e.snapshot })).kind, 'blocked');
});

test('final checks are mandatory; final review runs once only when selected', () => {
  const s = run(initial({ ...single, finalReview: 'whole branch' }, roles), 'done','pass','approved','saved');
  assert.partialDeepStrictEqual(next(s), { kind: 'final-check', checks: ['integration'] });
  assert.equal(next(advance(s, 'fail')).kind, 'blocked');
  const reviewing = advance(s, 'pass');
  assert.partialDeepStrictEqual(next(reviewing), { kind: 'final-review', instructions: 'whole branch' });
  assert.equal(next(advance(reviewing, 'changes_requested')).kind, 'blocked');
  assert.equal(next(advance(reviewing, 'approved')).kind, 'complete');
});
