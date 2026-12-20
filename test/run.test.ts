import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, repo } from './fixtures/repo.ts';
import { inspect, openWorkspace } from '../src/git.ts';
import { initial, type Plan } from '../src/loop.ts';
import { openStore, type RecordV1 } from '../src/store.ts';
import { drive, type RunContext } from '../src/run.ts';
import { status } from '../src/view.ts';
import { affected, reconcile, type Observed } from '../src/recover.ts';

const entrypoint = fileURLToPath(new URL('./fixtures/scripted-agent.mjs', import.meta.url));
const model = { provider: 'fixture', id: 'agent' };
const fresh = () => new AbortController().signal;
const resume = { sourceFingerprint: 'source', instructions: [], confirm: async () => true };
async function setup(t: TestContext, ids = ['B']) {
  const f = await repo();
  t.after(f.cleanup);
  const ws = await openWorkspace(f.root, 'demo');
  const plan: Plan = { version: 1, runId: 'demo', baseline: await git(f.root,'rev-parse','HEAD^{tree}'),
    sourceFingerprint: 'source', instructions: [], methodology: 'plan-only', completion: ['done'],
    tasks: ids.map(id => ({ id, dependsOn: [], requirements: `write ${id}`, acceptance: ['done'],
      scope: [`${id}.txt`], checks: ['unit'], implement: 'implement', review: 'verify criteria', reReview: 'verify criteria again' })),
    finalChecks: ['unit'], finalReview: 'verify criteria across branch' };
  const state = initial(plan, { worker: model, reviewer: model });
  const store = await openStore(join(f.dir,'private'),f.root);
  const ctx: RunContext = { store, start: { ws, state }, resources: { entrypoint, skills: [], extensions: [], workerTools: ['write'] },
    checks: { unit: { executable: process.execPath, argv: [entrypoint, 'check'] } } };
  return { ws, state, store, ctx };
}

const requested='testVisibleSlotWithoutCardIdentityIsUnsafe';
for (const mode of ['approve','missing','repeat','failed','legacy'] as const) {
  test('named evidence refresh: '+mode,async t=>{
    const {ctx,ws,store,state}=await setup(t);
    let workers=0,reviews=0,checks=0;
    if(mode==='legacy') state.autonomy={stalls:0,fallback:false};
    ctx.command=async(_spec,_signal,hooks)=>{
      checks++;
      hooks.onStdout?.(Buffer.from("PRIVATE_LOG\nTest Case 'Suite.testFirst' passed (0.01 seconds)\n"));
      if(checks>1 && mode!=='missing'){
        hooks.onStderr?.(Buffer.from("Test Case 'Suite."+requested.slice(0,15)));
        hooks.onStderr?.(Buffer.from(requested.slice(15)+"' passed (0.008 seconds)\r\r\nExecuted 2 tests, with 0 failures\n"));
      }
      return {state:'exited',code:checks===2&&mode==='failed'?1:0,signal:null};
    };
    ctx.agent=async({key,prompt})=>{
      if(key.stage==='implement'){
        if(++workers===1) await writeFile(join(ws.path,'B.txt'),'fixed');
        return {key,decision:'done',evidence:[requested]};
      }
      if(key.stage==='final') return {key,decision:'approved'};
      reviews++;
      assert.doesNotMatch(prompt,/PRIVATE_LOG/);
      if(reviews===1){
        if(mode==='legacy') return {key,decision:'changes_requested',feedback:['Provide named test output for '+requested+'; no code change is needed.']};
        assert.match(prompt,/Suite.testFirst/);
        assert.ok(!prompt.includes(requested));
      } else assert.match(prompt,/Suite\.testVisibleSlotWithoutCardIdentityIsUnsafe/);
      if(reviews===1||mode==='repeat') return {key,decision:'evidence_requested',testName:requested};
      return {key,decision:'approved'};
    };
    let result=await drive(ctx,fresh());
    if(mode==='legacy'){
      const prior=(await store.read())!;
      assert.equal(prior.lastResult,'no_progress');
      const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline),changed:[]};
      const recovery=reconcile(prior,actual);
      assert.partialDeepStrictEqual(recovery,{kind:'inspect',proposed:{phase:'check',attempt:workers,autonomy:{stalls:3}}});
      for(const bad of [{...prior,reservations:[]},{...prior,state:{...prior.state,previousReview:['Fix the implementation']}}]){
        const p=reconcile(bad,actual);
        assert.ok(!('proposed' in p)||p.proposed.phase!=='check');
      }
      assert.equal(reconcile(prior,{...actual,changed:['B.txt']}).kind,'blocked');
      await drive({...ctx,start:undefined,resume:{...resume,confirm:async()=>false}},fresh());
      assert.deepEqual(await store.read(),prior);
      result=await drive({...ctx,start:undefined,resume},fresh());
      assert.equal(workers,prior.state.attempt);
    } else assert.equal(workers,1);
    const ok=mode==='approve'||mode==='legacy';
    assert.equal(result.phase,ok?'complete':'blocked');
    assert.equal(checks,ok?3:2);
    assert.equal(reviews,mode==='missing'||mode==='failed'?1:2);
    assert.doesNotMatch(JSON.stringify(await store.read()),/PRIVATE_LOG/);
  });
}

test('two real tasks: failed check, review rejection, revision, two Git checkpoints and final review', async t => {
  const { ctx, store, ws } = await setup(t, ['A','B']);
  const final = await drive(ctx, fresh());
  assert.equal(final.phase, 'complete');
  assert.equal(final.history.length, 2);
  assert.equal(await readFile(join(ws.path,'A.txt'),'utf8'), 'fixed');
  assert.equal(await git(ws.path, 'rev-list','--count',`${ws.baseline}..HEAD`), '2');
  const saved = (await store.read())!;
  assert.equal(saved.phase, 'complete');
  assert.equal(saved.reservations.length, 8); // 4 workers, 3 task reviews and 1 final review
  assert.doesNotMatch(JSON.stringify(saved), /PRIVATE_CHECK_OUTPUT|PRIVATE_WORKER_OUTPUT/);
  assert.equal(await git(ws.root, 'rev-parse','HEAD'), ws.baseline);
  await assert.rejects(drive(ctx, fresh()), /existing/i);
});

test('empty scope retries with corrective feedback and escalates only within the authorized budget',async t=>{
  for (const autonomous of [false,true]) {
    const {ctx,state,store}=await setup(t);
    state.roles={...state.roles,fallback:{...model,id:'backup'},fallbackEnabled:true};
    if (autonomous) state.autonomy={stalls:0,fallback:false};
    const calls:string[]=[],prompts:string[]=[];
    let checks=0;
    ctx.agent=async job=>{
      calls.push(job.model.id);
      prompts.push(job.prompt);
      return {key:job.key,decision:'done',evidence:['already implemented']};
    };
    ctx.command=async()=>{checks++;return {state:'exited',code:0,signal:null};};
    const stopped=await drive(ctx,fresh());
    const saved=(await store.read())!;
    assert.deepEqual(calls,['agent','agent','agent',...(autonomous?['backup','backup','backup']:['backup'])]);
    for(const prompt of prompts.slice(1)) {
      assert.match(prompt,/no changes/i);
      assert.match(prompt,/editing tools/i);
      assert.doesNotMatch(prompt,/already implemented/);
    }
    assert.equal(checks,0);
    assert.equal(stopped.phase,'blocked');
    assert.equal(stopped.attempt,calls.length);
    assert.equal(stopped.history.length,0);
    if (autonomous) assert.equal(stopped.autonomy?.stalls,3);
    assert.equal(saved.lastResult,'no_progress');
    assert.equal(new Set(saved.reservations).size,calls.length);
    assert.match(status(saved),/no changes.*resume/is);
    const snapshot=await inspect(saved.ws,saved.head);
    const proposal=reconcile(saved,{...resume,process:'clear',snapshot});
    assert.equal(proposal.modeChoice,'required');
    assert.ok('proposed' in proposal && proposal.proposed.phase==='implement');
  }
});

test('explicit blocker takes precedence over no progress',async t=>{
  const {ctx,store}=await setup(t);
  const stopped=await drive({...ctx,agent:async job=>({key:job.key,decision:'blocked',reason:'Worker reported a blocker'})},fresh());
  assert.equal(stopped.phase,'blocked');
  assert.match(stopped.reason!,/reported a blocker/);
  assert.equal((await store.read())!.reservations.length,1);
});

test('unchanged existing work runs checks and independent review without an empty commit',async t=>{
  const {ctx,ws,state,store}=await setup(t,['base']);
  const events:string[]=[],reviews:string[]=[];
  ctx.command=async()=>{events.push('check');return {state:'exited',code:0,signal:null};};
  ctx.agent=async job=>{
    events.push(job.key.stage);
    if(job.key.stage==='implement') return {key:job.key,decision:'done',evidence:['invented']};
    reviews.push(job.prompt);
    return {key:job.key,decision:'approved'};
  };
  const done=await drive(ctx,fresh());
  assert.equal(done.phase,'complete');
  assert.deepEqual(events,['implement','check','review','check','final']);
  assert.match(reviews[0]!,/inspect.*existing/i);
  assert.match(reviews[0]!,/unit passed/);
  assert.doesNotMatch(reviews[0]!,/invented/);
  assert.equal(done.history[0]?.commit,ws.baseline);
  assert.equal(done.history[0]?.snapshot,state.plan.baseline);
  assert.equal(await git(ws.path,'rev-parse','HEAD'),ws.baseline);
  assert.deepEqual((await store.read())!.touched.base,[]);
});

