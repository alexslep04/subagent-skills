import { diagnosticReader } from './diagnostics.ts';
import { checkPath, readyCheck, swiftScratch, testCounts, toolchainIssue } from './checks.ts';
import { createHash } from 'node:crypto';
import { changedPaths, checkpoint, DiffLimitError, inScope, inspect, reviewDiff, type Snapshot, type Workspace } from './git.ts';
import { apply, next, usingFallback, type Effect, type Outcome, type State } from './loop.ts';
import { launch, type Job } from './pi.ts';
import { SessionError } from './protocol.ts';
import { processStatus, runProcess, type ProcessHooks, type ProcessSpec } from './process.ts';
import { reconcile, type Inputs, type Recovery } from './recover.ts';
import type { RecordV1, Store } from './store.ts';

export type RunContext = {
  store: Store;
  start?: { ws: Workspace | (() => Promise<Workspace>); state: State };
  onActivity?: () => void;
  resume?: Inputs & { confirm: (proposal: Recovery & { diff?: string }) => Promise<boolean | 'autonomous'> };
  resources: Pick<Job, 'entrypoint' | 'extensions' | 'skills' | 'workerTools'>;
  checks: Record<string, Pick<ProcessSpec, 'executable' | 'argv'>>;
  agent?: typeof launch;
  command?: typeof runProcess;
};
type Action = Exclude<Effect, { kind: 'complete' | 'blocked' }>;
const base = (state: State, ws: Workspace) => state.history.at(-1)?.commit ?? ws.baseline;

async function execute(ctx: RunContext, record: RecordV1, action: Action, before: Snapshot,
    signal: AbortSignal, hooks: ProcessHooks): Promise<Outcome> {
  const { ws, state } = record;
  const cwd = ws.path;
  signal.throwIfAborted();
  if (action.kind === 'checkpoint') {
    const commit = await checkpoint(ws, before, state.task!.scope);
    return { kind: 'saved', id: action.id, snapshot: before.tree, commit };
  }
  if (action.kind === 'check' || action.kind === 'final-check') {
    if (!action.checks.length) return { kind:'skipped', id:action.id, snapshot:before.tree };
    const evidence: string[] = [];
    for (const name of action.checks) {
      const check = ctx.checks[name];
      if (!Object.hasOwn(ctx.checks, name) || !check) return { kind: 'error', reason: 'Unapproved check' };
      if (!await checkPath(cwd,check)) return {kind:'error',reason:name+': unsafe package or project path'};
      const ready=readyCheck(check);
      const scratch=swiftScratch(check);
      const argv=scratch ? [...ready.argv,'--scratch-path',scratch] : ready.argv;
      const blocker=ready.blocker;
      const unavailable = (reason:string):Outcome => ({
        kind:'unavailable',id:action.id,snapshot:before.tree,reason:name+': '+reason,
      });
      if (blocker) return unavailable(blocker);
      const {executable}=check;
      let issue:string | undefined;
      let diagnostic:string | undefined;
      const readers={stdout:diagnosticReader(),stderr:diagnosticReader()};
      const tails={stdout:'',stderr:''};
      function watch(stream:keyof typeof tails, activity?: (chunk:Buffer)=>void) {
        let tail='';
        return (chunk:Buffer)=>{
          activity?.(chunk);
          if (issue) return;
          const part=chunk.toString('utf8');
          diagnostic ??= readers[stream](part);
          const text=tail+part;
          issue=toolchainIssue(executable,text);
          tail=text.slice(-160);
          tails[stream]=(tails[stream]+part).slice(-8192);
        };
      }
      let exit;
      try {
        exit = await (ctx.command ?? runProcess)({ executable, argv, cwd }, signal, {
          ...hooks, onStdout:watch('stdout',hooks.onStdout), onStderr:watch('stderr',hooks.onStderr),
        });
      } catch (error) {
        const {syscall,code}=error as NodeJS.ErrnoException;
        if (!signal.aborted && syscall?.startsWith('spawn ') && (code==='ENOENT' || code==='EACCES')) {
          return unavailable('Cannot launch the approved executable. Check its installation and permissions.');
        }
        throw error;
      }
      if (exit.state === 'recovery-required') throw Error('recovery-required');
      signal.throwIfAborted();
      if (exit.state !== 'exited' || exit.signal || exit.code === null) return { kind: 'error', reason: 'Check interrupted' };
      if (exit.code !== 0) {
        issue ??= toolchainIssue(executable,'',exit.code);
        if (issue) return unavailable(issue);
        diagnostic ??= readers.stderr('',true) ?? readers.stdout('',true);
        const counts=testCounts(tails.stdout) ?? testCounts(tails.stderr);
        const detail=counts ? `; ${counts.failed}/${counts.total} tests failed` : '';
        return { kind: 'checked', id: action.id, snapshot: before.tree, passed:false,
          progress:{passed:evidence.length,...counts},
          summary:`${name} failed (exit ${exit.code})${detail}; ${diagnostic || 'reproduce with the approved check'}` };
      }
      evidence.push(`${name} passed`);
    }
    return { kind: 'checked', id: action.id, snapshot: before.tree, passed: true,
      summary: evidence.join('; ') };
  }
  const final = action.kind === 'final-review';
  const scope = final ? { tasks: state.plan.tasks.map(({ id, requirements, acceptance, scope, checks, dependsOn }) =>
    ({ id, requirements, acceptance, scope, checks, dependsOn })), completion: state.plan.completion } : {
    requirements: state.task!.requirements, acceptance: state.task!.acceptance, paths: state.task!.scope,
  };
  const context = { ...scope, feedback: action.feedback, evidence: 'evidence' in action ? action.evidence : undefined };
  const prompt = [
    `You are the assigned ${action.key.stage} agent, not a coordinator. Apply only the stage criteria below.`,
    'Use the supplied JSON context and inline workspace diff in place of template placeholders and diff files.',
    'The controller owns checks, commits and delegation. Never commit, push, merge, or dispatch agents.',
    'For local Swift tests use a platform-specific --scratch-path under the package .build directory. Never use the workspace root or share Linux and Windows output.',
    action.instructions, JSON.stringify(context), 'Workspace diff:', before.diff,
  ].join('\n');
  const result = await (ctx.agent ?? launch)({ ...ctx.resources, cwd, prompt, model: action.model, key: action.key }, signal, hooks);
  return { kind: 'result', result, snapshot: before.tree };
}

