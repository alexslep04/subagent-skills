import { createHash, randomUUID } from 'node:crypto';
import { resolvePlanContext } from '../src/plan-context.ts';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { getAgentDir, getPackageDir, type ExtensionAPI, type ExtensionCommandContext as Context } from '@earendil-works/pi-coding-agent';
import { discoverChecks, prepareCheck, swiftScratch } from '../src/checks.ts';
import { git, openWorkspace, startingPoint } from '../src/git.ts';
import { configure, file, infer, methodologies, models, settings, settingsSummary } from '../src/host.ts';
import { initial, type State } from '../src/loop.ts';
import { prepare, type Approval } from '../src/prepare.ts';
import { ensureGit, requireReady } from '../src/readiness.ts';
import { resetOptions, resetRun } from '../src/reset.ts';
import {adaptiveNotice} from '../src/scope.ts';
import { drive, type RunContext } from '../src/run.ts';
import { openStore, type Store } from '../src/store.ts';
import { clean, deferredSummary, label, liveStatus, render, resumeImpact, resumeSummary, status, validationSummary, type SafeEvent } from '../src/view.ts';

const actions = ['setup','validate','start','status','pause','resume','reset'];
const widget = 'subagent-skills';
const pauseMessage = 'Run /orchestrate pause before changing the workspace.';
type Saved = Approval & { path: string; inferred?: RunContext['checks'] };
type Options = { data: string; agent?: RunContext['agent'] };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

async function chooseFile(ctx: Context, explicit: string, previous?: string) {
  if (explicit) return resolve(ctx.cwd, explicit);
  const paths = new Set(previous ? [previous] : []);
  for (const dir of ['docs/superpowers/plans','docs/plans','plans','.']) {
    const files = await readdir(join(ctx.cwd,dir), { withFileTypes:true }).catch(() => []);
    for (const item of files) if (item.isFile() && /\.(md|json)$/i.test(item.name) && (dir !== '.' || /plan/i.test(item.name))) {
      paths.add(join(ctx.cwd, dir, item.name));
    }
  }
  const other = 'Enter a path…';
  const choice = paths.size ? await ctx.ui.select('Approved plan', [...paths, other]) : other;
  const path = choice === other ? await ctx.ui.input('Approved Markdown or JSON plan path') : choice;
  if (!path) throw Error('Plan selection cancelled');
  return resolve(ctx.cwd,path);
}

