import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve, relative, sep } from 'node:path';
import { getAgentDir, getPackageDir, type ExtensionAPI, type ExtensionCommandContext as Context } from '@earendil-works/pi-coding-agent';
import {openWorkspace,startingPoint} from '../src/git.ts';
import {file} from '../src/host.ts';
import {initial,type Roles} from '../src/loop.ts';
import {prepare} from '../src/prepare.ts';
import {ensureGit,requireReady} from '../src/readiness.ts';
import {drive,type RunContext} from '../src/run.ts';
import {label,setup} from '../src/setup.ts';
import {openStore,type Store,type RecordV2} from '../src/store.ts';
import {reconcile} from '../src/recover.ts';
import {clean,liveStatus,status} from '../src/view.ts';

const actions=['setup','validate','start','status','pause','resume'];
const widget='subagent-skills';
const pauseMessage='Run /orchestrate pause before changing the workspace.';
type Options={data:string;agent?:RunContext['agent']};

async function execution(ctx:Context,store:Store,action:string,arg:string,signal:AbortSignal):Promise<RecordV2|undefined> {
  const models=file<Roles>(join(store.dir,'roles-v2.json'));
  if (action==='setup') {
    const roles=await setup(ctx,signal);
    if (roles && !signal.aborted) {
      await models.save(roles);
      ctx.ui.notify('Configured '+label(roles.worker)+' → '+label(roles.reviewer));
    }
    return;
  }
  const prior=await store.read();
  if (action==='resume') {
    if (!prior || prior.phase==='complete') throw Error('No unfinished run.');
    await reconcile(prior);
    const s=prior.state;
    const needWorker=s.stage==='implement' && s.workers>=s.limits.worker;
    const needReview=s.reviews>=s.limits.reviewer;
    const needCap=s.spent>=s.cap;
    const increases=[needWorker?'1 worker session per task':'',needReview?'1 reviewer session per task':'',
      needCap?'1 reviewer session for the run':''].filter(Boolean);
    const detail=status(prior)+'\n'+label(s.roles.worker)+' → '+label(s.roles.reviewer);
    const warning=increases.length?'\nIncrease limits by '+increases.join(', ')+'?':'';
    if (await ctx.ui.confirm('Resume saved run?',detail+warning,{signal})) {
      if (needWorker) s.limits.worker++;
      if (needReview) s.limits.reviewer++;
      if (needCap) s.cap++;
      return prior;
    }
    return;
  }
  if (prior && prior.phase!=='complete') throw Error('Unfinished run. Use /orchestrate resume.');
  const roles=await models.read();
  if (!roles) throw Error('Run /orchestrate setup first.');
  const input=arg || await ctx.ui.input('Plan path',undefined,{signal});
  if (!input) return;
  const path=resolve(ctx.cwd,input);
  await requireReady(ctx.cwd,path);
  const {head,tree}=await startingPoint(ctx.cwd);
  const {source,tasks,preview}=await prepare(path);
  if (action==='validate') {
    ctx.ui.notify(clean('Validated '+tasks.length+' tasks\n'+preview));
    return;
  }
  const answer=await ctx.ui.input('Maximum reviewer sessions for this run',String(tasks.length+2),{signal});
  if (!answer) return;
  const state=initial(tasks,roles,Number(answer));
  const summary=clean([path,preview,label(roles.worker)+' → '+label(roles.reviewer),
    'Worker can edit project files and run commands. Reviewer receives task, report and complete diff.',
    'Per task: 4 worker / 2 reviewer sessions. Run cap: '+state.cap+' reviews.'].join('\n'));
  if (!await ctx.ui.confirm('Start isolated run?',summary,{signal}) || signal.aborted) return;
  if (await readFile(path,'utf8')!==source) throw Error('Plan changed; start again.');
  const ws=await openWorkspace(ctx.cwd,randomUUID(),head,path);
  return {version:2,ws,state,head,tree,phase:'ready',planPath:relative(ws.root,path).split(sep).join('/')};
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
        if (action==='status') return ctx.ui.notify(await liveStatus(await openStore(options.data,ctx.cwd)));
        if (active || pending || !ctx.isIdle()) return ctx.ui.notify('Another operation is active.','warning');
        pending=controller;
        const {signal}=controller;
        if (action==='setup' && !await ensureGit(ctx.cwd,ctx.ui,signal)) return;
        if (action==='validate'||action==='start') await requireReady(ctx.cwd,arg?resolve(ctx.cwd,arg):undefined);
        const store=await openStore(options.data,ctx.cwd);
        const lease=await store.claim();
        let handedOff=false;
        try {
          const record=await execution(ctx,store,action,arg,signal);
          if (!record) return;
          if (action==='start') await store.save(lease,record);
          if (signal.aborted) return;
          const finished=drive({store,lease,record,agent:options.agent,
            entrypoint:join(getPackageDir(),'dist','cli.js'),
            update:r=>ctx.ui.setWidget(widget,[status(r,false)])},signal)
            .then(()=>ctx.ui.notify(status(record)))
            .finally(()=>store.release(lease))
            .catch(error=>ctx.ui.notify(clean(String(error)),'error'))
            .finally(()=>{active=undefined;ctx.ui.setWidget(widget,undefined);});
          active={controller,finished};
          handedOff=true;
        } finally { if (!handedOff) await store.release(lease); }
      } catch (error) { ctx.ui.notify(clean(String(error)),'error'); }
      finally { if (pending===controller) pending=undefined; }
    },
  });
}
export default function orchestrate(pi:ExtensionAPI) {
  register(pi,{data:join(getAgentDir(),widget)});
}