test('unchanged failed checks return findings and a rejected tree cannot be approved by repeating a no-op',async t=>{
  const {ctx,ws}=await setup(t,['base']);
  const prompts:string[]=[];
  let checks=0,reviews=0;
  ctx.command=async()=>({state:'exited',code:++checks===1?1:0,signal:null});
  ctx.agent=async job=>{
    if(job.key.stage==='implement'){
      prompts.push(job.prompt);
      return {key:job.key,decision:'done',evidence:[]};
    }
    if(++reviews===1)return {key:job.key,decision:'changes_requested',feedback:['fix validation']};
    return {key:job.key,decision:'approved'};
  };
  const stopped=await drive(ctx,fresh());
  assert.equal(stopped.phase,'blocked');
  assert.equal(prompts.length,3);
  assert.match(prompts[1]!,/unit failed/);
  assert.match(prompts[2]!,/fix validation/);
  assert.equal(reviews,1);
  assert.equal(await git(ws.path,'rev-parse','HEAD'),ws.baseline);
});

test('a real implementation after an empty response can complete without an intervention',async t=>{
  const {ctx,ws}=await setup(t);
  let workers=0;
  ctx.agent=async job=>{
    if(job.key.stage!=='implement') return {key:job.key,decision:'approved'};
    if(++workers===2) await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async()=>({state:'exited',code:0,signal:null});
  const done=await drive(ctx,fresh());
  assert.equal(done.phase,'complete');
  assert.equal(workers,2);
  assert.notEqual(done.history[0]!.commit,ws.baseline);
});

test('removing all partial work during a pause cannot send an empty scope straight to review',async t=>{
  const {state,ws}=await setup(t);
  await writeFile(join(ws.path,'B.txt'),'partial');
  const prior=await inspect(ws,ws.baseline);
  await (await import('node:fs/promises')).unlink(join(ws.path,'B.txt'));
  const record:RecordV1={version:1,ws,head:ws.baseline,phase:'paused',reservations:[],touched:{},
    state:{...state,phase:'check',snapshot:prior.tree}};
  const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline),changed:['B.txt'],scopedContent:false};
  const result=reconcile(record,actual);
  assert.ok(!('proposed' in result) || result.proposed.phase==='implement');
});

test('legacy no-change recovery counts the reservation once, refuses drift and does not dispatch on cancellation',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  await drive(ctx,AbortSignal.abort());
  const reason='Worker finished with no changes to review.';
  const legacy:RecordV1={...(await store.read())!,reason,phase:'blocked',lastResult:'error',reservations:['demo:1'],
    state:{...state,phase:'blocked',reason,sequence:2,autonomy:{fallback:false,stalls:0}}};
  const lease=await store.claim();
  try {await store.save(lease,legacy);} finally {await store.release(lease);}
  const saved=(await store.read())!;
  assert.match(status(saved),/resume/);
  const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline),scopedContent:false};
  const next=reconcile(saved,actual);
  assert.partialDeepStrictEqual(next,{kind:'inspect',proposed:{phase:'implement',attempt:2,autonomy:{stalls:1}}});
  const exhausted=reconcile({...saved,state:{...saved.state,autonomy:{fallback:true,stalls:2}}},actual);
  assert.equal(exhausted.modeChoice,'required');
  for(const patch of [{lastResult:'blocked'},{reservations:[]},{child:{pid:1,startedAt:1}},{unapprovedPaths:['x']},
    {cleanupUnverified:true},{recovered:true},{intent:{id:'demo:1',kind:'implement',tree:'x',head:'y'}}]){
    assert.equal(reconcile({...saved,...patch},actual).kind,'blocked');
  }
  assert.equal(reconcile(saved,{...actual,sourceFingerprint:'changed'}).kind,'reprepare');
  assert.equal(reconcile(saved,{...actual,process:'unknown'}).kind,'blocked');
  for(const patch of [{tree:'new'},{head:'new'},{paths:['other']}]){
    assert.equal(reconcile(saved,{...actual,snapshot:{...actual.snapshot,...patch}}).kind,'blocked');
  }
  let workers=0;
  ctx.agent=async job=>{
    if(job.key.stage!=='implement')return {key:job.key,decision:'approved'};
    workers++;
    assert.match(job.prompt,/editing tools/);
    await writeFile(join(ws.path,'B.txt'),'done');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async()=>({state:'exited',code:0,signal:null});
  const retry={...ctx,start:undefined,resume};
  await drive({...retry,resume:{...resume,confirm:async()=>false}},fresh());
  assert.deepEqual(await store.read(),saved);
  assert.equal(workers,0);
  const done=await drive(retry,fresh());
  assert.equal(done.phase,'complete');
  assert.equal(workers,1);
  assert.deepEqual((await store.read())!.reservations.slice(0,2),['demo:1','demo:2']);
});

test('legacy existing work can recover unavailable checks and a blocked review without a new worker',async t=>{
  const {ctx,state,store,ws}=await setup(t,['base']);
  await drive(ctx,AbortSignal.abort());
  const reason='Worker finished with no changes to review.';
  const saved:RecordV1={...(await store.read())!,phase:'blocked',lastResult:'error',reason,reservations:['demo:1'],
    state:{...state,phase:'blocked',reason,sequence:2}};
  const lease=await store.claim();
  try {await store.save(lease,saved);} finally {await store.release(lease);}
  let checks=0;
  const stages:string[]=[];
  ctx.command=async()=>{
    if(++checks===1)throw Object.assign(Error('missing'),{syscall:'spawn test',code:'ENOENT'});
    return {state:'exited',code:0,signal:null};
  };
  ctx.agent=async job=>{
    stages.push(job.key.stage);
    if(stages.length===1)return {key:job.key,decision:'blocked',reason:'Reviewer reported a blocker: Need context'};
    return {key:job.key,decision:'approved'};
  };
  const retry={...ctx,start:undefined,resume};
  assert.equal((await drive(retry,fresh())).phase,'blocked');
  assert.equal((await store.read())!.lastResult,'unavailable');
  assert.equal((await drive(retry,fresh())).phase,'blocked');
  assert.equal((await store.read())!.reviewBlock?.count,1);
  const done=await drive(retry,fresh());
  assert.equal(done.phase,'complete');
  assert.equal(done.history[0]?.commit,ws.baseline);
  assert.equal(checks,3);
  assert.deepEqual(stages,['review','review','final']);
});

test('aborted before spawn, missing checks, unavailable executables and quota errors never auto-retry', async t => {
  const { ctx, store } = await setup(t);
  await drive(ctx, AbortSignal.abort());
  assert.deepEqual((await store.read())?.reservations, []);
  const continued = { ...ctx, start: undefined, resume };
  const stopped = await drive({ ...continued, agent: async () => { throw Error('quota SECRET'); } }, fresh());
  assert.equal(stopped.phase, 'blocked');
  assert.equal((await store.read())?.reservations.length, 1);
  assert.ok(!JSON.stringify(await store.read()).includes('SECRET'));
  for (const missing of [true, false]) {
    const { ctx: c, store: db } = await setup(t);
    c.checks = missing ? {} : { unit: { executable: 'does-not-exist-999', argv: [] } };
    const result = await drive(c, fresh());
    assert.equal(result.phase, 'blocked');
    assert.ok((await db.read())!.reservations.length <= 1);
    if (!missing) assert.match(result.reason!,/does-not-exist-999/);
  }
});

test('driver persists progress from split check summaries without saving private output',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  ctx.start!.state=initial(state.plan,state.roles,'autonomous');
  let count=0;
  ctx.agent=async job=>{
    if(job.key.stage!=='implement') return {key:job.key,decision:'approved'};
    await writeFile(join(ws.path,'B.txt'),'revision '+(++count));
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async(_spec,_signal,hooks)=>{
    hooks.onStdout?.(Buffer.from('PRIVATE_RESULT\nExecuted 10 tests, wi'));
    hooks.onStdout?.(Buffer.from('th '+(5-count)+' failures\n'));
    return {state:'exited',code:count<5?1:0,signal:null};
  };
  const done=await drive(ctx,fresh());
  assert.equal(done.phase,'complete');
  assert.equal(count,5);
  assert.doesNotMatch(JSON.stringify(await store.read()),/PRIVATE_RESULT/);
});

