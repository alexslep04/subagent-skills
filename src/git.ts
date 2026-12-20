import { swiftTestDuplicate } from './swift-artifact.ts';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export type Workspace = { root: string; path: string; branch: string; baseline: string };
export type Snapshot = { base: string; head: string; headTree: string; parents: string[]; tree: string; paths: string[]; generated?: string[]; diff: string };

export async function git(cwd: string, args: string[], index?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' };
  for (const name of ['GIT_DIR','GIT_WORK_TREE','GIT_COMMON_DIR','GIT_INDEX_FILE','GIT_PREFIX']) delete env[name];
  if (index) env.GIT_INDEX_FILE = index;
  const result = await exec('git', ['--literal-pathspecs', ...args], {
    cwd, env, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout;
}
async function rev(path: string, ref: string) {
  return (await git(path, ['rev-parse', '--verify', '--end-of-options', ref])).trim();
}
export async function commonDirectory(root: string) {
  return realpath((await git(root, ['rev-parse','--path-format=absolute','--git-common-dir'])).trim());
}
export async function startingPoint(root: string) {
  const head = await rev(root, 'HEAD^{commit}').catch(() => { throw Error('A committed baseline is required'); });
  return { head, tree: await rev(root, `${head}^{tree}`) };
}
const extensionPin = /^git:github\.com\/alexslep04\/subagent-skills@[a-f0-9]{40}$/i;
function pinnedSettings(text: string) {
  const packages: unknown = JSON.parse(text)?.packages;
  if (!Array.isArray(packages)) return;
  const pins = packages.map(p => typeof p === 'string' ? p : p?.source)
    .filter((p): p is string => typeof p === 'string' && extensionPin.test(p));
  if (pins.length !== 1) return;
  const pin = pins[0]!;
  // Only mask the hash in a unique package entry. Keep every other byte except CRLF.
  const parts = text.replaceAll('\r\n','\n').split(JSON.stringify(pin));
  if (parts.length !== 2) return;
  return { pin, template: parts.join(JSON.stringify(pin.slice(0,-40))) };
}

async function onlyPinChanged(root: string) {
  const file = '.pi/settings.json';
  try {
    const [head,index,working] = await Promise.all([
      git(root,['cat-file','blob',`HEAD:${file}`]), git(root,['cat-file','blob',`:${file}`]),
      readFile(join(root,file),'utf8'),
    ]);
    const baseline = pinnedSettings(head);
    if (!baseline) return false;
    const versions = [pinnedSettings(index),pinnedSettings(working)];
    return versions.every(v => v?.template === baseline.template) && versions.some(v => v?.pin !== baseline.pin);
  } catch { return false; }
}

// Only a single empty root commit can run without carrying project files into the worker.
// Before the file picker opens, allow potential plans; recheck the exact choice before use.
export async function cleanSource(root: string, planPath?: string) {
  const status = await git(root,['status','--porcelain=v2','-z','--untracked-files=all']);
  if (!status) return true;
  // Exactly one ordinary modification, with regular file mode unchanged in all three trees.
  if (/^1 (?:M\.|\.M|MM) N\.\.\. 100644 100644 100644 [a-f0-9]+ [a-f0-9]+ \.pi\/settings\.json\0$/.test(status)) {
    return onlyPinChanged(root);
  }
  if ((await git(root,['log','-1','--format=%P'])).trim() || await git(root,['ls-tree','HEAD'])) return false;
  const plan = planPath && relative(root,planPath).split(sep).join('/');
  return status.split('\0').filter(Boolean).every(entry => {
    if (!entry.startsWith('? ')) return false;
    const path = entry.slice(2);
    return path === '.pi/settings.json' || path === '.pi/git/.gitignore' ||
      (/\.(md|json)$/i.test(path) && (plan === undefined ? /plan/i.test(path) : path === plan));
  });
}
export async function openWorkspace(root: string, runId: string, expectedHead?: string, planPath?: string): Promise<Workspace> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(runId)) throw Error('Invalid run ID');
  root = await realpath((await git(root, ['rev-parse','--show-toplevel'])).trim());
  const { head: baseline } = await startingPoint(root);
  if (expectedHead && baseline !== expectedHead) throw Error('Branch changed after approval');
  if (!await cleanSource(root,planPath)) throw Error('A clean source is required');
  const branch = `orchestrate/${runId}`;
  const path = join(dirname(root), `${basename(root)}-orchestrate-${runId}`);
  await git(root, ['worktree','add','-b',branch,path,baseline]);
  return { root, path, branch, baseline };
}

export function inScope(path: string, scope: string[]) {
  return scope.some(entry => entry !== '' && (entry === path || path.startsWith(entry.replace(/\/$/, '') + '/')));
}