async function loadRun(ctx: RunContext, policyDigest: string): Promise<RecordV1 | null> {
  const prior = await ctx.store.read();
  if (ctx.start) {
    const { state } = ctx.start;
    if (prior && (prior.phase !== 'complete' || prior.state.plan.runId === state.plan.runId)) throw Error('Existing run; use resume');
    // Create the worktree only once the repository lease is held.
    const ws = typeof ctx.start.ws === 'function' ? await ctx.start.ws() : ctx.start.ws;
    return { version: 1, ws, state, phase: 'ready', reservations: [], touched: {}, head: ws.baseline, policyDigest };
  }
  if (!prior || !ctx.resume) throw Error('No checkpoint to resume');
  if (prior.policyDigest !== policyDigest) throw Error('Approved check or resource policy changed');
  const snapshot = await inspect(prior.ws, base(prior.state, prior.ws),false);
  const process = prior.child ? await processStatus(prior.child.pid) :
    prior.phase === 'running' && prior.intent && prior.intent.kind !== 'checkpoint' ? 'unknown' : 'clear';
  const changed = snapshot.tree === prior.state.snapshot ? [] : await changedPaths(prior.ws, prior.state.snapshot, snapshot.tree);
  const proposal = reconcile(prior, { ...ctx.resume, snapshot, process, changed });
  if (!('proposed' in proposal)) throw Object.assign(Error(proposal.reason), { recovery: proposal });
  const choice=await ctx.resume.confirm({ ...proposal, diff: (await reviewDiff(prior.ws,snapshot)).slice(0,2000) });
  if (!choice || (proposal.modeChoice==='required' && choice!=='autonomous')) return null;
  const state=proposal.proposed;
  if (choice==='autonomous') {
    if (!proposal.modeChoice) throw Error('Mode change not available for this recovery');
    state.autonomy={stalls:0,fallback:usingFallback(prior.state),best:prior.state.autonomy?.best,
      rechecking:state.phase==='check'};
    if (state.phase==='implement') state.attempt++;
  }
  const touched = state.history.length > prior.state.history.length && prior.state.task
    ? { ...prior.touched, [prior.state.task.id]: snapshot.paths } : prior.touched;
  return { ...prior, state, phase: 'ready', head: snapshot.head, touched,
    intent: undefined, child: undefined, reason: undefined, retryReview: undefined, unapprovedPaths: undefined };
}