test('a missing relative executable fails at spawn without spending revisions or reporting a pass',async t=>{
  const {ctx,ws,store}=await setup(t);
  ctx.checks.unit={executable:'./missing-tool-123',argv:['test']};
  ctx.agent=async job=>{
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  const result=await drive(ctx,fresh());
  assert.equal(result.attempt,1);
  assert.equal((await store.read())!.lastResult,'unavailable');
  assert.match(result.reason!,/unit.*executable/i);
});

test('a split compiler diagnostic reaches the next worker and blocked status without raw output',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  state.attempt=2;
  const prompts:string[]=[];
  ctx.agent=async job=>{
    prompts.push(job.prompt);
    await writeFile(join(ws.path,'B.txt'),'changes');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async(_spec,_signal,hooks)=>{
    hooks.onStderr?.(Buffer.from('PRIVATE_LOG\n/tmp/private/Core.swift:32:9: err'));
    hooks.onStderr?.(Buffer.from('or: cannot find type Room in scope\n'));
    hooks.onStdout?.(Buffer.alloc(20000,65));
    hooks.onStderr?.(Buffer.alloc(20000,66));
    return {state:'exited',code:1,signal:null};
  };
  await drive(ctx,fresh());
  const saved=(await store.read())!;
  assert.match(prompts[1]!,/Core.swift:32:9: cannot find type Room in scope/);
  assert.match(status(saved),/Core.swift:32:9/);
  assert.doesNotMatch(JSON.stringify([prompts,saved]),/PRIVATE_LOG|tmp\\?\/private|BBBBBBBBBBBB/);
});

test('an oversized out-of-scope build blocks before a diff and permits only unchanged scoped verification after repair',async t=>{
  const {ctx,ws,store}=await setup(t);
  let count=0;
  ctx.agent=async job=>{
    if (++count===1) await writeFile(join(ws.path,'B.txt'),'candidate');
    else await writeFile(join(ws.path,'huge.txt'),'x'.repeat(17*1024*1024));
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async()=>({state:'exited',code:1,signal:null});
  await drive(ctx,fresh());
  const record=(await store.read())!;
  assert.deepEqual(record.unapprovedPaths,['huge.txt']);
  const reason='implement: Session or workspace verification failed.';
  const legacy={...record,reason,unapprovedPaths:undefined,state:{...record.state,reason}};
  const snapshot=await inspect(ws,ws.baseline,false);
  assert.equal(reconcile(legacy,{...resume,snapshot,process:'clear'}).kind,'blocked');
  await (await import('node:fs/promises')).unlink(join(ws.path,'huge.txt'));
  const actual:Observed={...resume,snapshot:await inspect(ws,ws.baseline),process:'clear'};
  assert.partialDeepStrictEqual(reconcile(legacy,actual),{kind:'inspect',proposed:{phase:'check',evidence:[],attempt:2}});
  for(const patch of [{reservations:[]},{recovered:true},{cleanupUnverified:true},{lastResult:'blocked'}]){
    assert.equal(reconcile({...legacy,...patch},actual).kind,'blocked');
  }
});

test('preflight pauses without reserving a worker and rechecks the same assignment on resume',async t=>{
  const {ctx,store,state,ws}=await setup(t);
  state.autonomy={fallback:false,stalls:2,best:{passed:0}};
  let missing=true,workers=0;
  ctx.environment=async executable=>({executable,blocker:missing?'SDKROOT unavailable':undefined});
  ctx.agent=async job=>{
    if(job.key.stage==='implement'){
      workers++;
      await writeFile(join(ws.path,'B.txt'),'work');
    }
    return job.key.stage==='implement'?{key:job.key,decision:'done',evidence:[]}:{key:job.key,decision:'approved'};
  };
  ctx.command=async()=>({state:'exited',code:0,signal:null});
  const stopped=await drive(ctx,fresh());
  assert.match(stopped.reason!,/SDKROOT/);
  assert.equal(workers,0);
  assert.deepEqual(stopped.autonomy,state.autonomy);
  assert.equal(stopped.attempt,1);
  const record=(await store.read())!;
  assert.deepEqual(record.reservations,[]);
  assert.equal(record.lastResult,'preflight');
  const retry={...ctx,start:undefined,resume};
  assert.equal((await drive(retry,fresh())).phase,'blocked');
  missing=false;
  assert.equal((await drive(retry,fresh())).phase,'complete');
  assert.equal(workers,1);
});

test('SDK repair retries only the Swift subprocess without scoring a stall or recording environment values',async t=>{
  const {ctx,store,state,ws}=await setup(t);
  state.autonomy={fallback:false,stalls:2};
  let workers=0,checks=0;
  ctx.checks.unit={executable:'./swift',argv:['test']};
  ctx.environment=async executable=>({executable,env:{SDKROOT:checks?'PRIVATE_REPAIRED':'PRIVATE_STALE'}});
  ctx.agent=async job=>{
    workers++;
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  const roots:string[]=[];
  ctx.command=async(spec,_signal,hooks)=>{
    roots.push(spec.env?.SDKROOT??'');
    checks++;
    hooks.onStderr?.(Buffer.from('\x1b[31merror:\x1b[0m unable to load standard library for target\n'));
    return {state:'exited',code:1,signal:null};
  };
  const stopped=await drive(ctx,fresh());
  assert.deepEqual(roots,['PRIVATE_STALE','PRIVATE_REPAIRED']);
  assert.equal(workers,1);
  assert.equal(stopped.attempt,1);
  assert.deepEqual(stopped.autonomy,state.autonomy);
  assert.equal((await store.read())!.lastResult,'unavailable');
  assert.doesNotMatch(JSON.stringify(await store.read()),/PRIVATE_/);
});

test('Swift cache corruption retries once in new scratch, without deleting old files or starting another worker',async t=>{
  const {ctx,store,state,ws}=await setup(t);
  state.autonomy={stalls:2,fallback:false};
  ctx.checks.unit={executable:'./swift',argv:['test']};
  const paths:string[]=[];
  const {mkdir}=await import('node:fs/promises');
  const old='.build/pi-'+process.platform;
  await mkdir(join(ws.path,old),{recursive:true});
  await writeFile(join(ws.path,old,'keep'),'previous build');
  await git(ws.path,'config','core.excludesFile',join(store.dir,'excludes'));
  await writeFile(join(store.dir,'excludes'),'.build/\n');
  ctx.agent=async job=>{
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async(spec,_signal,hooks)=>{
    paths.push(spec.argv.at(-1)!);
    hooks.onStderr?.(Buffer.from('error: unable to open build database: database disk image is malformed\n'));
    return {state:'exited',code:1,signal:null};
  };
  const blocked=await drive(ctx,fresh());
  assert.equal(paths.length,2);
  assert.equal(paths[0],old);
  assert.ok(paths[1]!.startsWith(old+'-'));
  assert.equal(await readFile(join(ws.path,old,'keep'),'utf8'),'previous build');
  assert.equal((await store.read())!.lastResult,'unavailable');
  assert.match(blocked.reason!,/cache/i);
  assert.deepEqual(blocked.autonomy,state.autonomy);
});

test('a failed check cannot change sources and trigger an automatic cache retry',async t=>{
  const {ctx,ws,store}=await setup(t);
  ctx.checks.unit={executable:'./swift',argv:['test']};
  let calls=0;
  ctx.agent=async job=>{
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async(_spec,_signal,hooks)=>{
    calls++;
    await writeFile(join(ws.path,'B.txt'),'unexpected');
    hooks.onStderr?.(Buffer.from('error: build.db: database is locked\n'));
    return {state:'exited',code:1,signal:null};
  };
  await drive(ctx,fresh());
  assert.equal(calls,1);
  assert.equal((await store.read())!.phase,'interrupted');
});

test('unexplained Swift exit cannot exhaust the worker, but a real compiler error still reaches the next worker',async t=>{
  const {ctx,store,state,ws}=await setup(t);
  state.autonomy={fallback:false,stalls:0};
  ctx.checks.unit={executable:'./swift',argv:['test']};
  let checks=0;
  const prompts:string[]=[];
  ctx.agent=async job=>{
    prompts.push(job.prompt);
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async(_spec,_signal,hooks)=>{
    if(!checks++)hooks.onStderr?.(Buffer.from('Core.swift:7:3: error: cannot find type Room in scope\n'));
    return {state:'exited',code:1,signal:null};
  };
  const result=await drive(ctx,fresh());
  assert.equal(result.attempt,2);
  assert.equal(result.autonomy?.stalls,1);
  assert.match(prompts[1]!,/Core.swift:7:3/);
  assert.equal((await store.read())!.lastResult,'unavailable');
});

test('broken Swift SDK stops before spending a revision and never stores raw diagnostics',async t=>{
  const {ctx,ws,store}=await setup(t);
  let workers=0;
  ctx.checks.unit={executable:'./swift',argv:['test']};
  ctx.agent=async job=>{
    workers++;
    await writeFile(join(ws.path,'B.txt'),'work');
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async (_spec,_signal,hooks)=>{
    hooks.onStderr?.(Buffer.from('PRIVATE_TOOL_OUTPUT\\file\n<unknown>:0: error: unable to load sta'));
    hooks.onStdout?.(Buffer.from('progress'));
    hooks.onStderr?.(Buffer.from("ndard library for target 'x86_64-unknown-windows-msvc'\n"));
    hooks.onStderr?.(Buffer.alloc(100000,65));
    return {state:'exited',code:1,signal:null};
  };
  const stopped=await drive(ctx,fresh());
  assert.equal(workers,1);
  assert.equal(stopped.phase,'blocked');
  assert.equal(stopped.attempt,1);
  assert.match(stopped.reason!,/unit.*SDKROOT.*PATH/);
  const record=(await store.read())!;
  assert.equal(record.lastResult,'unavailable');
  assert.doesNotMatch(JSON.stringify(record),/PRIVATE_TOOL_OUTPUT|unit passed/);
});

test('blocked workers can hand off unchanged scoped work only for confirmed checks and fresh review',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  state.autonomy={fallback:false,stalls:1};
  const stages:string[]=[];
  ctx.agent=async job=>{
    stages.push(job.key.stage);
    if(job.key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'candidate');
      return {key:job.key,decision:'blocked',workerStop:true,reason:'Worker reported a blocker: verify locally'};
    }
    return {key:job.key,decision:'approved'};
  };
  let checks=0;
  ctx.command=async()=>({state:'exited',code:++checks===1?1:0,signal:null});
  await drive(ctx,fresh());
  const saved=(await store.read())!;
  const snapshot=await inspect(ws,ws.baseline);
  const actual:Observed={...resume,snapshot,process:'clear'};
  const reason='Worker reported a blocker; inspect the task and workspace.';
  const legacy:RecordV1={...saved,reason,state:{...saved.state,reason,workerStop:undefined,
    snapshot:snapshot.tree,feedback:['unit failed (exit 1); reproduce with the approved check']}};
  assert.partialDeepStrictEqual(reconcile(legacy,actual),{kind:'inspect',workerHandoff:true,proposed:{phase:'check'}});
  assert.equal(saved.state.snapshot,snapshot.tree);
  assert.match(status(saved),/resume/);
  for(const record of [saved,legacy]){
    for(const patch of [{child:{pid:1,startedAt:0}},{reservations:[]},{cleanupUnverified:true},{recovered:true},
      {unapprovedPaths:['elsewhere']},{lastResult:'changes_requested'},{intent:{head:'',id:'',tree:'',kind:'implement'}}]){
      assert.equal(reconcile({...record,...patch},actual).kind,'blocked');
    }
    for(const patch of [{tree:'bad'},{head:'bad'},{paths:[]},{paths:['elsewhere']}]){
      assert.equal(reconcile(record,{...actual,snapshot:{...snapshot,...patch}}).kind,'blocked');
    }
    assert.equal(reconcile(record,{...actual,process:'unknown'}).kind,'blocked');
    assert.equal(reconcile(record,{...actual,sourceFingerprint:'changed'}).kind,'reprepare');
  }
  assert.equal(reconcile({...legacy,state:{...legacy.state,reason:'Reviewer reported a blocker.'}},actual).kind,'blocked');
  const retry={...ctx,start:undefined,resume};
  await drive({...retry,resume:{...resume,confirm:async()=>false}},fresh());
  assert.deepEqual(await store.read(),saved);
  const failed=await drive(retry,fresh());
  assert.equal(failed.phase,'blocked');
  assert.equal(failed.attempt,1);
  assert.deepEqual(stages,['implement']);
  assert.equal(checks,1);
  assert.equal((await drive(retry,fresh())).phase,'complete');
  assert.deepEqual(stages,['implement','review','final']);
  assert.equal(checks,3);
});

test('confirmed check-only recovery for exhausted fallback keeps the limit and requires fresh review',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  state.attempt=4;
  state.roles={...state.roles,fallback:model,fallbackEnabled:true};
  const events:string[]=[];
  let fail=true;
  ctx.agent=async job=>{
    events.push(job.key.stage);
    if (job.key.stage==='implement') {
      await writeFile(join(ws.path,'B.txt'),'fallback edit');
      return {key:job.key,decision:'done',evidence:[]};
    }
    assert.match(job.prompt,/unit passed/);
    return {key:job.key,decision:'approved'};
  };
  ctx.command=async()=>{
    events.push('check');
    return {state:'exited',code:fail?1:0,signal:null};
  };
  const blocked=await drive(ctx,fresh());
  assert.equal(blocked.reason,'Implementation attempts exhausted');
  const record=(await store.read())!;
  assert.match(status(record),/unit failed.*orchestrate resume/s);
  const snapshot=await inspect(ws,ws.baseline);
  const actual:Observed={...resume,process:'clear',snapshot};
  for (const lastResult of ['blocked','error','changes_requested']) {
    assert.equal(reconcile({...record,lastResult},actual).kind,'blocked');
  }
  assert.equal(reconcile({...record,cleanupUnverified:true},actual).kind,'blocked');
  assert.equal(reconcile({...record,state:{...record.state,attempt:1}},actual).kind,'blocked');
  assert.equal(reconcile(record,{...actual,process:'alive'}).kind,'blocked');
  assert.equal(reconcile(record,{...actual,snapshot:{...snapshot,head:'new'}}).kind,'blocked');
  assert.equal(reconcile(record,{...actual,snapshot:{...snapshot,paths:['other']}}).kind,'blocked');
  assert.equal(reconcile(record,{...actual,sourceFingerprint:'new'}).kind,'reprepare');
  const retry={...ctx,start:undefined,resume};
  await drive({...retry,resume:{...resume,confirm:async p=>{
    assert.ok('proposed' in p);
    assert.equal(p.proposed.phase,'check');
    assert.equal(p.proposed.attempt,4);
    assert.match(p.reason,/unchanged.*no new implementation/i);
    return false;
  }}},fresh());
  assert.deepEqual(await store.read(),record);
  await writeFile(join(ws.path,'B.txt'),'edited');
  await assert.rejects(drive(retry,fresh()),/changed/i);
  await writeFile(join(ws.path,'B.txt'),'fallback edit');
  assert.equal((await drive(retry,fresh())).phase,'blocked');
  assert.deepEqual(events,['implement','check','check']);
  fail=false;
  assert.equal((await drive(retry,fresh())).phase,'complete');
  assert.deepEqual(events,['implement','check','check','check','review','check','final']);
  assert.equal(await git(ws.path,'show','HEAD:B.txt'),'fallback edit');
});

test('exhausted run can explicitly switch to autonomous fallback after rechecking unchanged work',async t=>{
  const {ctx,state,ws,store}=await setup(t);
  const backup={...model,id:'backup'};
  state.roles={...state.roles,fallback:backup,fallbackEnabled:true};
  state.attempt=4;
  const events:string[]=[];
  ctx.agent=async job=>{
    events.push(job.key.stage+':'+job.model.id);
    if(job.key.stage!=='implement') return {key:job.key,decision:'approved'};
    await writeFile(join(ws.path,'B.txt'),'edit '+events.length);
    return {key:job.key,decision:'done',evidence:[]};
  };
  ctx.command=async()=>{
    events.push('check');
    return {state:'exited',code:events.length<5 ? 1:0,signal:null};
  };
  const first=await drive(ctx,fresh());
  assert.equal(first.reason,'Implementation attempts exhausted');
  const record=(await store.read())!;
  const retry={...ctx,start:undefined,resume:{...resume,confirm:async()=> 'autonomous' as const}};
  await writeFile(join(ws.path,'B.txt'),'manual');
  await assert.rejects(drive(retry,fresh()),/changed/i);
  await writeFile(join(ws.path,'B.txt'),'edit 1');
  await drive({...retry,resume:{...resume,confirm:async p=>{
    assert.equal(p.modeChoice,'optional');
    return false;
  }}},fresh());
  assert.deepEqual(await store.read(),record);
  const done=await drive(retry,fresh());
  assert.equal(done.phase,'complete');
  assert.ok(done.autonomy);
  assert.deepEqual(events,['implement:backup','check','check','implement:backup','check','review:agent','check','final:agent']);
});

test('stalled verification only cannot grant a revision even on improved checks or rejected review',async t=>{
  const {ctx,state,store,ws}=await setup(t);
  state.autonomy={stalls:2,fallback:false,best:{passed:0}};
  const calls:string[]=[];
  ctx.agent=async job=>{
    calls.push(job.key.stage);
    if(job.key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'work');
      return {key:job.key,decision:'done',evidence:[]};
    }
    return {key:job.key,decision:'changes_requested',feedback:['revise']};
  };
  let fail=true;
  ctx.command=async()=>({state:'exited',code:fail?1:0,signal:null});
  const stalled=await drive(ctx,fresh());
  assert.equal(stalled.autonomy?.stalls,3);
  const prior=(await store.read())!;
  const actual:Observed={...resume,snapshot:await inspect(ws,ws.baseline),process:'clear'};
  assert.equal(reconcile(prior,actual).modeChoice,'optional');
  const retry={...ctx,start:undefined,resume};
  assert.deepEqual((await drive(retry,fresh())).autonomy,stalled.autonomy);
  fail=false;
  const rejected=await drive(retry,fresh());
  assert.equal(rejected.phase,'blocked');
  assert.deepEqual(calls,['implement','review']);
  assert.equal(reconcile((await store.read())!,actual).modeChoice,'required');
});

test('autonomous interruption consumes a stall and an exhausted review requires explicit opt-in',async t=>{
  const {state,ws}=await setup(t);
  await writeFile(join(ws.path,'B.txt'),'current');
  const snapshot=await inspect(ws,ws.baseline);
  const saved:RecordV1={version:1,ws,head:ws.baseline,phase:'paused',touched:{},reservations:['demo:1'],
    intent:{id:'demo:1',kind:'implement',tree:snapshot.tree,head:ws.baseline},
    state:{...state,roles:{...state.roles,fallback:model,fallbackEnabled:true},snapshot:snapshot.tree,
      attempt:8,autonomy:{stalls:2,fallback:false}}};
  const actual:Observed={...resume,process:'clear',snapshot};
  const proposal=reconcile(saved,actual);
  assert.ok('proposed' in proposal);
  assert.equal(proposal.proposed.autonomy?.fallback,true);
  assert.equal(proposal.proposed.autonomy?.stalls,0);
  const exhausted:RecordV1={...saved,intent:undefined,phase:'blocked',lastResult:'changes_requested',
    state:{...state,snapshot:snapshot.tree,phase:'blocked',attempt:3,sequence:2,
      feedback:['fix the issue'],reason:'Implementation attempts exhausted'}};
  const change=reconcile(exhausted,actual);
  assert.equal(change.modeChoice,'required');
  assert.ok('proposed' in change);
  assert.equal(change.proposed.phase,'implement');
  assert.deepEqual(change.proposed.feedback,['fix the issue']);
  assert.equal(reconcile({...exhausted,lastResult:'blocked'},actual).kind,'blocked');
});

test('tool restoration can retry task and final verification without another worker',async t=>{
  const {ctx,ws,store}=await setup(t);
  const launches:string[]=[];
  ctx.agent=async job=>{
    launches.push(job.key.stage);
    if(job.key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'work');
      return {key:job.key,decision:'done',evidence:[]};
    }
    return {key:job.key,decision:'approved'};
  };
  ctx.checks.unit={executable:'./swift',argv:['test']};
  let calls=0;
  ctx.command=async(_spec,_signal,hooks)=>{
    calls++;
    if(calls===1 || calls===3){
      hooks.onStdout?.(Buffer.from('error: unable to load standard library for target'));
      return {state:'exited',code:1,signal:null};
    }
    return {state:'exited',code:0,signal:null};
  };
  assert.equal((await drive(ctx,fresh())).phase,'blocked');
  assert.match(status(await store.read()),/SDKROOT.*orchestrate resume/s);
  const retry={...ctx,start:undefined,resume};
  const finalBlock=await drive(retry,fresh());
  assert.equal(finalBlock.phase,'blocked');
  assert.equal(finalBlock.history.length,1);
  assert.equal((await drive(retry,fresh())).phase,'complete');
  assert.equal(calls,4);
  assert.deepEqual(launches,['implement','review','final']);
});

test('old scope block with verified Swift output rechecks unchanged work without resetting attempts',async t=>{
  const {ws,state}=await setup(t);
  const reason='Worker changed unapproved paths';
  await writeFile(join(ws.path,'B.txt'),'existing');
  const snapshot={...await inspect(ws,ws.baseline),generated:['Info.plist']};
  const saved:RecordV1={version:1,ws,head:ws.baseline,phase:'blocked',reason,lastResult:'error',
    state:{...state,phase:'blocked',snapshot:snapshot.tree,attempt:3,sequence:6,reason},
    touched:{},reservations:['demo:5']};
  const actual:Observed={...resume,process:'clear',snapshot,changed:[]};
  const result=reconcile(saved,actual);
  assert.ok('proposed' in result);
  assert.equal(result.proposed.phase,'check');
  assert.equal(result.proposed.attempt,3);
  assert.equal(result.proposed.snapshot,snapshot.tree);
  assert.match(result.reason,/Info.plist/);
  for (const bad of [{generated:[]},{head:'other'},{paths:['unrelated.txt']},{paths:[]}]) {
    assert.equal(reconcile(saved,{...actual,snapshot:{...snapshot,...bad}}).kind,'blocked');
  }
  assert.equal(reconcile({...saved,cleanupUnverified:true},actual).kind,'blocked');
  assert.equal(reconcile({...saved,lastResult:'blocked'},actual).kind,'blocked');
  assert.equal(reconcile({...saved,reservations:[]},actual).kind,'blocked');
  assert.equal(reconcile({...saved,unapprovedPaths:['outside.txt']},actual).kind,'blocked');
  assert.equal(reconcile(saved,{...actual,snapshot:{...snapshot,generated:['Unrelated/Info.plist']}}).kind,'blocked');
  assert.equal(reconcile(saved,{...actual,process:'alive'}).kind,'blocked');
});

test('legacy implementation failure: offer existing scoped edits for fresh checks and review only after confirmation',async t=>{
  const {ctx,ws,store}=await setup(t);
  await drive({...ctx,agent:async()=>{ throw Error('old failure'); }},fresh());
  const saved=(await store.read())!;
  const reason='implement failed; inspect provider, executable or workspace';
  const legacy={...saved,reason,state:{...saved.state,reason}};
  const lease=await store.claim();
  try { await store.save(lease,legacy); } finally { await store.release(lease); }
  const resumed={...ctx,start:undefined,resume};
  await assert.rejects(drive(resumed,fresh()),/implement failed/);
  await writeFile(join(ws.path,'B.txt'),'existing');
  const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline)};
  assert.equal(reconcile({...legacy,lastResult:'blocked'},actual).kind,'blocked');
  assert.equal(reconcile({...legacy,cleanupUnverified:true},actual).kind,'blocked');
  assert.equal(reconcile(legacy,{...actual,process:'unknown'}).kind,'blocked');
  assert.equal(reconcile(legacy,{...actual,changed:['other.txt']}).kind,'blocked');
  await drive({...resumed,resume:{...resume,confirm:async proposal=>{
    assert.match(proposal.reason,/existing work/i);
    assert.match(proposal.diff!,/\+existing/);
    return false;
  }}},fresh());
  assert.deepEqual(await store.read(),legacy);
  const final=await drive(resumed,fresh());
  assert.equal(final.phase,'complete');
  assert.equal((await store.read())!.reservations.length,3); // original worker, reviewer, final reviewer
  assert.equal(await git(ws.path,'show','HEAD:B.txt'),'existing');
});

