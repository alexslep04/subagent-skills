import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { git, repo } from './fixtures/repo.ts';
import { register } from '../extensions/orchestrate.ts';
import { openStore } from '../src/store.ts';
import type { RunContext } from '../src/run.ts';
import { initial } from '../src/loop.ts';
import { render, resumeSummary } from '../src/view.ts';

const model = { provider: 'fixture', id: 'agent', name: 'Demo', reasoning: false };
const draft = { tasks: [{ id: 'one', requirements: 'test', acceptance: ['works'], dependsOn: [],
  scope: ['one.txt'], checks: [], implement: 'SECRET_FIXTURE' }], completion: ['done'], finalChecks: [] };
async function fixture(t: TestContext, unborn = false) {
  const f = await repo(unborn);
  t.after(f.cleanup);
  const data = join(f.dir, 'user');
  const source = join(f.dir, 'input plan.json');
  await writeFile(source, JSON.stringify(draft));
  const store = await openStore(data, f.root);
  let calls = 0;
  const prompts:string[]=[];
  function session(agent?: RunContext['agent'], translation?: unknown) {
    type Handler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;
    const commands = new Map<string, Handler>();
    const events = new Map<string, (e: unknown, ctx: ExtensionCommandContext) => unknown>();
    const notes: string[] = [], widgets: string[][] = [], confirmations: string[] = [];
    const pi = {
      registerCommand(name: string, cmd: { handler: Handler }) { commands.set(name, cmd.handler); },
      on(name: string, fn: (e: unknown, ctx: ExtensionCommandContext) => unknown) { events.set(name, fn); },
      getCommands: () => [],
    } as unknown as ExtensionAPI;
    const ctx = {
      cwd: f.root, hasUI: true, isIdle: () => true, isProjectTrusted: () => true,
      model, thinkingLevel: 'off', scopedModels: [], getSystemPromptOptions: () => ({ skills: [] }),
      modelRegistry: { getAvailable: () => [model], find: () => model,
        streamSimple: (_model:unknown, request:{systemPrompt:string;tools:{name:string}[];messages:{content:string}[]}) => {
          prompts.push(request.messages[0]!.content);
          calls++; if (!translation) throw Error('unexpected inference');
          assert.doesNotMatch(request.systemPrompt+request.messages[0]!.content,/respond only|return JSON|to a JSON object|Shape:/i);
          const name=request.tools[0]!.name;
          assert.equal(name,'submit_plan');
          return {result:async()=>({model:model.id,provider:model.provider,stopReason:'toolUse',
            content:[{type:'text',text:'I mapped the tasks.'},{type:'toolCall',id:'1',name,arguments:translation}]})};
        } },
      ui: {
        select: async (title: string, options: string[]) => {
          if (options.includes('Accept')) return 'Accept';
          if (options.includes('Manual')) return 'Manual';
          if (options.includes('None')) return 'None';
          if (options.includes('plan-only')) return 'plan-only';
          return options[0];
        },
        editor: async () => { throw Error('Unexpected JSON editor'); }, input: async () => source,
        confirm: async (title: string, body: string) => { confirmations.push(title + ' ' + body); return true; },
        notify: (msg: string) => notes.push(msg),
        setWidget: (_: string, lines?: string[]) => { if (lines) widgets.push(lines); },
      },
    } as unknown as ExtensionCommandContext;
    register(pi, { data, agent });
    return { ctx, commands, notes, widgets, confirmations,
      command: (args: string) => commands.get('orchestrate')!(args, ctx),
      event: async (name: string, e = {}) => events.get(name)?.(e,ctx) };
  }
  return { ...f, store, session, source, prompts, calls: () => calls };
}

test('one command; missing setup and status do not start inference or create a workspace', async t => {
  const f = await fixture(t);
  const p = f.session();
  assert.deepEqual([...p.commands.keys()], ['orchestrate']);
  await p.command('status');
  await p.command('start');
  assert.match(p.notes.join(' '), /orchestrate setup/);
  assert.equal(f.calls(), 0);
  assert.equal(await f.store.read(), null);
  assert.equal((await git(f.root, 'branch', '--list')).split('\n').length, 1);
});

