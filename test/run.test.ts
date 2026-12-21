import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {repo,git} from './fixtures/repo.ts';
import {openWorkspace,startingPoint} from '../src/git.ts';
import {MissingDecision} from '../src/protocol.ts';
import {reconcile} from '../src/recover.ts';
import {initial} from '../src/loop.ts';
import {drive,type RunContext} from '../src/run.ts';
import {openStore,type RecordV2} from '../src/store.ts';

async function fixture(t:TestContext) {
  const f=await repo();
  t.after(f.cleanup);
  const ws=await openWorkspace(f.root,'fixture');
  const store=await openStore(f.dir,f.root);
  const lease=await store.claim();
  const model={provider:'test',id:'worker'};
  const state=initial([{id:'one',instructions:'Implement feature'}],{worker:model,reviewer:{...model,id:'critic'}},2);
  const record:RecordV2={version:2,ws,state,phase:'ready',head:ws.baseline,tree:(await startingPoint(ws.path)).tree};
  await store.save(lease,record);
  return {store,lease,record,entrypoint:'fixture.js'};
}
test('supporting manifest and test proof reach review; approval checkpoints once',async t=>{
  const ctx=await fixture(t);
  const stages:string[]=[];
  const agent:RunContext['agent']=async ({key,cwd,prompt,model})=>{
    stages.push(key.stage);
    assert.equal((await ctx.store.read())?.intent?.attemptId,key.attemptId);
    if(key.stage==='implement'){
      assert.equal(model.id,'worker');
      if(stages.length===1) await writeFile(join(cwd,'Package.swift'),'support');
      else assert.match(prompt,/supply proof/);
      return {key,decision:'done',evidence:['tests run '+stages.length]};
    }
    assert.equal(model.id,'critic');
    assert.match(prompt,/Package.swift/);
    assert.ok(prompt.includes('tests run '+(stages.length-1)));
    return stages.length===2?{key,decision:'changes_requested',feedback:['supply proof']}:{key,decision:'approved'};
  };
  await drive({...ctx,agent},new AbortController().signal);
  assert.deepEqual(stages,['implement','review','implement','review']);
  const ws=ctx.record.ws;
  assert.equal(await git(ws.path,'rev-list','--count',ws.baseline+'..HEAD'),'1');
  assert.equal(await git(ws.root,'rev-parse','HEAD'),ws.baseline);
});
for(const scenario of ['stale approval','protected file','blocker','wrong key','cancellation']){
  test(scenario+' never commits',async t=>{
    const ctx=await fixture(t);
    const controller=new AbortController();
    let calls=0;
    await drive({...ctx,agent:async({key,cwd})=>{
      calls++;
      if(key.stage==='review'){
        await writeFile(join(cwd,'late.txt'),'unexpected');
        return {key,decision:'approved'};
      }
      if(scenario==='blocker') return {key,decision:'blocked',reason:'needs help'};
      if(scenario==='cancellation') controller.abort();
      if(scenario==='wrong key') return {key:{...key,taskId:'other'},decision:'done',evidence:[]};
      await writeFile(join(cwd,scenario==='protected file'?'.env':'file.txt'),'text');
      return {key,decision:'done',evidence:[]};
    }},controller.signal);
    assert.equal(calls,scenario==='stale approval'?2:1);
    assert.equal(await git(ctx.record.ws.path,'rev-parse','HEAD'),ctx.record.ws.baseline);
    assert.equal((await ctx.store.read())?.phase,'paused');
  });
}

for (const cancel of [true,false]) test(cancel?'cancelled worker preserves partial edits':'settled missing verdict can retry review',async t=>{
  const ctx=await fixture(t);
  const controller=new AbortController();
  await drive({...ctx,agent:async({key,cwd},signal,hooks)=>{
    await hooks.onSpawn!({pid:123,startedAt:1});
    if (cancel) {
      await writeFile(join(cwd,'partial.txt'),'unfinished');
      controller.abort();
      throw signal.reason;
    }
    if (key.stage==='implement') return {key,decision:'done',evidence:[]};
    throw new MissingDecision('No verdict');
  }},controller.signal);
  const record=(await ctx.store.read())!;
  assert.equal(record.phase,'paused');
  assert.equal(record.state.workers,1);
  const snapshot=await reconcile(record);
  if (cancel) return assert.match(snapshot.diff,/unfinished/);
  assert.equal(record.state.spent,1);
  const stages:string[]=[];
  await drive({...ctx,record,agent:async({key})=>{
    stages.push(key.stage);
    return {key,decision:'approved'};
  }},new AbortController().signal);
  assert.deepEqual(stages,['review']);
  assert.equal(record.state.spent,2);
  assert.equal(record.phase,'complete');
});