test('review blockers preserve evidence; only a repeated blocker permits a one-session alternate',async t=>{
  const {ctx,state,ws,store}=await setup(t);
  state.autonomy={stalls:1,fallback:false};
  state.roles.fallback={provider:'fixture',id:'backup'};
  const stages:string[]=[];
  const reason='Reviewer reported a blocker: missing device authorization';
  let checks=0;
  ctx.command=async()=>{checks++;return {state:'exited',code:0,signal:null};};
  ctx.agent=async job=>{
    stages.push(job.key.stage+':'+job.model.id);
    if (job.key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'candidate');
      return {key:job.key,decision:'done',evidence:[]};
    }
    assert.match(job.prompt,/unit passed/);
    if(job.key.stage==='review' && job.model.id==='agent') return {key:job.key,decision:'blocked',reason};
    return {key:job.key,decision:'approved'};
  };
  await drive(ctx,fresh());
  const first=(await store.read())!;
  assert.equal(first.reviewBlock?.count,1);
  assert.match(status(first),/Reviewer:.*missing device authorization.*resume/s);
  const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline)};
  const old='Reviewer reported a blocker.';
  const legacy={...first,reviewBlock:undefined,reason:old,state:{...first.state,reason:old}};
  const proposal=reconcile(legacy,actual);
  assert.ok('proposed' in proposal);
  assert.match(proposal.reason,/unavailable/i);
  assert.equal(proposal.proposed.phase,'review');
  assert.deepEqual(proposal.proposed.evidence,first.state.evidence);
  for(const patch of [{lastResult:'changes_requested'},{child:{pid:1,startedAt:1}},{reservations:[]},
    {cleanupUnverified:true},{recovered:true},{unapprovedPaths:['other']},{state:{...legacy.state,evidence:[]}},
    {state:{...legacy.state,workerStop:true as const}},{state:{...legacy.state,reason:'Worker reported a blocker'}}]){
    assert.equal(reconcile({...legacy,...patch},actual).kind,'blocked');
  }
  for(const patch of [{head:'moved'},{tree:'edited'},{paths:['outside']}]) {
    assert.equal(reconcile(first,{...actual,snapshot:{...actual.snapshot,...patch}}).kind,'blocked');
  }
  assert.equal(reconcile(first,{...actual,process:'unknown'}).kind,'blocked');
  assert.equal(reconcile(first,{...actual,sourceFingerprint:'new'}).kind,'reprepare');
  const alternate={provider:'fixture',id:'independent'};
  const reviewers=[alternate,model,state.roles.fallback];
  const retry={...ctx,start:undefined,resume:{...resume,reviewers}};
  await assert.rejects(drive({...retry,resume:{...retry.resume,confirm:async()=>({reviewer:alternate})}},fresh()),/alternate/i);
  assert.deepEqual(await store.read(),first);
  await drive(retry,fresh());
  const repeated=(await store.read())!;
  assert.equal(repeated.reviewBlock?.count,2);
  assert.deepEqual(repeated.state.autonomy,first.state.autonomy);
  assert.equal(repeated.state.attempt,first.state.attempt);
  assert.equal(checks,1);
  for(const reviewer of [model,state.roles.fallback,{...alternate,id:'not-in-scope'}]){
    await assert.rejects(drive({...retry,resume:{...retry.resume,confirm:async()=>({reviewer})}},fresh()),/alternate/i);
  }
  const done=await drive({...retry,resume:{...retry.resume,confirm:async p=>{
    assert.deepEqual(p.alternates,[alternate]);
    return {reviewer:alternate};
  }}},fresh());
  assert.equal(done.phase,'complete');
  assert.equal(checks,2);
  assert.deepEqual(stages,['implement:agent','review:agent','review:agent','review:independent','final:agent']);
  assert.deepEqual(done.roles,state.roles);
  assert.equal((await store.read())?.reviewBlock,undefined);
});