// A clean diff is ambiguous. Look at the exact Git tree, never ignored files,
// directories, gitlinks, symlinks or worker claims. This is only a candidate
// for inspection: verification and an independent reviewer still decide.
export async function hasScopedContent(ws:Workspace,tree:string,scope:string[]) {
  if (!scope.length || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree)) return false;
  const entries=await git(ws.path,['ls-tree','-r','-l','-z',tree,'--',...scope.map(p=>p.replace(/\/$/,''))]);
  return entries.split('\0').some(entry=>{
    if (!/^100(?:644|755) blob [a-f0-9]+ +[1-9]\d*\t/.test(entry)) return false;
    const file=entry.slice(entry.indexOf('\t')+1);
    return inScope(file,scope) && !/(?:^|\/)\.(?:gitignore|gitkeep|gitattributes)$/.test(file);
  });
}

export async function changedPaths(ws: Workspace, oldTree: string, newTree: string): Promise<string[]> {
  if (![oldTree, newTree].every(id => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id))) throw Error('Invalid snapshot ID');
  const names = await git(ws.path, ['diff','--no-renames','--no-ext-diff','--no-textconv','--name-only','-z',oldTree,newTree,'--']);
  return names.split('\0').filter(Boolean);
}

export class DiffLimitError extends Error {
  constructor() { super('Git diff exceeds 16 MiB. No partial review. Inspect generated output with /orchestrate reset.'); }
}
export async function reviewDiff(ws:Workspace, {base,tree}:Pick<Snapshot,'base'|'tree'>) {
  try {
    return await git(ws.path,['diff','--no-renames','--no-ext-diff','--no-textconv','--binary',base,tree,'--']);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new DiffLimitError();
    throw error;
  }
}

export async function inspect(ws: Workspace, base: string, includeDiff=true): Promise<Snapshot> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw Error('Invalid Git baseline');
  const path = ws.path;
  const [branch, head, source, linked] = await Promise.all([
    git(path, ['branch','--show-current']), rev(path, 'HEAD'), commonDirectory(ws.root), commonDirectory(path),
  ]);
  if (branch.trim() !== ws.branch || source !== linked) throw Error('Workspace or branch changed');
  await git(path, ['merge-base','--is-ancestor',base,head]);
  const dir = await mkdtemp(join(tmpdir(), 'orchestrate-index-'));
  const index = join(dir, 'index');
  try {
    await git(path, ['read-tree',head], index);
    await git(path, ['add','--all','--','.'], index);
    let tree = (await git(path, ['write-tree'], index)).trim();
    const paths = await changedPaths(ws, base, tree);
    const generated:string[] = [];
    for (const name of paths) {
      if (!name.endsWith('Info.plist') || !await swiftTestDuplicate(path,name)) continue;
      // Check the real index and both committed trees. Only edit our temporary index.
      if (await git(path,['ls-files','--cached','--',name]) ||
          await git(path,['ls-tree',head,'--',name]) ||
          (base!==head && await git(path,['ls-tree',base,'--',name]))) continue;
      generated.push(name);
    }
    if (generated.length) {
      await git(path,['update-index','--force-remove','--',...generated],index);
      tree = (await git(path,['write-tree'],index)).trim();
    }
    const [diff, meta] = await Promise.all([
      includeDiff ? reviewDiff(ws,{base,tree}) : '',
      git(path, ['log','-1','--format=%T %P',head]),
    ]);
    const [headTree, ...parents] = meta.trim().split(' ');
    return { base, head, headTree: headTree!, parents, tree, paths:paths.filter(p=>!generated.includes(p)), generated, diff };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function checkpoint(ws: Workspace, approved: Snapshot, scope: string[]): Promise<string> {
  const { head, tree, paths } = await inspect(ws, approved.base,false);
  if (head !== approved.head || tree !== approved.tree) throw Error('Reviewed snapshot changed');
  if (!paths.every(path => inScope(path, scope))) throw Error('Change outside approved scope');
  const headTree = await rev(ws.path, 'HEAD^{tree}');
  const staged = (await git(ws.path, ['write-tree'])).trim();
  if (staged !== headTree && staged !== tree) throw Error('Unreviewed staged content');
  if (headTree === tree) return head;
  const changed = (await git(ws.path, ['diff','--no-renames','--name-only','-z',head,tree,'--'])).split('\0').filter(Boolean);
  if (!changed.every(path => inScope(path, scope))) throw Error('Unapproved scope relative to worker commit');
  await git(ws.path, ['add','--all','--',...changed]);
  if ((await git(ws.path, ['write-tree'])).trim() !== tree || await rev(ws.path, 'HEAD') !== head) {
    throw Error('Snapshot changed during staging');
  }
  await git(ws.path, ['commit','-m',`Checkpoint ${ws.branch} ${tree.slice(0,12)}`]);
  const commit = await rev(ws.path, 'HEAD');
  if (await rev(ws.path, `${commit}^{tree}`) !== tree || await rev(ws.path, `${commit}^`) !== head) {
    throw Error('Checkpoint changed; recovery required');
  }
  return commit;
}