test('validate and start explain missing baseline; setup can create it without inference',async t=>{
  const f = await fixture(t,true);
  const p = f.session();
  for (const action of ['validate','start']) {
    await p.command(`${action} ${f.source}`);
    assert.match(p.notes.at(-1)!,/initial commit.*orchestrate setup/i);
  }
  assert.equal(p.confirmations.length,0);
  await p.command('setup');
  assert.equal(await git(f.root,'rev-list','--count','HEAD'),'1');
  await p.command(`validate ${f.source}`);
  assert.match(p.notes.at(-1)!,/Validated/);
  assert.equal(f.calls(),0);
});

test('setup persists autonomous mode only in the project and previews it at launch',async t=>{
  const f=await fixture(t);
  const p=f.session(async job=>({key:job.key,decision:'blocked',reason:'Worker reported a blocker'}));
  const select=p.ctx.ui.select;
  p.ctx.ui.select=async(title,options,opts)=>{
    if(options.includes('Autonomous')) {
      assert.match(title,/3 stalled/i);
      return 'Autonomous';
    }
    return select(title,options,opts);
  };
  await p.command('setup');
  const settings=JSON.parse(await readFile(join(f.store.dir,'settings.json'),'utf8'));
  assert.equal(settings.executionMode,'autonomous');
  assert.doesNotMatch(await readFile(join(f.dir,'user','models.json'),'utf8'),/executionMode/);
  await p.command('start '+f.source);
  assert.match(p.confirmations.at(-1)!,/Execution mode: autonomous/);
  for(let i=0;i<160 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,60));
  assert.ok((await f.store.read())?.state.autonomy);
  assert.match(p.notes.at(-1)!,/autonomous.*0\/3 stalled/i);
  assert.doesNotMatch(p.notes.at(-1)!,/revision/);
});

test('reset lists repair first, requires confirmation and preserves cancelled runs',async t=>{
  const f=await fixture(t);
  const p=f.session(async job=>({key:job.key,decision:'blocked',reason:'Worker reported a blocker'}));
  await p.command('setup');
  await p.command('start '+f.source);
  for(let i=0;i<160 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,60));
  const before=await f.store.read();
  assert.equal(before?.phase,'blocked');
  const next=f.session();
  let menu:string[]=[],body='';
  next.ctx.ui.select=async(_,options)=>{menu=options;return 'Delete orchestration run';};
  next.ctx.ui.confirm=async(_,detail)=>{body=detail;return false;};
  await next.command('reset');
  assert.match(menu[0]!,/Repair/);
  assert.match(body,/Permanently delete/);
  assert.deepEqual(await f.store.read(),before);
});

test('worker handoff requires separate confirmation, never offers an automatic revision',async t=>{
  const f=await fixture(t);
  const p=f.session(async job=>{
    await writeFile(join(job.cwd,'one.txt'),'candidate');
    return {key:job.key,decision:'blocked',workerStop:true,reason:'Worker reported a blocker: device required'};
  });
  await p.command('setup');
  await writeFile(join(f.store.dir,'settings.json'),JSON.stringify({checks:{unit:{executable:process.execPath,argv:['--version']}}}));
  await writeFile(f.source,JSON.stringify({...draft,tasks:[{...draft.tasks[0],checks:['unit']}]}));
  await p.command('start '+f.source);
  for(let i=0;i<160 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,60));
  const prior=await f.store.read();
  const next=f.session();
  let dialog='';
  next.ctx.ui.select=async(title,options)=>{
    dialog=title+' '+options.join(' ');
    return 'Retry verification only';
  };
  next.ctx.ui.confirm=async(title,body)=>{dialog+=' '+title+' '+body;return false;};
  await next.command('resume');
  for(let i=0;i<100 && !next.notes.length;i++) await new Promise(r=>setTimeout(r,60));
  assert.match(dialog,/device required/);
  assert.match(dialog,/resolved/i);
  assert.doesNotMatch(dialog,/Continue in autonomous mode/);
  assert.deepEqual(await f.store.read(),prior);
});

