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
  assert.equal(JSON.stringify(saved).includes('PRIVATE_CHECK_OUTPUT'), false);
  assert.equal(await git(ws.root, 'rev-parse','HEAD'), ws.baseline);
  await assert.rejects(drive(ctx, fresh()), /existing/i);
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
  }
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
