import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {repo,git} from './fixtures/repo.ts';
import {inspect,openWorkspace} from '../src/git.ts';
import {apply,initial,next} from '../src/loop.ts';
import {openStore,type RecordV1} from '../src/store.ts';
import {resetRun} from '../src/reset.ts';
import {reconcile} from '../src/recover.ts';

async function setup(t:TestContext) {
  const f=await repo();
  t.after(f.cleanup);
  const ws=await openWorkspace(f.root,'repair');
  const store=await openStore(join(f.dir,'user'),f.root);
  const model={provider:'a',id:'b'};
  const state=initial({runId:'repair',version:1,baseline:await git(ws.path,'rev-parse','HEAD^{tree}'),
    sourceFingerprint:'source',instructions:[],methodology:'plan-only',completion:['ok'],finalChecks:[],
    tasks:[{id:'A',requirements:'build',acceptance:['ok'],scope:['Pkg'],checks:['unit'],dependsOn:[],
      implement:'do',review:'review',reReview:'retry'}]}, {worker:model,reviewer:model},'autonomous');
  const root=ws.path;
  await mkdir(join(root,'Pkg'));
  await writeFile(join(root,'Pkg/Package.swift'),'work');
  state.snapshot=(await inspect(ws,ws.baseline)).tree;
  state.attempt=8;state.sequence=12;state.phase='blocked';
  state.reason='Worker changed unapproved paths';
  const record:RecordV1={ws,state,phase:'blocked',version:1,head:ws.baseline,reason:state.reason,
    reservations:['repair:11'],lastResult:'error',unapprovedPaths:['build.db'],touched:{}};
  async function save(r:RecordV1){
    const lease=await store.claim();
    try {await store.save(lease,r);} finally{await store.release(lease);}
  }
  await save(record);
  for(const name of ['settings','translation','approval']) await writeFile(join(store.dir,name+'.json'),'{}');
  return {ws,root,record:(await store.read())!,store,save};
}
const triple='x86_64-unknown-linux-gnu';
async function artifacts(root:string) {
  await mkdir(join(root,triple,'debug'),{recursive:true});
  await writeFile(join(root,triple,'debug/description.json'),'{}');
  await writeFile(join(root,triple,'debug/swift-version-ABC123.txt'),'Swift version 6');
  await writeFile(join(root,'build.db'),'SQLite format 3\0db');
  await writeFile(join(root,'debug.yaml'),'client:\n  name: basic\ntargets:\n  "Pkg-'+triple+'-debug.module": ["'+triple+'/debug/"]');
  await writeFile(join(root,'workspace-state.json'),JSON.stringify({object:{dependencies:[],artifacts:[]},version:6}));
}
const yes=async()=>true;

test('repair previews, cancels and then quarantines only verified untracked output, preserving edits and review',async t=>{
  const {root,store,record,ws}=await setup(t);
  await artifacts(root);
  await resetRun(store,'repair',async body=>{assert.match(body,/build.db/);return false;});
  assert.deepEqual(await store.read(),record);
  const result=await resetRun(store,'repair',yes);
  assert.ok(result?.quarantine);
  assert.equal(await readFile(join(result.quarantine,'build.db'),'utf8'),'SQLite format 3\0db');
  const snapshot=await inspect(ws,ws.baseline);
  assert.equal(snapshot.tree,record.state.snapshot);
  const now=(await store.read())!;
  assert.partialDeepStrictEqual(reconcile(now,{snapshot,process:'clear',instructions:[],sourceFingerprint:'source'}),
    {kind:'inspect',proposed:{phase:'check',attempt:8,evidence:[]}});
  assert.equal(now.phase,'blocked');
  const proposal=reconcile(now,{snapshot,process:'clear',instructions:[],sourceFingerprint:'source'});
  assert.ok('proposed' in proposal);
  const action=next(proposal.proposed);
  assert.equal(action.kind,'check');
  const failed=apply(proposal.proposed,{kind:'checked',passed:false,id:action.id,snapshot:snapshot.tree,summary:'failed'});
  assert.equal(failed.phase,'blocked');
  assert.equal(failed.attempt,8);
  assert.equal(apply(proposal.proposed,{kind:'checked',passed:true,id:action.id,snapshot:snapshot.tree,summary:'ok'}).phase,'review');
});

test('repair refuses ambiguous output, staging and races without losing files',async t=>{
  const {root,store}=await setup(t);
  await artifacts(root);
  await writeFile(join(root,'build.db'),'user data');
  await assert.rejects(resetRun(store,'repair',yes));
  await writeFile(join(root,'build.db'),'SQLite format 3\0db');
  await assert.rejects(resetRun(store,'repair',async()=>{
    await writeFile(join(root,'Pkg/Package.swift'),'changed');return true;
  }));
  await git(root,'add','build.db');
  await assert.rejects(resetRun(store,'repair',yes));
  assert.equal(await readFile(join(root,'build.db'),'utf8'),'SQLite format 3\0db');
});

test('restart opens a fresh task worktree and keeps the previous edits, plan, and assignment history',async t=>{
  const {root,store,record}=await setup(t);
  await resetRun(store,'restart',yes);
  const next=(await store.read())!;
  assert.notEqual(next.ws.path,root);
  assert.equal(next.state.attempt,1);
  assert.equal(next.state.phase,'implement');
  assert.equal(next.state.snapshot,next.state.plan.baseline);
  assert.ok(next.state.sequence>record.state.sequence);
  assert.deepEqual(next.reservations,record.reservations);
  assert.equal(await readFile(join(root,'Pkg/Package.swift'),'utf8'),'work');
  assert.deepEqual((await inspect(next.ws,next.head)).paths,[]);
});

for(const mode of ['archive','delete'] as const) test(mode+' clears run and cached approval but preserves settings and worktrees',async t=>{
  const {store,root,record,save}=await setup(t);
  await save(record);
  await resetRun(store,mode,async()=>false);
  assert.deepEqual(await store.read(),record);
  const result=await resetRun(store,mode,yes);
  assert.equal(await store.read(),null);
  assert.equal(await readFile(join(store.dir,'settings.json'),'utf8'),'{}');
  assert.equal(await readFile(join(root,'Pkg/Package.swift'),'utf8'),'work');
  assert.ok(!(await readdir(store.dir)).includes('approval.json'));
  if(mode==='archive'){
    assert.ok(result?.archive);
    assert.ok((await readdir(result.archive)).includes('current.json'));
  }
});

test('reset never overrides a lease or uncertain process ownership',async t=>{
  const {store,save,record}=await setup(t);
  const lease=await store.claim();
  await assert.rejects(resetRun(store,'delete',yes),/locked/);
  await store.release(lease);
  for(const patch of [{child:{pid:1,startedAt:0}},{cleanupUnverified:true},{recovered:true},
    {intent:{kind:'implement',id:'1',head:'',tree:''}}]){
    await save({...record,...patch});
    for(const mode of ['restart','repair','archive','delete'] as const) await assert.rejects(resetRun(store,mode,yes),/ownership|uncertain/);
  }
});
