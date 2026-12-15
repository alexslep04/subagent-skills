import { createHash } from 'node:crypto';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { git } from './git.ts';
import { clean } from './view.ts';

type UI = Pick<ExtensionCommandContext['ui'], 'select' | 'confirm' | 'notify'>;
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
    // A damaged .git directory can produce the same diagnostic as a new folder.
    const metadata = await lstat(join(cwd,'.git')).catch(error=>{
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (metadata) throw Error('Existing Git metadata is unreadable. Inspect .git before retrying setup.');
    return null;
  }
}
async function readiness(root: string) {
  const head = await git(root,['rev-parse','--verify','--quiet','HEAD^{commit}']).catch(e=>{
    if (e.code !== 1) throw e;
    return '';
  });
  if (!head) {
    // Only a truly new repository qualifies, not an orphan branch or broken HEAD.
    await git(root,['symbolic-ref','HEAD']);
    if (await git(root,['for-each-ref','--count=1','--format=%(refname)'])) {
      throw Error('Existing repository without a current commit. Check out a committed branch first.');
    }
    return unborn;
  }
  return (await git(root,['status','--porcelain','--untracked-files=all'])) ? dirty : undefined;
}
export async function requireReady(cwd: string) {
  const root = await rootOf(cwd);
  const problem = root ? await readiness(root) : missing;
  if (problem) throw Error(problem);
}

async function fingerprint(root: string, paths: string[]) {
  const hash = createHash('sha256');
  for (const path of paths) {
    const file = join(root,path);
    const stat = await lstat(file);
    if (!stat.isFile()) throw Error('Only regular files can be selected. Handle links and nested repositories manually.');
    hash.update(JSON.stringify([path,stat.mode,stat.size]));
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  }
  return hash.digest('hex');
}

async function initialCommit(root: string, ui: UI, signal: AbortSignal) {
  if (await git(root,['ls-files','--stage'])) {
    ui.notify('Files are already staged. Review git diff --cached and make the initial commit manually.','warning');
    return;
  }
  const files = (await git(root,['ls-files','--others','--exclude-standard','-z'])).split('\0').filter(Boolean);
  const selected = new Set<string>();
  if (files.length) {
    const review = 'Review selected files';
    const manual = 'Handle the initial commit manually';
    while (true) {
      const labels = files.map((f,i)=>`${i+1}. ${selected.has(f) ? '[x]' : '[ ]'} ${clean(f)}`);
      const choice = await ui.select(`Initial commit in ${clean(root)} · toggle files (exclude secrets)`,
        [manual,...(selected.size ? [review] : []),...labels],{signal});
      if (!choice || choice === manual) { ui.notify(unborn); return; }
      if (choice === review && selected.size) break;
      const path = files[labels.indexOf(choice)];
      if (!path) return;
      if (selected.has(path)) selected.delete(path); else selected.add(path);
    }
  }
  const paths = [...selected];
  const before = await fingerprint(root,paths);
  const summary = paths.length ? paths.map(p=>clean(JSON.stringify(p))).join('\n') : 'Empty commit (no files)';
  if (!await ui.confirm('Create initial local commit?', `${clean(root)}\n${summary}\n\nReview for secrets. Git hooks may run. Nothing will be pushed.`,{signal})) {
    ui.notify(unborn); return;
  }
  signal.throwIfAborted();
  if (await readiness(root) !== unborn || await git(root,['ls-files','--stage']) || before !== await fingerprint(root,paths)) {
    throw Error('Files, staging or history changed. Review git status and retry setup.');
  }
  const dir = await mkdtemp(join(tmpdir(),'orchestrate-baseline-'));
  const index = join(dir,'index');
  try {
    // Commit only the approved snapshot, never unrelated staging from a second terminal.
    await git(root,['read-tree','--empty'],index);
    if (paths.length) await git(root,['add','--',...paths],index);
    const tree = (await git(root,['write-tree'],index)).trim();
    const staged = (await git(root,['ls-files','-z'],index)).split('\0').filter(Boolean);
    if (staged.length !== paths.length || staged.some(p=>!selected.has(p)) || before !== await fingerprint(root,paths) ||
        await readiness(root) !== unborn || await git(root,['ls-files','--stage'])) throw Error('Selection changed');
    signal.throwIfAborted();
    if (paths.length) await git(root,['add','--',...paths]);
    if ((await git(root,['write-tree'])).trim() !== tree) throw Error('Staged files changed');
    await git(root,['commit','--allow-empty','-m','Initial project baseline'],index);
    if ((await git(root,['rev-parse','HEAD^{tree}'])).trim() !== tree) throw Error('Commit changed');
  } catch {
    throw Error('Could not verify the initial commit. Inspect git status, Git identity and hooks. Selected files may be staged; no changes were discarded.');
  } finally { await rm(dir,{recursive:true,force:true}); }
  ui.notify('Created initial local commit.');
  if (await readiness(root)) ui.notify(dirty,'warning');
}

export async function ensureGit(cwd: string, ui: UI, signal: AbortSignal) {
  let root = await rootOf(cwd);
  if (!root) {
    if (!await ui.confirm('Initialize Git?',`Create a local Git repository in ${clean(cwd)}? No files will be staged.`,{signal})) {
      ui.notify(missing); return false;
    }
    signal.throwIfAborted();
    if (await rootOf(cwd)) throw Error('Repository changed. Retry setup.');
    await git(cwd,['init']);
    root = await rootOf(cwd);
    if (!root) throw Error(missing);
  }
  const problem = await readiness(root);
  if (problem === unborn) await initialCommit(root,ui,signal);
  else if (problem) ui.notify(problem,'warning');
  signal.throwIfAborted();
  return true;
}