async function execution(ctx: Context, options: Options, store: Store, action: string, arg: string, signal: AbortSignal) {
  const prior = await store.read();
  if (action !== 'resume' && prior && prior.phase !== 'complete') throw Error('Unfinished run; use /orchestrate resume');
  const config = await settings(ctx, options.data, store.dir);
  const saved = file<Saved>(join(store.dir,'approval.json'));
  const cached = await saved.read();
  const resources: RunContext['resources'] = { entrypoint: join(getPackageDir(),'dist','cli.js'),
    extensions: [], skills: [], workerTools: ['read','grep','find','ls','edit','write','bash'] };
  const run: RunContext = { resources, agent: options.agent, checks: config.checks, store };
  const methods = await methodologies(ctx);
  const ui = ctx.ui;
  const root = (await git(ctx.cwd,['rev-parse','--show-toplevel'])).trimEnd();
  const fingerprint = async (file:string) => sha((await resolvePlanContext(root,file)).source);
  if (action === 'resume') {
    if (!prior || !cached || cached.plan.runId !== prior.state.plan.runId) throw Error('No matching run checkpoint to resume');
    if (JSON.stringify(config.roles) !== JSON.stringify(prior.state.roles)) throw Error('Model assignments changed; restore the approved roles');
    for (const [id,check] of Object.entries(cached.inferred ?? {})) {
      if (!Object.hasOwn(config.checks,id)) config.checks[id] = check;
    }
    const plan = prior.state.plan;
    const method = methods.find(m => m.name === plan.methodology);
    if (!method && plan.methodology !== 'plan-only') throw Error('Selected methodology unavailable');
    const instructions = method ? [method.implement,method.review,method.reReview,method.finalReview]
      .flatMap(t => t ? [{ path:t.path, fingerprint:sha(t.content) }] : []) : [];
    const context=await resolvePlanContext(root,cached.path);
    run.sourcePaths=context.sourcePaths;
    run.resume = { sourceFingerprint:sha(context.source), instructions,
      quarantine: async paths => {
        if (!await ui.confirm('Quarantine unexpected files?',[
          'Move only these untracked additions into private recovery storage outside the workspace:',
          ...paths.map(clean),
          'The saved snapshot must be restored exactly. Nothing is deleted. Execution requires a separate confirmation.',
        ].join('\n'),{signal}) || signal.aborted) return false;
        if (await fingerprint(cached.path)!==plan.sourceFingerprint) throw Error('Plan changed during recovery');
        return true;
      },
      quarantined: dir=>ui.notify('Files preserved at '+clean(dir)+'. No assignment has started.'),
      reviewers: models(ctx).catalog.map(({provider,id,thinking})=>({provider,id,thinking})),
      confirm: async proposal => {
        if (!('proposed' in proposal)) return false;
        const scratch=Object.values(config.checks).map(check=>swiftScratch(check)).filter(Boolean);
        const summary = resumeSummary(prior,proposal)+(prior.state.autonomy?'\n'+adaptiveNotice:'')+(scratch.length?'\nSwift scratch: '+scratch.join(', '):'');
        const selection = proposal.evidenceOnly ? 'Refresh named evidence and review' : proposal.reviewStop ? 'Retry independent review' :
          proposal.workerHandoff || proposal.modeChoice ? 'Retry verification only' : 'Resume';
        const alternate='Choose another reviewer';
        const autonomous = 'Continue in autonomous mode';
        const options = proposal.modeChoice==='required' ? [] : [selection];
        if (proposal.modeChoice) options.push(autonomous);
        if (proposal.alternates?.length) options.push(alternate);
        options.push('View details','Cancel');
        while (!signal.aborted) {
          const choice = await ui.select(summary,options,{signal});
          if (choice !== 'View details') {
            if (!choice || !options.includes(choice) || choice==='Cancel' || signal.aborted) return false;
            let reviewer;
            if (choice===alternate) {
              const candidates=proposal.alternates!;
              const labels=candidates.map((model,index)=>`${index+1}. ${label(model)}`);
              const pick=await ui.select('Select a reviewer for this session only',[...labels,'Cancel'],{signal});
              reviewer=candidates[labels.indexOf(pick ?? '')];
              if (!reviewer || signal.aborted) return false;
            }
            if (proposal.reviewStop) {
              const target=reviewer ?? prior.state.roles.reviewer;
              if (!await ui.confirm('Retry independent review?',[
                'Proceed only after inspecting the blocker and resolving any access, safety or approval concerns.',
                'Share the task context, evidence and workspace diff with '+label(target)+' for one read-only review session.',
                'The reviewer can inspect workspace files. Project roles will not change. This does not approve the work.',
              ].join('\n'),{signal})) return false;
            }
            if (proposal.workerHandoff && !await ui.confirm('Is the worker blocker resolved?',[
              'Confirm only after inspecting the workspace and resolving any safety or approval concerns.',
              'Run approved checks on unchanged work. Failure stops without a worker retry.',
              'Success resumes normal execution with independent review.',
            ].join('\n'),{signal})) return false;
            if (choice===autonomous && !await ui.confirm('Enable autonomous mode for this run?', [
              'Allow further implementation and review while checks improve. This may increase model costs.',
              'After 3 stalled attempts, use an approved fallback if still available, otherwise stop.',
              adaptiveNotice,
              'Checks and independent review remain mandatory. Project defaults will not change.',
            ].join('\n'),{signal})) return false;
            if (signal.aborted) return false;
            if (await fingerprint(cached.path) !== plan.sourceFingerprint) throw Error('Plan changed during resume');
            return reviewer ? {reviewer} : choice===autonomous ? 'autonomous' : true;
          }
          const details = [status(prior,true),proposal.reason,...resumeImpact(proposal),
            settingsSummary({...config,executionMode:prior.state.autonomy?'autonomous':'bounded'})];
          if (proposal.diff) details.push('Diff preview (up to 2,000 characters):',...proposal.diff.split('\n').map(clean));
          if (await ui.select(details.join('\n'),['Back','Cancel'],{signal}) !== 'Back') return false;
        }
        return false;
      } };
    return run;
  }
  const path = await chooseFile(ctx, arg, cached?.path);
  await requireReady(ctx.cwd,path);
  const {source,rootSource,implementations,inventory,sourcePaths} = await resolvePlanContext(root,path);
  run.sourcePaths=sourcePaths;
  const { head, tree } = await startingPoint(ctx.cwd);
  const configured = config.checks;
  config.checks = run.checks = await discoverChecks(root,rootSource,configured,implementations);
  const inferred = Object.fromEntries(Object.entries(config.checks).filter(([id])=>!Object.hasOwn(configured,id)));
  const reuse = cached?.path === path && cached.plan.runId !== prior?.state.plan.runId ? cached : undefined;
  const plan = await prepare({ source, rootSource, format: /\.json$/i.test(path) ? 'structured' : 'markdown',
    runId: reuse?.plan.runId ?? randomUUID(), baseline: tree, cached: reuse,
    settings: config, resources: methods, active: models(ctx).active,
    choose: async ({ suggested, available }) => (await ui.select('Confirm methodology',
      [suggested,...available.filter(m => m !== suggested)], { signal })) ?? null,
    translations: file(join(store.dir,'translation.json')),
    consent: (model,method) => ui.confirm('Prepare execution?', [`Send ${clean(path)} and available check IDs to ${label(model)}? Method: ${method}`,...inventory.map(clean)].join('\n'), { signal }),
    translate: async (model,prompt) => {
      const started = Date.now();
      const show = () => ui.setWidget(widget,[`Translating plan · ${label(model)} · ${Math.floor((Date.now()-started)/1000)}s`]);
      show();
      const timer = setInterval(show,1000);
      try { return await infer(ctx,model,prompt,signal,'plan'); }
      finally { clearInterval(timer); ui.setWidget(widget,undefined); }
    },
    approve: async candidate => {
      if (action === 'validate') {
        const choice = await ui.select(validationSummary(candidate,path,rootSource,config),
          ['Approve plan','View full details','Cancel'], { signal });
        if (choice !== 'View full details') return choice === 'Approve plan';
      }
      return ui.confirm('Approve task mapping?', [
        `Source: ${path} · ${candidate.methodology}`, ...candidate.instructions.map(i => i.path),
        ...candidate.tasks.map(t => `${t.id} ← ${t.dependsOn.join(', ') || 'ready'}: ${t.requirements}\n  ${t.scope.join(', ')} · ${t.acceptance.join('; ')} · checks: ${t.checks.join(', ')}`),
        `Completion: ${candidate.completion.join('; ')} · checks: ${candidate.finalChecks.join(', ')} · branch review: ${candidate.finalReview ? 'yes' : 'no'}`,
        ...deferredSummary(candidate), settingsSummary(config),
      ].map(clean).join('\n'), { signal });
    },
    save: async approval => {
      const lease = await store.claim();
      try {
        const current = await store.read();
        if (current && current.phase !== 'complete') throw Error('Another execution started');
        if (await fingerprint(path) !== approval.plan.sourceFingerprint) throw Error('Plan changed during approval; validate again');
        await saved.save({ ...approval, path, inferred });
      } finally { await store.release(lease); }
    },
  });
  const required = new Set([...plan.tasks.flatMap(task=>task.checks), ...plan.finalChecks]);
  const blockers: string[] = [];
  for (const id of required) {
    const {blocker} = await prepareCheck(config.checks[id]!);
    if (blocker) blockers.push(id+': '+blocker);
  }
  const warning = blockers.length ? '\nExecution blocked:\n'+blockers.join('\n') : '';
  if (action === 'validate') {
    ui.notify(`Validated ${plan.tasks.length} tasks · ${plan.methodology}. No work started.${warning}`,warning ? 'warning' : 'info');
    return;
  }
  if (warning) throw Error(warning.trim());
  const branch = `orchestrate/${plan.runId}`;
  if (!await ui.confirm('Start development?', [
    `${path} · ${plan.methodology} · ${plan.tasks.length} tasks`, `New branch: ${branch} at ${head}`,
    ...deferredSummary(plan),
    `Scope: ${plan.tasks.flatMap(t => t.scope).join(', ')}`, settingsSummary(config),
    `Stage instructions: ${plan.instructions.map(i => i.path).join(', ') || 'approved plan and built-in defaults'}. No automatic context files.`,
    `Worker tools: ${resources.workerTools.join(', ')}. Reviewer: read, grep, find, ls.`,
    'Checks and worker shell have your OS permissions. A linked worktree is not a sandbox.',
  ].join('\n'), { signal })) return;
  run.start = { state: initial(plan,config.roles,config.executionMode), ws: async () => {
    signal.throwIfAborted();
    const approved = await saved.read();
    if (approved?.path !== path || JSON.stringify(approved.plan) !== JSON.stringify(plan) ||
        await fingerprint(path) !== plan.sourceFingerprint) {
      throw Error('Approval or plan changed; validate again');
    }
    return openWorkspace(ctx.cwd,plan.runId,head,path);
  } };
  return run;
}