test('confirmed final reviewer retry does not repeat checks or implementation',async t=>{
  const {ctx,ws,store}=await setup(t);
  let calls=0,checks=0;
  ctx.command=async()=>{checks++;return {state:'exited',code:0,signal:null};};
  ctx.agent=async job=>{
    if(job.key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'candidate');
      return {key:job.key,decision:'done',evidence:[]};
    }
    if(job.key.stage==='final' && ++calls===1) return {key:job.key,decision:'blocked',reason:'Reviewer reported a blocker: missing context'};
    return {key:job.key,decision:'approved'};
  };
  await drive(ctx,fresh());
  const saved=(await store.read())!;
  assert.equal(saved.reviewBlock?.stage,'final-review');
  const done=await drive({...ctx,start:undefined,resume:{...resume,confirm:async p=>{
    assert.ok('proposed' in p && p.proposed.phase==='final-review');
    return true;
  }}},fresh());
  assert.equal(done.phase,'complete');
  assert.equal(checks,2);
  assert.equal(calls,2);
  assert.equal((await store.read())!.reservations.length,4);
});

test('confirmed retry of a failed review uses the same checked tree, not another worker or check',async t=>{
  const {ctx,ws,store}=await setup(t);
  const stages:string[]=[];
  ctx.agent=async job=>{
    stages.push(job.key.stage);
    if (job.key.stage==='implement') {
      await writeFile(join(ws.path,'B.txt'),'existing');
      return {key:job.key,decision:'done',evidence:[]};
    }
    if (stages.length===2) throw Error('SECRET');
    return {key:job.key,decision:'approved'};
  };
  const stopped=await drive(ctx,fresh());
  assert.equal(stopped.phase,'blocked');
  assert.doesNotMatch(stopped.reason!,/SECRET/);
  const saved=(await store.read())!;
  const actual:Observed={...resume,process:'clear',snapshot:await inspect(ws,ws.baseline)};
  const reason='review failed; inspect provider, executable or workspace';
  const legacy={...saved,retryReview:undefined,reason,state:{...saved.state,reason}};
  assert.equal(reconcile(legacy,actual).kind,'inspect');
  assert.equal(reconcile({...legacy,lastResult:'blocked'},actual).kind,'blocked');
  assert.equal(reconcile(legacy,{...actual,process:'unknown'}).kind,'blocked');
  assert.equal(reconcile(legacy,{...actual,snapshot:{...actual.snapshot,tree:'drift'}}).kind,'blocked');
  const resumed={...ctx,start:undefined,resume};
  await drive({...resumed,resume:{...resume,confirm:async proposal=>{
    assert.match(proposal.reason,/retry.*review/i); return false;
  }}},fresh());
  assert.deepEqual(await store.read(),saved);
  const result=await drive(resumed,fresh());
  assert.equal(result.phase,'complete');
  assert.deepEqual(stages,['implement','review','review','final']);
  assert.equal(new Set((await store.read())!.reservations).size,4);
});