test('resume explicitly authorizes an autonomous revision after exhausted review, only for that run',{timeout:45000},async t=>{
  const f=await fixture(t);
  let edits=0;
  const agent:RunContext['agent']=async job=>{
    if(job.key.stage==='implement'){
      await writeFile(join(job.cwd,'one.txt'),'revision '+(++edits));
      return {key:job.key,decision:'done',evidence:[]};
    }
    return edits===4 ? {key:job.key,decision:'approved'} :
      {key:job.key,decision:'changes_requested',feedback:['fix it']};
  };
  const p=f.session(agent);
  await p.command('setup');
  await p.command('start '+f.source);
  for(let i=0;i<300 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,70));
  assert.equal(edits,3);
  const prior=await f.store.read();
  assert.equal(prior?.state.reason,'Implementation attempts exhausted');
  const next=f.session(agent);
  let options:string[]=[];
  next.ctx.ui.select=async (_title,choices)=>{options=choices;return 'Cancel';};
  await next.command('resume');
  for(let i=0;i<80 && !next.notes.length;i++) await new Promise(r=>setTimeout(r,60));
  assert.ok(options.includes('Continue in autonomous mode'));
  assert.ok(!options.includes('Retry verification only'));
  assert.deepEqual(await f.store.read(),prior);
  next.ctx.ui.select=async()=> 'Continue in autonomous mode';
  await next.command('resume');
  for(let i=0;i<160 && !next.notes.some(n=>n.startsWith('complete'));i++) await new Promise(r=>setTimeout(r,70));
  assert.equal(edits,4);
  assert.equal((await f.store.read())?.phase,'complete');
  assert.ok((await f.store.read())?.state.autonomy);
  assert.equal(JSON.parse(await readFile(join(f.store.dir,'settings.json'),'utf8')).executionMode,'bounded');
});

test('missing final tooling warns on validation and blocks start without creating a run', async t=>{
  const f=await fixture(t);
  const p=f.session();
  await p.command('setup');
  const path=join(f.store.dir,'settings.json');
  assert.ok(p.notes.at(-1)?.includes(path));
  await writeFile(path,JSON.stringify({checks:{later:{executable:'missing-tool-999',argv:['test']}}}));
  await writeFile(f.source,JSON.stringify({...draft,finalChecks:['later']}));
  await p.command('validate '+f.source);
  assert.match(p.notes.at(-1)!,/Validated.*Execution blocked.*later.*missing-tool-999/s);
  await p.command('start '+f.source);
  assert.match(p.notes.at(-1)!,/Execution blocked.*missing-tool-999/s);
  assert.equal(await f.store.read(),null);
  assert.ok(!p.confirmations.some(c=>c.includes('Start development')));
});

async function roadmap(t:TestContext) {
  const f=await fixture(t);
  const detail=join(f.root,'phase.md');
  await writeFile(join(f.root,'roadmap.md'),'[phase](phase.md)');
  await writeFile(detail,'Task one\nnode --test');
  await git(f.root,'add','.');
  await git(f.root,'commit','-m','roadmap');
  return {...f,detail};
}

test('consent lists linked inputs; changed details require new translation and approval',async t=>{
  const f=await roadmap(t);
  const p=f.session(undefined,{...draft,finalChecks:['unit']});
  await p.command('setup');
  const confirm=p.ctx.ui.confirm;
  p.ctx.ui.confirm=async(title,body)=>{
    assert.match(body,/implementation.*phase.md/i);
    return false;
  };
  await p.command('validate roadmap.md');
  assert.match(p.notes.at(-1)!,/cancelled/i);
  assert.equal(f.calls(),0);
  p.ctx.ui.confirm=confirm;
  await p.command('validate roadmap.md');
  assert.match(p.notes.at(-1)!,/Validated/);
  assert.equal(f.calls(),1);
  await writeFile(f.detail,'Different detail\nnode --test');
  await git(f.root,'commit','-am','changed');
  await p.command('validate roadmap.md');
  assert.equal(f.calls(),2);
});

