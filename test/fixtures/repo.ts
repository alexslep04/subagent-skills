import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export async function git(cwd: string, ...args: string[]) {
  return (await exec('git', args, { cwd, windowsHide: true })).stdout.trim();
}
export type WorkspaceFixture = Awaited<ReturnType<typeof repo>>;
export async function repo(unborn = false) {
  const dir = await mkdtemp(join(tmpdir(), 'orchestration fixture '));
  const root = join(dir, 'project');
  await mkdir(root);
  await git(root, 'init', '-b', 'main');
  await git(root, 'config', 'user.name', 'Test');
  await git(root, 'config', 'user.email', 'test@example.invalid');
  await git(root, 'config', 'commit.gpgSign', 'false');
  await git(root, 'config', 'core.hooksPath', join(dir, 'no-hooks'));
  if (!unborn) {
    await writeFile(join(root, 'base.txt'), 'baseline\n');
    await git(root, 'add', 'base.txt');
    await git(root, 'commit', '-m', 'baseline');
  }
  return { dir, root, cleanup: () => rm(dir, { recursive: true, force: true, maxRetries: 3 }) };
}
