import {randomUUID} from 'node:crypto';
import {lstat,mkdtemp,realpath,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {commonDirectory,git,inScope,inspect} from './git.ts';
import type {RecordV1,Store} from './store.ts';
import {swiftOutput} from './swift-repair.ts';

export const resetOptions={
  repair:'Repair workspace and preserve progress',
  restart:'Restart current task',
  archive:'Archive run and start fresh',
  delete:'Delete orchestration run',
};
type Mode=keyof typeof resetOptions;
type Result={message:string;quarantine?:string;archive?:string};
type Confirm=(body:string)=>Promise<boolean>;

async function moveFiles(from:string,to:string,names:string[]) {
  const moved:string[]=[];
  try {
    for (const name of names) {
      await rename(join(from,name),join(to,name));
      moved.push(name);
    }
  } catch {
    for (const name of moved.reverse()) {
      // Do not overwrite anything created during recovery.
      const exists=await lstat(join(from,name)).then(()=>true,e=>e.code!=='ENOENT');
      if (!exists) await rename(join(to,name),join(from,name)).catch(()=>{});
    }
    throw Error('Move failed. Inspect original files and backup at '+to);
  }
}

async function repairPreview(record:RecordV1) {
  const {ws,state,head}=record;
  const task=state.task;
  if (!task?.checks.length || record.phase!=='blocked' || state.phase!=='blocked' ||
      record.lastResult!=='error' || record.reason!==state.reason ||
      !['Worker changed unapproved paths','implement: Session or workspace verification failed.'].includes(state.reason ?? '') ||
      !record.reservations.includes(state.plan.runId+':'+(state.sequence-1))) {
    throw Error('No eligible worker verification failure. Inspect /orchestrate status --details.');
  }
  const snapshot=await inspect(ws,head,false);
  const names=await swiftOutput(ws.path);
  if (snapshot.head!==head || await git(ws.path,['ls-files','--cached','--',...names]) ||
      await git(ws.path,['ls-tree',head,'--',...names]) ||
      await git(ws.path,['ls-tree',state.snapshot,'--',...names])) throw Error('Changed head or tracked build paths; repair refused.');
  const kept=snapshot.paths.filter(p=>!inScope(p,names));
  if (!kept.length || !kept.every(p=>inScope(p,task.scope))) throw Error('Unexpected paths remain; inspect manually.');
  // Prove that subtracting exactly these roots restores the last known tree
  // without touching the real index, files or saved checkpoint.
  const dir=await mkdtemp(join(tmpdir(),'repair-index-'));
  const index=join(dir,'index');
  try {
    await git(ws.path,['read-tree',snapshot.tree],index);
    await git(ws.path,['rm','--cached','-r','-q','-f','--ignore-unmatch','--',...names],index);
    if ((await git(ws.path,['write-tree'],index)).trim()!==state.snapshot) {
      throw Error('Implementation differs from the saved snapshot. Inspect manually.');
    }
  } finally {await rm(dir,{recursive:true,force:true});}
  return {names,tree:snapshot.tree};
}

export async function resetRun(store:Store,mode:Mode,confirm:Confirm):Promise<Result|undefined> {
  const lease=await store.claim();
  try {
    const record=await store.read();
    if (!record) throw Error('No orchestration run to reset.');
    if (record.phase==='running' || record.child || record.intent || record.cleanupUnverified || record.recovered) {
      throw Error('Process ownership or checkpoint history is uncertain; inspect manually.');
    }
    const {state,ws}=record;
    const prefix='Run '+state.plan.runId+' · '+(state.task?.id ?? record.phase)+'\nWorkspace: '+ws.path+'\n';
    if (mode==='archive' || mode==='delete') {
      const message=mode==='archive' ? 'Archive checkpoints and cached approvals?' :
        'Permanently delete both checkpoints, cached approval and translation? This cannot be undone.';
      if (!await confirm(prefix+message+'\nKeep project settings, branches and workspace files. No new run starts automatically.')) return;
      const names=['translation.json','approval.json','previous.json','current.json'];
      const files:string[]=[];
      for (const name of names) {
        const stat=await lstat(join(store.dir,name)).catch(e=>{if(e.code!=='ENOENT') throw e;});
        if (stat && !stat.isFile()) throw Error('Unexpected run metadata; inspect manually.');
        if (stat) files.push(name);
      }
      const archive=await mkdtemp(join(store.dir,mode+'-'));
      await moveFiles(store.dir,archive,files);
      if (mode==='delete') await rm(archive,{recursive:true});
      return {archive:mode==='archive'?archive:undefined,message:(mode==='archive'?'Archived at '+archive:'Deleted run metadata')+
        '. Workspace retained at '+ws.path+'. Use /orchestrate start for a new run.'};
    }
    const base=state.history.at(-1)?.commit ?? ws.baseline;
    if (record.head!==base || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) ||
        !ws.branch.startsWith('orchestrate/') || await realpath(ws.root)===await realpath(ws.path) ||
        await commonDirectory(ws.root)!==await commonDirectory(ws.path)) throw Error('Unexpected workspace or checkpoint head.');
    if (mode==='restart') {
      if (!state.task || !['paused','blocked','interrupted','ready'].includes(record.phase)) throw Error('No active task to restart.');
      if (!await confirm(prefix+'Restart this task from the last reviewed commit in a new worktree? Reset attempts and fallback. Old edits remain in the existing worktree.')) return;
      const id=randomUUID();
      const branch='orchestrate/'+id;
      const path=join(dirname(ws.root),basename(ws.root)+'-orchestrate-'+id);
      const snapshot=(await git(ws.root,['rev-parse',base+'^{tree}'])).trim();
      await git(ws.root,['worktree','add','-b',branch,path,base]);
      await store.save(lease,{...record,ws:{...ws,path,branch},phase:'ready',lastResult:undefined,reason:undefined,
        unapprovedPaths:undefined,retryReview:undefined,reviewBlock:undefined,state:{...state,snapshot,sequence:state.sequence+1,
          phase:'implement',attempt:1,feedback:[],evidence:[],previousReview:undefined,rejectedSnapshot:undefined,refresh:undefined,workerStop:undefined,repairCheck:undefined,reason:undefined,
          autonomy:state.autonomy?{fallback:false,stalls:0}:undefined}});
      return {message:'Task reset. Previous work retained at '+ws.path+'. Use /orchestrate resume to confirm execution.'};
    }
    if (mode!=='repair') throw Error('Unknown reset action');
    const preview=await repairPreview(record);
    if (!await confirm(prefix+'Move these untracked SwiftPM paths, including their contents, into private quarantine?\n'+
        preview.names.join('\n')+'\nNo files will be deleted. Verification requires /orchestrate resume.')) return;
    if (JSON.stringify(preview)!==JSON.stringify(await repairPreview(record))) throw Error('Workspace changed during repair.');
    const quarantine=await mkdtemp(join(store.dir,'quarantine-'));
    await moveFiles(ws.path,quarantine,preview.names);
    const after=await inspect(ws,base,false);
    if (after.head!==base || after.tree!==state.snapshot) throw Error('Workspace changed. Inspect quarantine at '+quarantine);
    if (state.reason==='Worker changed unapproved paths') {
      const reason='Verified build output quarantined; fresh verification required.';
      await store.save(lease,{...record,unapprovedPaths:undefined,reason,state:{...state,reason}});
    }
    return {quarantine,message:'Build output quarantined at '+quarantine+'. Snapshot matches. Use /orchestrate resume for fresh checks and review.'};
  } finally {await store.release(lease);}
}