test('a three-phase roadmap submits the approved context and rejects changes during approval',async t=>{
  const f=await roadmap(t);
  await writeFile(f.detail,'[B](b.md) [C](c.md) [fixture](sample.json)\nnode --test');
  await writeFile(join(f.root,'b.md'),'B requires A');
  await writeFile(join(f.root,'c.md'),'C requires B');
  await writeFile(join(f.root,'sample.json'),'DO NOT TRANSMIT');
  await git(f.root,'add','.');
  await git(f.root,'commit','-m','phases');
  const tasks=['a','b','c'].map((id,i,ids)=>({...draft.tasks[0]!,id,dependsOn:i?[ids[i-1]!]:[]}));
  const p=f.session(undefined,{...draft,tasks,finalChecks:['unit']});
  await p.command('setup');
  const select=p.ctx.ui.select;
  p.ctx.ui.select=async (title,options,opts)=>{
    if(options.includes('Approve plan')) await writeFile(f.detail,'Changed while reviewing');
    return select(title,options,opts);
  };
  await p.command('validate roadmap.md');
  assert.match(f.prompts[0]!,/B requires A.*C requires B/s);
  assert.doesNotMatch(f.prompts[0]!,/DO NOT TRANSMIT/);
  assert.match(p.notes.at(-1)!,/changed during approval/i);
  await git(f.root,'restore','phase.md');
  p.ctx.ui.select=select;
  await p.command('validate roadmap.md');
  assert.match(p.notes.at(-1)!,/Validated 3 tasks/);
});

test('deferred phases appear in approvals and details, not compact notifications or dispatch', {timeout:25000},async t=>{
  const f=await roadmap(t);
  const jobs:string[]=[];
  const p=f.session(async job=>{
    jobs.push(job.key.taskId);
    if(job.key.stage==='implement') {
      await writeFile(join(job.cwd,'one.txt'),'fixture work');
      return {key:job.key,decision:'done',evidence:[]};
    }
    return {key:job.key,decision:'approved'};
  },{...draft,deferred:[{id:'live',reason:'Device approval required'}]});
  await p.command('setup');
  const select=p.ctx.ui.select;
  let summary='';
  p.ctx.ui.select=async (title,options,opts)=>{
    if(options.includes('Approve plan')) summary=title;
    return select(title,options,opts);
  };
  await p.command('validate roadmap.md');
  assert.match(summary,/Deferred.*live.*Device approval required/s,p.notes.join(' '));
  await p.command('start roadmap.md');
  assert.match(p.confirmations.at(-1)!,/Deferred.*live/s);
  for(let i=0;i<200 && !p.notes.some(n=>n.includes('Ready for manual integration'));i++) await new Promise(r=>setTimeout(r,75));
  const notification=p.notes.at(-1)!;
  assert.match(notification,/complete.*1\/1.*Ready for manual integration/s);
  assert.doesNotMatch(notification,/complete.*complete|Deferred|Device approval required|Last result|orchestrate-demo/i);
  await p.command('status');
  assert.equal(p.notes.at(-1),notification);
  await p.command('status --details');
  assert.match(p.notes.at(-1)!,/Last result.*Deferred.*live.*prepare again/is);
  assert.ok(p.notes.at(-1)!.includes((await f.store.read())!.ws.path));
  assert.deepEqual(jobs,['one','one']);
});