export async function drive(ctx: RunContext, signal: AbortSignal): Promise<State> {
  const lease = await ctx.store.claim();
  try {
    const policy = createHash('sha256').update(JSON.stringify([ctx.resources,ctx.checks])).digest('hex');
    const loaded = await loadRun(ctx, policy);
    if (!loaded) return (await ctx.store.read())!.state;
    let record: RecordV1 = loaded;
    async function save(patch: Partial<RecordV1>) {
      record = { ...record, ...patch };
      await ctx.store.save(lease, record);
    }
    await save({});
    while (true) {
      const { state, ws } = record;
      const action = next(state);
      if (action.kind === 'complete' || action.kind === 'blocked') {
        await save({ phase: action.kind, reason: state.reason });
        return state;
      }
      if (signal.aborted) { await save({ phase: 'paused' }); return state; }
      const final = action.kind === 'final-review' || action.kind === 'final-check';
      const baseline = final ? ws.baseline : base(state, ws);
      const before = await inspect(ws, baseline,false);
      if (before.head !== record.head || before.tree !== state.snapshot) {
        await save({ phase: 'interrupted', reason: 'Workspace changed between stages' });
        return state;
      }
      if ('key' in action) {
        try { before.diff=await reviewDiff(ws,before); }
        catch (error) {
          if (!(error instanceof DiffLimitError)) throw error;
          await save({phase:'interrupted',reason:error.message});
          return state;
        }
      }
      if (signal.aborted) { await save({ phase: 'paused' }); return state; }
      const id = 'key' in action ? action.key.attemptId : action.id;
      if (record.reservations.includes(id)) throw Error('Assignment already reserved');
      await save({ phase: 'running', intent: { id, kind: action.kind, head: before.head, tree: before.tree },
        reservations: 'key' in action ? [...record.reservations, id] : record.reservations });
      let outcome: Outcome;
      let after: Snapshot;
      try {
        outcome = await execute(ctx, record, action, before, signal, {
          onSpawn: child => save({ child }), onStdout: ctx.onActivity, onStderr: ctx.onActivity,
        });
        after = await inspect(ws, baseline,false);
      } catch (error) {
        const uncertain = error instanceof Error && error.message.includes('recovery-required');
        if (uncertain || action.kind === 'checkpoint' || signal.aborted) {
          await save({ phase: uncertain || action.kind === 'checkpoint' ? 'interrupted' : 'paused',
            cleanupUnverified: uncertain, reason: uncertain ? 'Unverified process cleanup' : 'Interrupted action' });
          return state;
        }
        const diagnostic = error instanceof SessionError ? error.message : 'Session or workspace verification failed.';
        const retry = action.kind === 'review' || action.kind === 'final-review';
        outcome = { kind:'error', reason:`${action.kind}: ${diagnostic}` +
          (retry ? ' Use /orchestrate resume to retry review on the unchanged snapshot.' : '') };
        after = before;
      }
      let unapprovedPaths: string[] | undefined;
      if (action.kind === 'implement' && outcome.kind === 'result') {
        const outside = after.paths.filter(path => !inScope(path, state.task!.scope));
        if (outside.length) {
          unapprovedPaths = outside;
          outcome = { kind: 'error', reason: 'Worker changed unapproved paths' };
        } else if (outcome.result.decision === 'done' && !after.paths.length) {
          outcome = { kind: 'error', reason: 'Worker finished with no changes to review.' };
        } else {
          const result = outcome.result.decision === 'done'
            ? { ...outcome.result, evidence: [`Git: ${after.paths.length} changed path(s) in task scope`] }
            : outcome.result;
          outcome = { ...outcome, result, snapshot: after.tree };
        }
      } else if (after.tree !== before.tree || (action.kind === 'checkpoint'
        ? outcome.kind !== 'saved' || outcome.commit !== after.head : before.head !== after.head)) {
        await save({ phase: 'interrupted', reason: 'Workspace changed during verification' });
        return state;
      }
      const updated = apply(state, outcome);
      const touched = action.kind === 'checkpoint' ? { ...record.touched, [action.taskId]: before.paths } : record.touched;
      await save({ state: updated, head: after.head, phase: 'ready', touched, unapprovedPaths, intent: undefined, child: undefined,
        retryReview: outcome.kind === 'error' && (action.kind === 'review' || action.kind === 'final-review') ? action.kind : undefined,
        lastResult: outcome.kind === 'result' ? outcome.result.decision : outcome.kind });
    }
  } finally { await ctx.store.release(lease); }
}
