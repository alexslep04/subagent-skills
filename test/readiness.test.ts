import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, repo } from './fixtures/repo.ts';
import { ensureGit, requireReady } from '../src/readiness.ts';
import { openWorkspace } from '../src/git.ts';

const signal = new AbortController().signal;
function dialogs(approve = true) {
  const messages: string[] = [];
  return { messages,
    notify: (s:string) => { messages.push(s); },
    confirm: async (title:string, body:string) => { messages.push(title, body); return approve; },
    select: async () => { throw Error('Unexpected file picker'); },
  };
}

test('plain folder: one consent for init and empty commit, decline leaves it untouched', async t => {
  const f = await repo(); t.after(f.cleanup);
  const cwd = join(f.dir,'empty'); await mkdir(cwd);
  await assert.rejects(requireReady(cwd), /orchestrate setup/);
  assert.equal(await ensureGit(cwd, dialogs(false), signal),false);
  await assert.rejects(git(cwd,'status'));
  // A genuinely new repo has no local identity. Do not depend on global developer settings.
  const prior = process.env;
  process.env = { ...prior, GIT_AUTHOR_NAME:'Test', GIT_COMMITTER_NAME:'Test',
    GIT_AUTHOR_EMAIL:'test@example.invalid', GIT_COMMITTER_EMAIL:'test@example.invalid',
    GIT_CONFIG_GLOBAL:join(f.dir,'unused.gitconfig') };
  t.after(()=>{ process.env = prior; });
  let prompts = 0;
  await ensureGit(cwd,{...dialogs(),confirm:async()=>{
    prompts++;
    return true;
  }},signal);
  assert.equal(prompts,1);
  assert.equal(await git(cwd,'ls-tree','HEAD'),'');
});

test('empty commit leaves plan and Pi files untracked and outside the execution worktree', async t => {
  const f = await repo(true); t.after(f.cleanup);
  await mkdir(join(f.root,'.pi','git'),{recursive:true});
  const plan = join(f.root,'plan.md');
  for (const name of ['plan.md','.pi/settings.json','.pi/git/.gitignore']) await writeFile(join(f.root,name),'original');
  await ensureGit(f.root,dialogs(),signal);
  assert.equal(await git(f.root,'ls-tree','HEAD'),'');
  assert.equal(await readFile(plan,'utf8'),'original');
  await requireReady(f.root,plan);
  const ws = await openWorkspace(f.root,'empty',undefined,plan);
  await assert.rejects(readFile(join(ws.path,'plan.md')),{code:'ENOENT'});
  const next = dialogs(); await ensureGit(f.root,next,signal);
  assert.deepEqual(next.messages,[]);
  await writeFile(join(f.root,'source.js'),'data');
  await assert.rejects(requireReady(f.root,plan),/git status/i);
  await assert.rejects(openWorkspace(f.root,'dirty',undefined,plan),/clean/i);
  await git(f.root,'add','source.js');
  await assert.rejects(requireReady(f.root,plan),/git status/i);
  await git(f.root,'commit','-m','source');
  await assert.rejects(requireReady(f.root,plan),/git status/i);
});

test('decline, concurrent staging and pre-existing staging never commit user work', async t => {
  const f = await repo(true); t.after(f.cleanup);
  await writeFile(join(f.root,'plan.md'),'original');
  await ensureGit(f.root,dialogs(false),signal);
  await assert.rejects(git(f.root,'rev-parse','--verify','HEAD'));
  await assert.rejects(ensureGit(f.root,{...dialogs(),confirm:async()=>{
    await git(f.root,'add','plan.md'); return true;
  }},signal),/changed/i);
  const staged = dialogs(); await ensureGit(f.root,staged,signal);
  assert.match(staged.messages.join(' '),/staged/i);
  assert.equal(await git(f.root,'show',':plan.md'),'original');
  await assert.rejects(git(f.root,'rev-parse','--verify','HEAD'));
});

const pin = (digit: string) => `git:github.com/alexslep04/subagent-skills@${digit.repeat(40)}`;
const settings = (digit: string) => JSON.stringify({packages:[pin(digit),'npm:other@1'],enabledModels:['local']},null,2)+'\n';
async function pinnedProject() {
  const f = await repo();
  const file = join(f.root,'.pi','settings.json');
  await mkdir(join(f.root,'.pi'));
  await writeFile(file,settings('a'));
  await git(f.root,'add','.pi/settings.json');
  await git(f.root,'commit','-m','Pin extension');
  return {...f,file};
}