test('scope violation shows the worker and offending file once, with worktree behind details', {timeout:15000},async t=>{
  const f=await fixture(t);
  const p=f.session(async job=>{
    await writeFile(join(job.cwd,'Info.plist'),'real app settings');
    return {key:job.key,decision:'done',evidence:[]};
  });
  await p.command('setup');
  await p.command('start '+f.source);
  for(let i=0;i<150 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,60));
  const record=(await f.store.read())!;
  const compact=p.notes.at(-1)!;
  assert.match(compact,/blocked.*one.*0\/1.*Worker: fixture\/agent.*revision 0\/2.*unapproved paths.*Info.plist.*Next:/s);
  assert.doesNotMatch(compact,/blocked.*blocked|Last result|Deferred/is);
  assert.ok(!compact.includes(record.ws.path));
  await p.command('status');
  assert.equal(p.notes.at(-1),compact);
  await p.command('status --details');
  assert.ok(p.notes.at(-1)!.includes(record.ws.path));
  assert.match(p.notes.at(-1)!,/Info.plist/);
});

test('linked file changed during launch prevents worktree creation',async t=>{
  const f=await roadmap(t);
  const p=f.session(undefined,draft);
  await p.command('setup');
  p.ctx.ui.confirm=async title=>{
    if(title.includes('Start development')) await writeFile(f.detail,'Changed');
    return true;
  };
  await p.command('start roadmap.md');
  for(let i=0;i<100 && !p.notes.some(n=>n.includes('plan changed'));i++) await new Promise(r=>setTimeout(r,50));
  assert.match(p.notes.join(' '),/plan changed/i);
  assert.equal(await f.store.read(),null);
});

test('Markdown preparation discovers unit, shows progress and reuses translation after declined mapping', async t=>{
  const f=await fixture(t,true);
  const path=join(f.root,'plan.md');
  await writeFile(path,'Run the approved `unit` check (`node --test`).');
  const p=f.session(undefined,{...draft,finalChecks:['unit']});
  await p.command('setup');
  let declined=false;
  const select=p.ctx.ui.select;
  p.ctx.ui.select=async (title,options,opts)=>{
    if (!declined && options.includes('Approve plan')) {
      assert.match(title,/node --test/);
      declined=true;
      return 'Cancel';
    }
    return select(title,options,opts);
  };
  await p.command('validate plan.md');
  assert.ok(p.widgets.flat().some(w=>w.includes('Translating')),p.notes.join(' '));
  assert.ok(declined);
  assert.match(p.notes.at(-1)!,/cancelled/i);
  await p.command('validate plan.md');
  assert.match(p.notes.at(-1)!,/Validated/);
  assert.equal(f.calls(),1);
  await writeFile(path,'Changed plan. Run `node --test`.');
  await p.command('validate plan.md');
  assert.equal(f.calls(),2);
});

test('validate offers a compact mapping and optional details without changing start approval',async t=>{
  const f=await fixture(t);
  const source=join(f.dir,'plan.md');
  await writeFile(source,'## Task 1: count — Count words\n## Task 2: cli — Read standard input\nRun `node --test`.');
  const task={...draft.tasks[0]!,requirements:'Long details '.repeat(80),acceptance:['full acceptance criteria'],checks:['unit']};
  const p=f.session(undefined,{...draft,tasks:[{...task,id:'count'},{...task,id:'cli',scope:['cli.js'],dependsOn:['count']}],finalChecks:['unit']});
  await p.command('setup');
  const select=p.ctx.ui.select;
  let summary='';
  p.ctx.ui.select=async (title,options,opts)=>{
    if (!options.includes('View full details')) return select(title,options,opts);
    summary=title; return 'View full details';
  };
  await p.command(`validate ${source}`);
  assert.match(summary,/plan.md.*2 tasks/);
  assert.match(summary,/Count words/);
  assert.match(summary,/Read standard input.*count/);
  assert.match(summary,/cli.js/);
  assert.equal(summary.split('node --test').length,2);
  assert.doesNotMatch(summary,/Long details|full acceptance|fallback|architect/);
  assert.ok(summary.length<500);
  assert.ok(p.confirmations.some(c=>c.includes('Long details') && c.includes('full acceptance criteria')));
  assert.match(p.notes.at(-1)!,/Validated/);
  assert.equal(f.calls(),1);
  const direct = f.session();
  direct.ctx.ui.confirm=async (title,body)=>{
    direct.confirmations.push(title+' '+body);
    return title !== 'Start development?';
  };
  await direct.command(`start ${f.source}`);
  assert.ok(direct.confirmations.some(c=>c.startsWith('Approve task mapping?')));
  assert.ok(direct.confirmations.some(c=>c.startsWith('Start development?')));
  assert.equal(await f.store.read(),null);
});