test('live status observes lease and process tree without rewriting a stale checkpoint',async t=>{
  const {ws,state,store}=await setup(t);
  const record:RecordV1={version:1,ws,state,phase:'running',head:ws.baseline,reservations:[],touched:{},
    child:{pid:123,startedAt:Date.now()}};
  const lease=await store.claim();
  await store.save(lease,record);
  const {liveStatus}=await import('../src/view.ts');
  assert.match(await liveStatus(store,false,async()=>'alive'),/^running/);
  await store.activity!(lease,record);
  assert.match(await liveStatus(store,false,async()=>'alive'),/Last child activity: \d{4}-/);
  await store.release(lease);
  assert.match(await liveStatus(store,false,async()=>'clear'),/^interrupted.*Last checkpoint: \d{4}-/s);
  for(const result of ['unknown','alive'] as const)
    assert.match(await liveStatus(store,false,async()=>result),/^uncertain/);
  const lock=join(store.dir,'owner.json');
  await writeFile(lock,'{}');
  assert.match(await liveStatus(store,false,async()=>'clear'),/^uncertain/);
  assert.equal(JSON.stringify(await store.read()),JSON.stringify(record));
});

async function orphan(t:TestContext){
  const {ctx,ws,state,store}=await setup(t);
  const {createHash}=await import('node:crypto');
  const policyDigest=createHash('sha256').update(JSON.stringify([ctx.resources,ctx.checks])).digest('hex');
  await writeFile(join(ws.path,'B.txt'),'saved work');
  const {tree}=await inspect(ws,ws.baseline);
  const record:RecordV1={version:1,ws,state:{...state,snapshot:tree,rejectedSnapshot:tree},phase:'running',
    head:ws.baseline,reservations:['demo:1'],touched:{},policyDigest,
    intent:{kind:'implement',head:ws.baseline,tree,id:'demo:1'},child:{pid:2147483646,startedAt:Date.now()}};
  const lease=await store.claim();
  await store.save(lease,record);
  await store.release(lease);
  const file=join(ws.path,'probe.txt');
  await writeFile(file,'private probe\r\n');
  return {ctx:{...ctx,start:undefined},file,record,store,ws};
}

test('interrupted additions: exact path, explicit quarantine then separate resume; preserve bytes and budget',async t=>{
  const {ctx,file,record,ws,store}=await orphan(t);
  const snapshot=await inspect(ws,ws.baseline);
  const p=reconcile(record,{...resume,snapshot,process:'clear',changed:['probe.txt']});
  assert.equal(p.kind,'blocked');
  assert.match(p.reason,/probe\.txt/);
  let asked=0,continuations=0;
  const again:NonNullable<RunContext['resume']>={...resume,confirm:async proposal=>{
    assert.ok('proposed' in proposal);
    continuations++;
    assert.equal(proposal.proposed.attempt,2);
    assert.equal(proposal.proposed.phase,'implement');
    return false;
  },quarantine:async(paths:string[])=>{
    assert.deepEqual(paths,['probe.txt']);
    return ++asked===2;
  }};
  await drive({...ctx,resume:again},fresh());
  assert.equal(asked,1);
  assert.equal(continuations,0);
  assert.equal(await readFile(file,'utf8'),'private probe\r\n');
  await drive({...ctx,resume:again},fresh());
  assert.equal(continuations,1);
  assert.equal((await inspect(ws,ws.baseline)).tree,record.state.snapshot);
  const {readdir}=await import('node:fs/promises');
  const dir=(await readdir(store.dir)).find(x=>x.startsWith('quarantine-'))!;
  assert.equal(await readFile(join(store.dir,dir,'probe.txt'),'utf8'),'private probe\r\n');
  assert.equal(JSON.stringify(await store.read()),JSON.stringify(record));
});

test('quarantine refuses confirmation-time changes and staged files',async t=>{
  const {ctx,file,ws}=await orphan(t);
  let asked=0;
  const quarantine=async()=>{asked++;await writeFile(file,'changed');return true;};
  await assert.rejects(drive({...ctx,resume:{...resume,quarantine}},fresh()),/changed/i);
  assert.equal(await readFile(file,'utf8'),'changed');
  await git(ws.path,'add','probe.txt');
  await assert.rejects(drive({...ctx,resume:{...resume,quarantine}},fresh()),/probe\.txt/);
  assert.equal(asked,1);
});

