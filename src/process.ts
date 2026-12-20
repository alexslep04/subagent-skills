import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

export type ProcessSpec = { executable: string; argv: string[]; cwd: string; env?: NodeJS.ProcessEnv; stdin?: string };
export type ProcessHooks = {
  onSpawn?: (identity: { pid: number; startedAt: number }) => void | Promise<void>;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
};
export type Exit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  state: 'exited' | 'cancelled' | 'recovery-required';
};
const windows = process.platform === 'win32';
const exec = promisify(execFile);
const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');

// Keep the observed descendants as roots too: killing a parent can leave children behind.
async function windowsTree(roots: Set<number>): Promise<Set<number>> {
  const { stdout } = await exec(join(system32, 'WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
  ], { windowsHide: true, timeout: 5000 });
  const rows: { ProcessId: number; ParentProcessId: number }[] = JSON.parse(stdout);
  if (!Array.isArray(rows) || !rows.length) throw Error('Process inventory unavailable');
  const found = new Set<number>();
  let size;
  do {
    size = found.size;
    for (const { ProcessId: pid, ParentProcessId: parent } of rows) {
      if (roots.has(pid) || roots.has(parent) || found.has(parent)) found.add(pid);
    }
  } while (size !== found.size);
  return found;
}

// A first inventory can still see processes exiting after the parent closed.
// Recheck once, retaining all observed descendants even if their parent exits.
export async function verifyWindowsExit(roots: Set<number>, inventory = windowsTree) {
  try {
    const remaining = await inventory(roots);
    if (!remaining.size) return true;
    for (const pid of remaining) roots.add(pid);
    await sleep(100);
    return (await inventory(roots)).size === 0;
  } catch { return false; }
}

function groupAlive(pid: number) {
  try { process.kill(-pid, 0); return true; }
  catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

export async function processStatus(pid: number): Promise<'clear' | 'alive' | 'unknown'> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown';
  try {
    const alive = windows ? (await windowsTree(new Set([pid]))).size > 0 : groupAlive(pid);
    return alive ? 'alive' : 'clear';
  } catch { return 'unknown'; }
}

async function stopTree(child: ChildProcess, roots: Set<number>): Promise<boolean> {
  const pid = child.pid!;
  try {
    if (windows) {
      for (const member of await windowsTree(roots)) roots.add(member);
      // Do not send taskkill to a PID after our direct child has exited.
      if (child.exitCode !== null || child.signalCode !== null) return false;
      await exec(join(system32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } else {
      process.kill(-pid, 'SIGTERM');
      for (let i = 0; i < 10 && groupAlive(pid); i++) await sleep(50);
      if (groupAlive(pid)) process.kill(-pid, 'SIGKILL');
    }
    return true;
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    return false;
  }
}

export async function runProcess(spec: ProcessSpec, signal: AbortSignal, hooks: ProcessHooks): Promise<Exit> {
  signal.throwIfAborted();
  const startedAt = Date.now();
  const child = spawn(spec.executable, spec.argv, {
    cwd: spec.cwd, env: spec.env, windowsHide: true, shell: false, detached: !windows, stdio: 'pipe',
  });
  const roots = new Set<number>();
  let stopping: Promise<boolean> | undefined;
  let failure: unknown;
  function cancel() {
    if (!child.pid || stopping) return;
    stopping = stopTree(child, roots).finally(() => {
      // A surviving descendant holding inherited pipes must not hang pause.
      child.stdout.destroy();
      child.stderr.destroy();
      child.stdin.destroy();
    });
  }
  function fail(error: unknown) { failure ??= error; cancel(); }
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  child.on('error', fail);
  child.stdin.on('error', fail);
  for (const [stream, callback] of [[child.stdout, hooks.onStdout], [child.stderr, hooks.onStderr]] as const) {
    stream.on('error', fail);
    stream.on('data', (chunk: Buffer) => {
      try { callback?.(chunk); } catch (error) { fail(error); }
    });
  }
  signal.addEventListener('abort', cancel, { once: true });
  if (child.pid) {
    roots.add(child.pid);
    try { await hooks.onSpawn?.({ pid: child.pid, startedAt }); } catch (error) { fail(error); }
    if (!stopping) child.stdin.end(spec.stdin);
  }
  await closed;
  signal.removeEventListener('abort', cancel);
  if (!child.pid) throw failure ?? Error('Child did not start');
  const exit = { code: child.exitCode, signal: child.signalCode };
  const stopped = stopping ? await stopping : true;
  const empty = windows ? await verifyWindowsExit(roots) : !groupAlive(child.pid);
  if (!stopped || !empty) return { ...exit, state: 'recovery-required' };
  if (failure && !signal.aborted) throw failure;
  return { ...exit, state: signal.aborted ? 'cancelled' : 'exited' };
}
