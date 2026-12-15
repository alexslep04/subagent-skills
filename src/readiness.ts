import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { cleanSource, git } from './git.ts';
import { clean } from './view.ts';

type UI = Pick<ExtensionCommandContext['ui'], 'confirm' | 'notify'>;
const missing = 'No Git repository. Run /orchestrate setup to initialize Git in this folder.';
const unborn = 'An initial commit is required for an isolated worktree. Run /orchestrate setup or commit manually.';
const dirty = 'A clean working tree is required. Run git status, then review and commit your changes or ignore private files before retrying.';

async function rootOf(cwd: string) {
  try { return await realpath((await git(cwd,['rev-parse','--show-toplevel'])).trimEnd()); }
  catch (e) {
    const error = e as NodeJS.ErrnoException & { stderr?: string };
    if (error.code === 'ENOENT') throw Error('Install Git and make sure it is on PATH.');
    if (!error.stderr?.startsWith('fatal: not a git repository (or any of the parent directories)')) {
      throw Error('Cannot inspect the Git worktree. Check git status and repository permissions.');
    }
    const metadata = await lstat(join(cwd,'.git')).catch(error=>{
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (metadata) throw Error('Existing Git metadata is unreadable. Inspect .git before retrying setup.');
    return null;
  }
}
async function readiness(root: string, planPath?: string) {
  const head = await git(root,['rev-parse','--verify','--quiet','HEAD^{commit}']).catch(e=>{
    if (e.code !== 1) throw e;
    return '';
  });
  if (!head) {
    await git(root,['symbolic-ref','HEAD']);
    if (await git(root,['for-each-ref','--count=1','--format=%(refname)'])) {
      throw Error('Existing repository without a current commit. Check out a committed branch first.');
    }
    return unborn;
  }
  return await cleanSource(root,planPath) ? undefined : dirty;
}
export async function requireReady(cwd: string, planPath?: string) {
  const root = await rootOf(cwd);
  const problem = root ? await readiness(root,planPath) : missing;
  if (problem) throw Error(problem);
}

export async function ensureGit(cwd: string, ui: UI, signal: AbortSignal) {
  let root = await rootOf(cwd);
  if (root) {
    const problem = await readiness(root);
    if (problem !== unborn) {
      if (problem) ui.notify(problem,'warning');
      return true;
    }
    if (await git(root,['ls-files','--stage'])) {
      ui.notify('Files are already staged. Review git diff --cached and make the initial commit manually.','warning');
      return true;
    }
  }
  const title = root ? 'Create an empty initial commit?' : 'Initialize Git and create an empty initial commit?';
  if (!await ui.confirm(title,`${clean(root ?? cwd)}\nNo files will be included. The worker starts in an empty worktree. Git hooks may run. Nothing will be pushed.`,{signal})) {
    ui.notify(root ? unborn : missing);
    return !!root;
  }
  signal.throwIfAborted();
  if (!root) {
    if (await rootOf(cwd)) throw Error('Repository changed. Retry setup.');
    await git(cwd,['init']);
    root = await rootOf(cwd);
    if (!root) throw Error(missing);
  }
  if (await readiness(root) !== unborn || await git(root,['ls-files','--stage'])) {
    throw Error('Staging or history changed. Review git status and retry setup.');
  }
  // An isolated index prevents even concurrent staging from entering this commit.
  const dir = await mkdtemp(join(tmpdir(),'orchestrate-baseline-'));
  const index = join(dir,'index');
  try {
    await git(root,['read-tree','--empty'],index);
    const tree = await git(root,['write-tree'],index);
    signal.throwIfAborted();
    await git(root,['commit','--allow-empty','-m','Initial project baseline'],index);
    if (await git(root,['rev-parse','HEAD^{tree}']) !== tree) throw Error('Commit changed');
  } catch {
    throw Error('Could not verify the empty initial commit. Inspect git status, Git identity and hooks.');
  } finally { await rm(dir,{recursive:true,force:true}); }
  ui.notify('Created empty local commit. No project files included.');
  if (await readiness(root)) ui.notify(dirty,'warning');
  return true;
}