test('explicit current file under prior broad scope can be verified after a reserved interruption only',async t=>{
  const {record,ws}=await orphan(t);
  const prior={...record.state.task!,id:'A',scope:['src']};
  const task={...prior,id:'B',scope:['src/new.ts'],dependsOn:['A']};
  const state={...record.state,task,plan:{...record.state.plan,tasks:[prior,task]},
    history:[{taskId:'A',commit:record.head,snapshot:record.state.snapshot}]};
  const saved={...record,state,touched:{A:['src/old.ts']}};
  const actual:Observed={...resume,process:'clear',newPathsOnly:true,changed:['src/new.ts'],
    snapshot:{...await inspect(ws,ws.baseline),paths:['src/new.ts']}};
  assert.partialDeepStrictEqual(reconcile(saved,actual),{kind:'inspect',proposed:{phase:'check',attempt:1,evidence:[]}});
  assert.equal(reconcile(saved,{...actual,newPathsOnly:false}).kind,'blocked');
  const explicit={...saved,state:{...state,plan:{...state.plan,tasks:[{...prior,scope:['src/new.ts']},task]}}};
  for(const bad of [explicit,{...saved,reservations:[]},{...saved,touched:{A:['src/new.ts']}},{...saved,intent:undefined}])
    assert.equal(reconcile(bad,actual).kind,'blocked');
});

test('adaptive scope: fresh checks and independent approval cover ordinary additional project files',async t=>{
  const {ctx,ws,store,state}=await setup(t,['B','C']);
  state.autonomy={stalls:0,fallback:false};
  const stages:string[]=[],prompts:string[]=[];
  ctx.command=async()=>{stages.push('check');return {state:'exited',code:0,signal:null};};
  ctx.agent=async({key,prompt})=>{
    stages.push(key.stage);
    if(key.stage==='implement'){
      await writeFile(join(ws.path,key.taskId+'.txt'),'implementation');
      if(key.taskId==='B') await writeFile(join(ws.path,'extra.test.ts'),'regression');
      return {key,decision:'done',evidence:[]};
    }
    if(key.stage==='review') prompts.push(prompt);
    return {key,decision:'approved'};
  };
  const final=await drive(ctx,fresh());
  assert.equal(final.phase,'complete');
  assert.deepEqual(stages,['implement','check','review','implement','check','review','check','final']);
  assert.match(prompts[0]!,/"additionalPaths":\["extra.test.ts"\]/);
  assert.match(prompts[0]!,/regression/);
  assert.doesNotMatch(prompts[1]!,/extra\.test/);
  assert.equal(await git(ws.path,'show','HEAD:extra.test.ts'),'regression');
  assert.deepEqual((await store.read())!.touched.B,['B.txt','extra.test.ts']);
  assert.deepEqual(final.plan.tasks[0]!.scope,['B.txt']);
});

test('adaptive reviewer can request cleanup; a changed tree needs new checks and approval',async t=>{
  const {ctx,ws,state}=await setup(t);
  state.autonomy={stalls:0,fallback:false};
  let checks=0,reviews=0,workers=0;
  ctx.command=async()=>{checks++;return {state:'exited',code:0,signal:null};};
  ctx.agent=async({key,prompt})=>{
    if(key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'task');
      if(++workers===1) await writeFile(join(ws.path,'probe.txt'),'temporary');
      else {
        assert.match(prompt,/remove scratch probe/);
        await (await import('node:fs/promises')).unlink(join(ws.path,'probe.txt'));
      }
      return {key,decision:'done',evidence:[]};
    }
    if(key.stage==='review' && ++reviews===1) return {key,decision:'changes_requested',feedback:['remove scratch probe']};
    return {key,decision:'approved'};
  };
  assert.equal((await drive(ctx,fresh())).phase,'complete');
  assert.deepEqual([workers,reviews,checks],[2,2,3]);
  assert.equal(await git(ws.path,'ls-tree','HEAD','probe.txt'),'');
});

test('adaptive recovery keeps ordinary interrupted additions instead of quarantining',async t=>{
  const {ctx,ws,store,record}=await orphan(t);
  record.state.autonomy={stalls:2,fallback:false};
  const lease=await store.claim();await store.save(lease,record);await store.release(lease);
  let reviews=0;
  const result=await drive({...ctx,resume:{...resume,quarantine:async()=>assert.fail('no quarantine')},
    command:async()=>({state:'exited',code:0,signal:null}),agent:async({key,prompt})=>{
      assert.notEqual(key.stage,'implement');
      if(key.stage==='review'){reviews++;assert.match(prompt,/probe\.txt/);}
      return {key,decision:'approved'};
    }},fresh());
  assert.equal(result.phase,'complete');
  assert.equal(reviews,1);
  assert.equal(await git(ws.path,'show','HEAD:probe.txt'),'private probe');
});

test('adaptive legacy scope stop: restore via verification, not a worker or automatic approval',async t=>{
  const {ctx,ws,store}=await setup(t);
  ctx.agent=async({key})=>{
    await writeFile(join(ws.path,'extra.txt'),'extra');
    return {key,decision:'done',evidence:[]};
  };
  assert.equal((await drive(ctx,fresh())).phase,'blocked');
  const old=(await store.read())!;
  old.state.autonomy={stalls:1,fallback:false};
  const lease=await store.claim();await store.save(lease,old);await store.release(lease);
  let proposal='';
  await drive({...ctx,start:undefined,resume:{...resume,confirm:async p=>{
    if('proposed' in p) proposal=p.proposed.phase;
    return false;
  }}},fresh());
  assert.equal(proposal,'check');
  assert.deepEqual(await store.read(),old);
});

test('adaptive scope: protected paths, binary, deletions and credential material never reach inferred scope',async t=>{
  const {state,ws}=await setup(t);
  const {assessScope}=await import('../src/scope.ts');
  const fs=await import('node:fs/promises');
  state.autonomy={stalls:0,fallback:false};
  await writeFile(join(ws.path,'passwords.json'),'{}');
  let decision=await assessScope(ws,state,await inspect(ws,ws.baseline,false));
  assert.deepEqual(decision.blocked,['passwords.json']);
  await fs.unlink(join(ws.path,'passwords.json'));
  await fs.unlink(join(ws.path,'base.txt'));
  await writeFile(join(ws.path,'data.txt'),Buffer.from([1,0,2]));
  await writeFile(join(ws.path,'sample.txt'),'-----BEGIN PRIVATE KEY-----');
  await writeFile(join(ws.path,'support.ts'),'export const ok=true');
  decision=await assessScope(ws,state,await inspect(ws,ws.baseline,false));
  assert.deepEqual(decision.blocked,['base.txt','data.txt','sample.txt']);
});

test('adaptive changes to existing project code solicit the configured architect before independent review',async t=>{
  const {ctx,state,ws}=await setup(t);
  state.autonomy={stalls:0,fallback:false};
  state.roles.architect=model;
  const calls:string[]=[];
  ctx.command=async()=>{calls.push('check');return {state:'exited',code:0,signal:null};};
  ctx.agent=async({key,prompt})=>{
    calls.push(key.stage);
    if(key.stage==='implement'){
      await writeFile(join(ws.path,'base.txt'),'supporting change');
      return {key,decision:'done',evidence:[]};
    }
    if(key.stage==='architect') return {key,decision:'guidance',message:'Check compatibility'};
    if(key.stage==='review') assert.match(prompt,/Check compatibility/);
    return {key,decision:'approved'};
  };
  assert.equal((await drive(ctx,fresh())).phase,'complete');
  assert.deepEqual(calls,['implement','check','architect','review','check','final']);
});

test('adaptive path inference cannot change the selected plan or verification script',async t=>{
  const {ctx,state,ws,store}=await setup(t);
  ctx.sourcePaths=['docs.md'];
  state.autonomy={stalls:0,fallback:false};
  ctx.checks.unit={executable:process.execPath,argv:['./verify.mjs']};
  ctx.agent=async({key})=>{
    await writeFile(join(ws.path,'docs.md'),'other requirements');
    await writeFile(join(ws.path,'verify.mjs'),'process.exit(0)');
    return {key,decision:'done',evidence:[]};
  };
  ctx.command=async()=>assert.fail('unapproved verification script');
  await drive(ctx,fresh());
  assert.deepEqual((await store.read())!.unapprovedPaths,['docs.md','verify.mjs']);
});

test('adaptive restrictions stop before running checks or sharing protected additions',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  state.autonomy={stalls:0,fallback:false};
  ctx.command=async()=>assert.fail('unsafe check');
  ctx.agent=async({key})=>{
    for(const name of ['.env','private.key','package.json']) await writeFile(join(ws.path,name),'do not send');
    return {key,decision:'done',evidence:[]};
  };
  assert.equal((await drive(ctx,fresh())).phase,'blocked');
  assert.deepEqual((await store.read())!.unapprovedPaths,['.env','package.json','private.key']);
});

