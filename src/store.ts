import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { commonDirectory, type Workspace } from './git.ts';
import type { State } from './loop.ts';

export type Lease = { token: string; pid: number; host: string };
export type RecordV1 = {
  version: 1;
  ws: Workspace;
  state: State;
  phase: 'ready' | 'running' | 'paused' | 'interrupted' | 'blocked' | 'complete';
  head: string;
  policyDigest?: string;
  reservations: string[];
  touched: Record<string, string[]>;
  intent?: { id: string; kind: string; tree: string; head: string };
  child?: { pid: number; startedAt: number };
  lastResult?: string;
  unapprovedPaths?: string[];
  retryReview?: 'review' | 'final-review';
  reviewBlock?: {stage:'review'|'final-review';count:number;reviewer:State['roles']['reviewer']};
  recovered?: boolean;
  cleanupUnverified?: boolean;
  reason?: string;
};
export type Store = {
  dir: string;
  activity?(lease:Lease,record:RecordV1):Promise<void>;
  claim(): Promise<Lease>;
  read(): Promise<RecordV1 | null>;
  save(lease: Lease, record: RecordV1): Promise<void>;
  release(lease: Lease): Promise<void>;
};

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
function code(e: unknown) { return (e as NodeJS.ErrnoException).code; }
async function load(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf8'); }
  catch (e) { if (code(e) === 'ENOENT') return null; throw e; }
}
function decode(raw: string | null): RecordV1 | null {
  if (!raw) return null;
  try {
    const { record, checksum } = JSON.parse(raw);
    if (record.version !== 1 || !record.state?.plan || !record.ws?.path || !Array.isArray(record.reservations) ||
        digest(JSON.stringify(record)) !== checksum) return null;
    return record;
  } catch { return null; }
}
async function atomic(file: string, value: string, exclusive = false) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, value, { flag: 'wx', mode: 0o600, flush: true });
    if (exclusive) await link(temp, file);
    else await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

async function owner(ownerFile:string): Promise<Lease> {
  const text = await load(ownerFile);
  if (text===null) throw Object.assign(Error('No repository owner'),{code:'ENOENT'});
  try {
    const entry = JSON.parse(text);
    if (typeof entry.token === 'string' && /^[a-f0-9-]{36}$/.test(entry.token) &&
        Number.isSafeInteger(entry.pid) && entry.pid > 0 && entry.host === hostname()) return entry;
  } catch { /* Unknown ownership must not be guessed. */ }
  throw Error('Cannot verify repository owner');
}

// Observation must never retire a lease, claim ownership or write a checkpoint.
export async function ownerStatus(dir:string) {
  try {
    const lease=await owner(join(dir,'owner.json'));
    process.kill(lease.pid,0);
    return 'alive';
  } catch(e) {
    return code(e)==='ESRCH'||code(e)==='ENOENT'?'clear':'unknown';
  }
}

export async function lastActivity(dir:string,record:RecordV1) {
  try {
    const marker=JSON.parse(await load(join(dir,'activity.json'))??'null');
    if (marker?.run===record.state.plan.runId && marker.sequence===record.state.sequence &&
        marker.started===record.child?.startedAt && Number.isSafeInteger(marker.at)) return new Date(marker.at).toISOString();
  } catch { /* Optional telemetry never determines liveness or authorizes recovery. */ }
}

export async function openStore(userDir: string, root: string): Promise<Store> {
  const common = await commonDirectory(root);
  const dir = join(userDir, 'runs', digest(process.platform === 'win32' ? common.toLowerCase() : common));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ownerFile = join(dir, 'owner.json');
  const current = join(dir, 'current.json');
  const previous = join(dir, 'previous.json');

  async function assertOwner(lease: Lease) {
    const active = await owner(ownerFile);
    if (active.token !== lease.token || active.pid !== process.pid) throw Error('Not the repository owner');
  }
  async function claim(): Promise<Lease> {
    const lease = { token: randomUUID(), pid: process.pid, host: hostname() };
    const acquire = () => atomic(ownerFile, JSON.stringify(lease), true);
    try { await acquire(); }
    catch (e) {
      if (code(e) !== 'EEXIST') throw e;
      const old = await owner(ownerFile);
      try { process.kill(old.pid, 0); throw Error('Repository locked'); }
      catch (error) { if (code(error) !== 'ESRCH') throw Error('Repository locked or ownership uncertain'); }
      // Only one contender can retire this particular dead lease. Recheck before unlinking.
      const retiring = join(dir, `retiring-${old.token}`);
      await link(ownerFile, retiring);
      try {
        if ((await owner(ownerFile)).token !== old.token) throw Error('Repository owner changed');
        await unlink(ownerFile);
        await acquire();
      } finally { await unlink(retiring); }
    }
    return lease;
  }
  return {
    dir, claim,
    async activity(lease,record) {
      if (!record.child) return;
      await assertOwner(lease);
      await atomic(join(dir,'activity.json'),JSON.stringify({run:record.state.plan.runId,
        sequence:record.state.sequence,started:record.child.startedAt,at:Date.now()}));
    },
    async release(lease) { await assertOwner(lease); await unlink(ownerFile); },
    async read() {
      const raw = await load(current);
      const record = decode(raw);
      if (record) return record;
      const backup = await load(previous);
      if (raw === null && backup === null) return null;
      const prior = decode(backup);
      if (!prior) throw Error('Run checkpoints corrupt; manual recovery required');
      return { ...prior, phase: 'interrupted', recovered: true };
    },
    async save(lease, record) {
      await assertOwner(lease);
      const raw = await load(current);
      if (raw && decode(raw)) await atomic(previous, raw);
      await atomic(current, JSON.stringify({ checksum: digest(JSON.stringify(record)), record }));
    },
  };
}