for (const stage of ['unstaged','staged','both']) test(`only the extension pin changed (${stage}): setup, validation and isolated launch preserve it`,async t=>{
  const f=await pinnedProject(); t.after(f.cleanup);
  if (stage !== 'unstaged') {
    await writeFile(f.file,settings('b'));
    await git(f.root,'add','.pi/settings.json');
  }
  if (stage !== 'staged') await writeFile(f.file,settings('c').replaceAll('\n','\r\n'));
  const index=await git(f.root,'write-tree');
  const original=await readFile(f.file,'utf8');
  const ui=dialogs(); await ensureGit(f.root,ui,signal);
  assert.deepEqual(ui.messages,[]);
  await requireReady(f.root);
  const ws=await openWorkspace(f.root,'pinned');
  assert.equal(await git(ws.path,'show','HEAD:.pi/settings.json'),settings('a').trim());
  assert.equal(await git(f.root,'write-tree'),index);
  assert.equal(await readFile(f.file,'utf8'),original);
});

test('pin exception rejects unrelated changes in either layer, malformed settings and other dirty files',async t=>{
  const f=await pinnedProject(); t.after(f.cleanup);
  const changed=settings('b');
  for (const raw of [changed.replace('local','cloud'),changed.replace('other@1','other@2'),
    changed.replace(pin('b'),'git:github.com/alexslep04/subagent-skills@main'),changed.replace('alexslep04','other'),
    changed.slice(0,-2),settings('a').replace('  ', '    ')]) {
    await writeFile(f.file,raw);
    await assert.rejects(requireReady(f.root),/git status/i);
  }
  await writeFile(f.file,changed.replace('local','cloud'));
  await git(f.root,'add','.pi/settings.json');
  await writeFile(f.file,changed);
  await assert.rejects(requireReady(f.root),/git status/i);
  await git(f.root,'add','.pi/settings.json');
  await writeFile(f.file,changed.replace('local','cloud'));
  await assert.rejects(requireReady(f.root),/git status/i);
  await writeFile(f.file,changed);
  await writeFile(join(f.root,'base.txt'),'changed');
  await assert.rejects(requireReady(f.root),/git status/i);
  await assert.rejects(openWorkspace(f.root,'blocked'),/clean/i);
});

test('an object package pin is allowed but package filters and file mode changes are not',async t=>{
  const f=await pinnedProject(); t.after(f.cleanup);
  const objectSettings = (digit:string,autoload=true) => JSON.stringify({packages:[{source:pin(digit),autoload}]});
  await writeFile(f.file,objectSettings('a'));
  await git(f.root,'commit','-am','Use package options');
  await writeFile(f.file,objectSettings('b'));
  await requireReady(f.root);
  await writeFile(f.file,objectSettings('b',false));
  await assert.rejects(requireReady(f.root),/git status/i);
  await writeFile(f.file,objectSettings('b'));
  await git(f.root,'add','--chmod=+x','.pi/settings.json');
  await assert.rejects(requireReady(f.root),/git status/i);
});

test('broken Git metadata never triggers initialization',async t=>{
  const f = await repo(); t.after(f.cleanup);
  const dir=join(f.dir,'broken'); await mkdir(dir); await writeFile(join(dir,'.git'),'broken');
  const ui = dialogs(); await assert.rejects(ensureGit(dir,ui,signal));
  assert.deepEqual(ui.messages,[]);
  const empty = join(f.dir,'damaged'); await mkdir(join(empty,'.git'),{recursive:true});
  await assert.rejects(ensureGit(empty,ui,signal),/metadata/i);
  assert.deepEqual(ui.messages,[]);
});

test('orphan branch in an established project cannot create another baseline',async t=>{
  const f = await repo(); t.after(f.cleanup);
  await git(f.root,'switch','--orphan','other');
  const ui = dialogs();
  await assert.rejects(ensureGit(f.root,ui,signal),/committed branch/);
  assert.deepEqual(ui.messages,[]);
});