for (const stop of ['pause','reload','new','quit']) test(`responsive while working; ${stop} stops and records pause`, { timeout: 20000 }, async t => {
  const linked = stop === 'reload';
  const f = linked ? await roadmap(t) : await fixture(t);
  const path = linked ? 'roadmap.md' : f.source;
  const started = Promise.withResolvers<void>();
  let launches = 0;
  const p = f.session(async (_job, signal, hooks) => {
    launches++;
    hooks.onStdout?.(Buffer.from('SECRET_FIXTURE'));
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  },linked ? draft : undefined);
  await p.command('setup');
  await p.command(`validate ${path}`);
  assert.equal(await f.store.read(), null);
  await p.command(`start ${path}`);
  assert.ok(p.confirmations.some(s => s.includes('orchestrate/') && s.includes('fixture/agent') && s.includes('one.txt')), p.notes.join('\n'));
  await started.promise;
  await p.command('start');
  await p.command('status');
  assert.ok(p.widgets.flat().join(' ').includes('fixture/agent'));
  assert.ok(!p.widgets.flat().join(' ').includes('SECRET_FIXTURE'));
  assert.deepEqual(await p.event('input'), { action: 'handled' });
  assert.ok((await p.event('user_bash') as { result: unknown }).result);
  assert.equal(launches, 1);
  const reader = f.session();
  await reader.command('status');
  assert.match(reader.notes.join(' '), /running.*one.*0\/1.*fixture\/agent.*implement/s);
  assert.ok(!reader.notes.join(' ').includes((await f.store.read())!.ws.path));
  if (stop === 'pause') await p.command('pause');
  else await p.event('session_shutdown', { reason: stop });
  assert.equal((await f.store.read())?.phase, 'paused');
  assert.notDeepEqual(await p.event('input'), { action: 'handled' });
  const reopened = f.session();
  await reopened.event('session_start');
  assert.match(reopened.notes.join(' '), /resume/);
  assert.equal(f.calls(), linked ? 1 : 0);
  await writeFile(linked ? join(f.root,'phase.md') : f.source, JSON.stringify({ ...draft, completion: ['new requirement'] }));
  await reopened.command('resume');
  for (let i = 0; i < 100 && !reopened.notes.some(n => /changed/i.test(n)); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.match(reopened.notes.join(' '), /changed/i);
  assert.equal((await f.store.read())?.phase, 'paused');
});

test('review retry shows the reason and requires explicit one-time model disclosure consent after repeated stops',{timeout:30000},async t=>{
  const f=await fixture(t);
  const stages:string[]=[];
  const agent:RunContext['agent']=async job=>{
    stages.push(job.model.id);
    if(job.key.stage==='implement'){
      await writeFile(join(job.cwd,'one.txt'),'work');
      return {key:job.key,decision:'done',evidence:[]};
    }
    return job.model.id==='second'?{key:job.key,decision:'approved'}:
      {key:job.key,decision:'blocked',reason:'Reviewer reported a blocker: Need device access'};
  };
  const p=f.session(agent);
  await p.command('setup');
  await p.command('start '+f.source);
  for(let i=0;i<160 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,60));
  const retry=f.session(agent);
  await retry.command('resume');
  for(let i=0;i<160 && !retry.notes.length;i++) await new Promise(r=>setTimeout(r,60));
  const prior=(await f.store.read())!;
  assert.equal(prior.reviewBlock?.count,2);
  for(const consent of [false,true]){
    const session=f.session(agent);
    Object.assign(session.ctx.modelRegistry,{getAvailable:()=>[model,{...model,id:'second'}]});
    const dialogs:string[]=[];
    session.ctx.ui.select=async(title,options)=>{
      dialogs.push(title);
      if(options.includes('Retry independent review'))return 'Choose another reviewer';
      return options.find(o=>o.includes('fixture/second'));
    };
    session.ctx.ui.confirm=async(title,body)=>{dialogs.push(title,body);return consent;};
    await session.command('resume');
    for(let i=0;i<160 && !session.notes.length;i++) await new Promise(r=>setTimeout(r,60));
    assert.match(dialogs[0]!,/Need device access/);
    assert.match(dialogs.join(' '),/fixture\/second/);
    assert.match(dialogs.join(' '),/diff/i);
    if(!consent) assert.deepEqual(await f.store.read(),prior);
    else assert.equal((await f.store.read())?.phase,'complete');
  }
  assert.deepEqual(stages,['agent','agent','agent','second']);
});