function monitor(ctx: Context, run: RunContext, signal: AbortSignal) {
  const store = run.store;
  let last = Date.now();
  let state: State | undefined;
  let events: SafeEvent[] = [];
  const activity = () => { last = Date.now(); };
  function show(event: SafeEvent) {
    if (!state) return;
    if (events.at(-1) !== event) events = [...events.slice(-2), event];
    ctx.ui.setWidget(widget, render(state, events));
  }
  const timer = setInterval(() => {
    if (Date.now() - last >= 60_000) show('awaiting activity');
  }, 10_000);
  timer.unref();
  const observed: Store = { ...store, async save(lease, record) {
    await store.save(lease, record);
    state = record.state;
    activity();
    show(signal.aborted ? 'pausing' : record.child ? 'child started' : state.phase);
  } };
  return drive({ ...run, store: observed, onActivity: activity }, signal)
    .then(async () => ctx.ui.notify(run.resume && !state ? 'Resume cancelled. No work started.' : status(await store.read())))
    .finally(() => { clearInterval(timer); ctx.ui.setWidget(widget,undefined); });
}

function message(error: unknown) {
  if (!(error instanceof Error) || 'cmd' in error) return 'Operation failed. Inspect Git state and permissions.';
  if (error.name === 'AbortError') return 'Cancelled';
  return clean(error.message).slice(0,400);
}
export function register(pi: ExtensionAPI, options: Options) {
  let active: { controller: AbortController; finished: Promise<void> } | undefined;
  let pending: AbortController | undefined;
  async function stop() {
    pending?.abort();
    active?.controller.abort();
    await active?.finished;
  }
  pi.on('session_shutdown', stop);
  pi.on('session_start', async (_,ctx) => {
    if (!ctx.hasUI) return;
    try {
      const record = await (await openStore(options.data,ctx.cwd)).read();
      if (record && record.phase !== 'complete') ctx.ui.notify('Unfinished run. Inspect /orchestrate status before /orchestrate resume.');
    } catch { /* Non-repository sessions remain usable. Commands report errors explicitly. */ }
  });
  pi.on('input', (_,ctx) => {
    if (active) { ctx.ui.notify(pauseMessage,'warning'); return { action:'handled' }; }
  });
  pi.on('user_bash', () => {
    if (active) return { result: { output: pauseMessage, exitCode:1, cancelled:true, truncated:false } };
  });
  pi.on('tool_call', () => { if (active) return { block:true, reason:pauseMessage, terminate:true }; });
  pi.registerCommand('orchestrate', {
    description: 'Configure and run an approved development plan',
    getArgumentCompletions: prefix => actions.filter(a => a.startsWith(prefix)).map(value => ({ value, label:value })),
    async handler(args,ctx) {
      if (!ctx.hasUI) throw Error('Orchestration requires interactive Pi or RPC');
      const action = args.trim().split(/\s+/,1)[0] ?? '';
      const arg = args.trim().slice(action.length).trim();
      if (!actions.includes(action)) return ctx.ui.notify(`/orchestrate ${actions.join(' | ')}`);
      if (action === 'pause') {
        if (!active) return ctx.ui.notify('No execution owned by this session.');
        await stop(); return;
      }
      const controller = new AbortController();
      try {
        if (action === 'status') return ctx.ui.notify(await liveStatus(await openStore(options.data,ctx.cwd),arg === '--details'));
        if (active || pending || !ctx.isIdle()) return ctx.ui.notify('Another operation is active. Pause it first.', 'warning');
        pending = controller;
        if (action === 'setup' && !await ensureGit(ctx.cwd,ctx.ui,controller.signal)) return;
        if (action === 'validate' || action === 'start') await requireReady(ctx.cwd,arg ? resolve(ctx.cwd,arg) : undefined);
        const store = await openStore(options.data,ctx.cwd);
        if (action==='reset') {
          const signal=controller.signal;
          const choice=await ctx.ui.select('Reset orchestration',[...Object.values(resetOptions),'Cancel'],{signal});
          const mode=(Object.keys(resetOptions) as (keyof typeof resetOptions)[]).find(key=>resetOptions[key]===choice);
          if (!mode || signal.aborted) return;
          const result=await resetRun(store,mode,async body=>{
            if (signal.aborted) return false;
            return await ctx.ui.confirm(resetOptions[mode]+'?',body.split('\n').map(clean).join('\n'),{signal}) && !signal.aborted;
          });
          return ctx.ui.notify(result?clean(result.message):'Reset cancelled. No changes made.');
        }
        if (action === 'setup') return await configure(ctx,options.data,store.dir,controller.signal);
        const run = await execution(ctx,options,store,action,arg,controller.signal);
        if (!run || controller.signal.aborted) return;
        const finished = monitor(ctx,run,controller.signal)
          .catch(e => ctx.ui.notify(message(e),'error'))
          .finally(() => { active = undefined; });
        active = { controller, finished };
      } catch (error) { ctx.ui.notify(message(error),'error'); }
      finally { if (pending === controller) pending = undefined; }
    },
  });
}
export default function orchestrate(pi: ExtensionAPI) {
  register(pi, { data: join(getAgentDir(),widget) });
}