test('adaptive missing decision retries only the same read-only stage once',async t=>{
  const {ctx,ws,state,store}=await setup(t);
  state.autonomy={stalls:0,fallback:false};
  const stages:string[]=[];
  ctx.command=async()=>({state:'exited',code:0,signal:null});
  ctx.agent=async({key})=>{
    stages.push(key.stage);
    if(key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'task');
      return {key,decision:'done',evidence:[]};
    }
    const {MissingDecision}=await import('../src/protocol.ts');
    throw new MissingDecision('Reviewer finished without a decision tool call.');
  };
  assert.equal((await drive(ctx,fresh())).phase,'blocked');
  assert.deepEqual(stages,['implement','review','review']);
  assert.equal((await store.read())!.reservations.length,3);
  assert.equal(await git(ws.path,'rev-parse','HEAD'),ws.baseline);
});

test('adaptive architecture advice is read-only and cannot replace independent approval',async t=>{
  const {ctx,ws,state}=await setup(t);
  state.autonomy={stalls:0,fallback:false};
  state.roles.architect={...model,id:'designer'};
  const stages:string[]=[];
  ctx.command=async()=>({state:'exited',code:0,signal:null});
  ctx.agent=async({key,model,prompt})=>{
    stages.push(key.stage);
    if(key.stage==='implement'){
      await writeFile(join(ws.path,'B.txt'),'task');
      return {key,decision:'done',evidence:[]};
    }
    if(key.stage==='architect'){
      assert.equal(model.id,'designer');
      assert.match(prompt,/choose interface/);
      return {key,decision:'guidance',message:'Keep the old API'};
    }
    if(stages.length===2) return {key,decision:'consult',message:'choose interface'};
    if(key.stage==='review') assert.match(prompt,/Keep the old API/);
    return {key,decision:'approved'};
  };
  assert.equal((await drive(ctx,fresh())).phase,'complete');
  assert.deepEqual(stages,['implement','review','architect','review','final']);
});

test('interruption after reservation preserves fallback limit; live orphan and stale source block', async t => {
  const { ws, state } = await setup(t);
  const record: RecordV1 = { version: 1, ws, phase: 'running', head: ws.baseline, touched: {},
    state: { ...state, roles: { ...state.roles, fallbackEnabled: true, fallback: model }, attempt: 4 },
    reservations: ['demo:1'], intent: { id: 'demo:1', kind: 'implement', head: ws.baseline, tree: state.snapshot } };
  const actual: Observed = { ...resume, process: 'clear', snapshot: await inspect(ws, ws.baseline) };
  assert.equal(reconcile(record, actual).kind, 'blocked');
  assert.equal(reconcile(record, { ...actual, process: 'alive' }).kind, 'blocked');
  assert.equal(reconcile(record, { ...actual, sourceFingerprint: 'changed' }).kind, 'reprepare');
  assert.equal(reconcile({ ...record, recovered: true }, actual).kind, 'blocked');
});

test('crash after durable reservation but before PID registration never relaunches blindly', async t => {
  const { ctx, store } = await setup(t);
  const save = store.save;
  store.save = async (lease, record) => {
    await save(lease, record);
    if (record.intent?.kind === 'implement') throw Error('simulated reservation crash');
  };
  await assert.rejects(drive(ctx, fresh()), /reservation crash/);
  store.save = save;
  await assert.rejects(drive({ ...ctx, start: undefined, resume }, fresh()), /ownership/i);
  assert.deepEqual((await store.read())?.reservations, ['demo:1']);
});

test('unknown process cleanup remains blocked even when its direct child has disappeared', async t => {
  const { ctx, store } = await setup(t);
  await drive({ ...ctx, agent: async () => { throw Error('recovery-required'); } }, fresh());
  assert.equal((await store.read())?.phase, 'interrupted');
  await assert.rejects(drive({ ...ctx, start: undefined, resume }, fresh()), /cleanup/i);
  assert.deepEqual((await store.read())?.reservations, ['demo:1']);
});

test('pause during a check persists child identity, does not schedule review and requires confirmation', async t => {
  const { ctx, store } = await setup(t);
  const stop = new AbortController();
  let childSeen = false;
  const save = store.save;
  store.save = async (lease, record) => {
    await save(lease, record);
    if (record.intent?.kind === 'check' && record.child) { childSeen = true; stop.abort(); }
  };
  ctx.checks.unit = { executable: process.execPath, argv: ['-e','setTimeout(()=>{},15000)'] };
  await drive(ctx, stop.signal);
  assert.equal(childSeen, true);
  const paused = (await store.read())!;
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.state.phase, 'check');
  assert.equal(paused.reservations.length, 1);
  await drive({ ...ctx, start: undefined, resume: { ...resume, confirm: async () => false } }, fresh());
  assert.deepEqual(await store.read(), paused);
});

for (const after of [false,true]) test(`crash ${after ? 'after' : 'before'} checkpoint commit resumes exactly once`, async t => {
  const { ctx, store, ws } = await setup(t);
  const save = store.save;
  store.save = async (lease, record) => {
    if (after && record.state.history.length) throw Error('simulated crash');
    await save(lease, record);
    if (!after && record.intent?.kind === 'checkpoint') throw Error('simulated crash');
  };
  await assert.rejects(drive(ctx, fresh()), /simulated crash/);
  store.save = save;
  const interrupted = (await store.read())!;
  assert.equal(interrupted.intent?.kind, 'checkpoint');
  assert.equal(await git(ws.path, 'rev-list','--count',`${ws.baseline}..HEAD`), after ? '1' : '0');
  const final = await drive({ ...ctx, start: undefined, resume }, fresh());
  assert.equal(final.phase, 'complete');
  assert.equal(await git(ws.path, 'rev-list','--count',`${ws.baseline}..HEAD`), '1');
  assert.equal(final.history[0]?.commit, await git(ws.path,'rev-parse','HEAD'));
  assert.deepEqual((await store.read())?.touched.B, ['B.txt']);
});

test('impact follows shared paths, recorded paths and transitive dependencies, not siblings', async t => {
  const { state } = await setup(t);
  const task = state.plan.tasks[0]!;
  const plan = { ...state.plan, tasks: [
    { ...task, id: 'A', scope: ['src/a.ts','shared'] },
    { ...task, id: 'B', dependsOn: ['A'] },
    { ...task, id: 'C', scope: ['src/c.ts','shared/'] },
    { ...task, id: 'D', scope: ['src/d.ts'], dependsOn: ['B'] },
  ] };
  assert.deepEqual(affected(plan,['src/a.ts']), ['A','B','D']);
  assert.deepEqual(affected(plan,['shared/lib.ts']), ['A','B','C','D']);
  assert.deepEqual(affected(plan,['generated.ts'], { A: ['generated.ts'] }), ['A','B','D']);
  assert.equal(affected(plan,['shared-other.txt']), 'unknown');
  assert.equal(affected(plan,['src/a.ts','unknown.cfg']), 'unknown');
});

test('manual edit invalidates current approval; confirm fresh checks and review, never overwrite', async t => {
  const { ctx, store, ws } = await setup(t);
  const stop = new AbortController();
  const save = store.save;
  store.save = async (lease, record) => {
    await save(lease, record);
    if (record.phase === 'ready' && record.state.phase === 'checkpoint') stop.abort();
  };
  const approved = await drive(ctx, stop.signal);
  assert.equal(approved.phase,'checkpoint');
  const file = join(ws.path,'B.txt');
  await writeFile(file,'manual change');
  const before = (await store.read())!;
  const resuming = { ...ctx, start: undefined, resume };
  await drive({ ...resuming, resume: { ...resume, confirm: async proposal => {
    assert.partialDeepStrictEqual(proposal, { kind:'inspect', affected:['B'], changed:['B.txt'],
      invalidated:['checks','review'], proposed: { phase:'check', attempt:1, evidence:[] } });
    return false;
  } } }, fresh());
  assert.deepEqual(await store.read(), before);
  const final = await drive(resuming, fresh());
  assert.equal(final.phase, 'complete');
  assert.equal(await readFile(file,'utf8'), 'manual change');
  assert.equal((await store.read())!.reservations.length, 4); // worker, review, new review, final
});

test('edits to earlier tasks block for reconciliation without invalidating historical commits', async t => {
  const { state, ws, store, ctx } = await setup(t,['A','B']);
  await assert.rejects(drive({ ...ctx, start: undefined, resume }, fresh()), /no checkpoint/i);
  assert.equal(await store.read(), null);
  const [a,b] = state.plan.tasks;
  const prior: RecordV1 = { version:1, ws, head: ws.baseline, phase:'paused', touched:{ A:['A.txt'] }, reservations:[],
    state:{ ...state, task:b!, history:[{ taskId:a!.id, commit:ws.baseline, snapshot:state.snapshot }] } };
  await writeFile(join(ws.path,'A.txt'),'changed');
  const snapshot = await inspect(ws,ws.baseline);
  const actual = { ...resume, snapshot, process:'clear' as const };
  assert.partialDeepStrictEqual(reconcile(prior,actual), { kind:'blocked', affected:['A'] });
  assert.partialDeepStrictEqual(reconcile(prior,{ ...actual, changed:['outside.txt'] }), { kind:'blocked', affected:'unknown' });
  assert.equal(prior.state.history[0]?.commit, ws.baseline);
  assert.equal(await readFile(join(ws.path,'A.txt'),'utf8'), 'changed');
});