test('resume summarizes a failed review, hides the diff until requested and cancels without relaunch', { timeout: 20000 }, async t=>{
  const f=await fixture(t);
  const p=f.session(async job=>{
    if (job.key.stage!=='implement') throw Error('failure');
    await writeFile(join(job.cwd,'one.txt'),'PRIVATE_DIFF');
    return {key:job.key,decision:'done',evidence:[]};
  });
  await p.command('setup');
  await p.command(`start ${f.source}`);
  for (let i=0;i<150 && !p.notes.some(n=>n.startsWith('blocked'));i++) await new Promise(r=>setTimeout(r,50));
  const before=(await f.store.read())!;
  assert.equal(before.retryReview,'review');
  const screens:string[]=[];
  const session=f.session(async()=>{ throw Error('Unexpected relaunch'); });
  session.ctx.ui.select=async (title,options)=>{
    screens.push(title);
    const action=['View details','Back','Cancel'][screens.length-1] ?? 'Cancel';
    assert.ok(options.includes(action));
    return action;
  };
  await session.command('resume');
  for (let i=0;i<100 && !session.notes.length;i++) await new Promise(r=>setTimeout(r,50));
  assert.equal(screens.length,3,session.notes.join(' '));
  assert.equal(screens[0],screens[2]);
  assert.match(screens[0]!,/Task 1\/1.*one/);
  assert.match(screens[0]!,/retry review/i);
  assert.match(screens[0]!,/fixture\/agent/);
  assert.doesNotMatch(screens[0]!,/PRIVATE_DIFF|diff --git|\[\]|fallback|architect|Last result/);
  assert.ok(screens[0]!.length<300);
  const edits=resumeSummary(before,{kind:'inspect',reason:'Keep edits and repeat checks and review?',
    proposed:{...before.state,phase:'check'},changed:['one.txt'],affected:['one'],invalidated:['checks','review']});
  assert.match(edits,/Changed: one.txt/);
  assert.match(edits,/Affected tasks: one/);
  assert.match(edits,/Repeat: checks, review/);
  assert.match(session.notes.at(-1)!,/Resume cancelled/);
  assert.ok(screens[1]!.includes(before.ws.path));
  assert.match(screens[1]!,/PRIVATE_DIFF/);
  assert.deepEqual(await f.store.read(),before);
  assert.equal(f.calls(),0);
});

test('widget shows task, phase and model but not raw evidence, prompts or reasons', () => {
  const state = initial({ ...draft, tasks: [{ ...draft.tasks[0]!, review: 'SECRET_FIXTURE', reReview: 'check' }],
    version: 1, runId: 'a', baseline:'tree', methodology:'plan-only', instructions:[], sourceFingerprint:'hash' },
    { worker: model, reviewer: model });
  const rendered = render({ ...state, evidence:['SECRET_FIXTURE'], reason:'SECRET_FIXTURE' }, []).join(' ');
  assert.match(rendered, /0\/1/);
  assert.match(rendered, /fixture\/agent/);
  assert.match(rendered, /implement/);
  assert.doesNotMatch(rendered, /SECRET_FIXTURE/);
});
