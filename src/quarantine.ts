import {lstat,mkdir,mkdtemp,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {git,inScope,inspect,type Snapshot} from './git.ts';
import {processStatus} from './process.ts';
import {interruptedWorker} from './recover.ts';
import type {RecordV1,Store} from './store.ts';

export async function moveFiles(from:string,to:string,names:string[]) {
  const moved:string[]=[];
  try {
    for (const name of names) {
      const dest=join(to,name);
      await mkdir(dirname(dest),{recursive:true});
      if (await lstat(dest).then(()=>true,e=>e.code!=='ENOENT')) throw Error('Destination exists');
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

export async function proveRemoval(record:RecordV1,snapshot:Snapshot,names:string[]) {
  const {ws,state}=record;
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
}

async function identity(root:string,path:string) {
  let item=root;
  const parts=path.split('/');
  for (const [i,part] of parts.entries()) {
    item=join(item,part);
    const stat=await lstat(item,{bigint:true});
    if (i<parts.length-1) {
      if (!stat.isDirectory()) return;
    } else if (stat.isFile() && stat.nlink===1n) {
      return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
    }
  }
}

// Never quarantine a directory, tracked edit, staged path, symlink, or anything
// from the saved implementation. Require an exact inverse of the observed drift.
async function candidates(record:RecordV1,snapshot:Snapshot,paths:string[]) {
  const {ws,state,head}=record;
  if (!interruptedWorker(record) || snapshot.head!==head || snapshot.base!==head ||
      !paths.length || paths.length>16 || paths.some(p=>p.length>240 || inScope(p,state.task!.scope) ||
        /[\\:\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufffd]/.test(p) ||
        p.split('/').some(s=>!s||s==='.'||s==='..'||/^\.git$/i.test(s)||/[. ]$/.test(s)))) return;
  const untracked=(await git(ws.path,['ls-files','--others','--exclude-standard','-z','--',...paths])).split('\0');
  if (!paths.every(p=>untracked.includes(p)) || await git(ws.path,['ls-tree',head,'--',...paths]) ||
      await git(ws.path,['ls-tree',state.snapshot,'--',...paths]) ||
      await git(ws.path,['diff','--cached','--name-only','-z',head,'--'])) return;
  const ids=await Promise.all(paths.map(path=>identity(ws.path,path)));
  if (ids.some(id=>!id)) return;
  await proveRemoval(record,snapshot,paths);
  return ids.join(',');
}

// Called only under the repository lease, after policy, source, process and
// instruction checks. The callback confirms preservation, not a worker retry.
export async function quarantineInterrupted(store:Store,record:RecordV1,snapshot:Snapshot,paths:string[],
    confirm:(names:string[])=>Promise<boolean>,signal:AbortSignal) {
  const ids=await candidates(record,snapshot,paths);
  if (!ids) return;
  if (!await confirm([...paths]) || signal.aborted) return false;
  const current=await inspect(record.ws,snapshot.base,false);
  if (current.tree!==snapshot.tree || JSON.stringify(await store.read())!==JSON.stringify(record) ||
      (record.child && await processStatus(record.child.pid)!=='clear') ||
      await candidates(record,current,paths)!==ids) throw Error('Workspace, checkpoint or process changed; quarantine cancelled.');
  signal.throwIfAborted();
  const dir=await mkdtemp(join(store.dir,'quarantine-'));
  await moveFiles(record.ws.path,dir,paths);
  const restored=await inspect(record.ws,snapshot.base,false).catch(()=>undefined);
  if (restored?.head!==record.head || restored.tree!==record.state.snapshot) {
    throw Error('Workspace changed; inspect preserved files in '+dir);
  }
  return dir;
}
