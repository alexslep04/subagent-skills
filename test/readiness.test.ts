import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, repo } from './fixtures/repo.ts';
import { ensureGit, requireReady } from '../src/readiness.ts';

const signal = new AbortController().signal;
function dialogs(files: string[] = [], approve = true) {
  const list = [...files];
  const messages: string[] = [];
  return { messages,
    notify: (s:string) => { messages.push(s); },
    confirm: async (title:string, body:string) => { messages.push(title, body); return approve; },
    select: async (_title:string, choices:string[]) => {
      messages.push(...choices);
      const file = list.shift();
      const choice = choices.find(c=>file ? c.endsWith(` ${file}`) : c.startsWith('Review'));
      assert.ok(choice); return choice;
    },
  };
}

test('plain folder: validation never initializes, setup needs separate consent for init and commit', async t => {
  const f = await repo(); t.after(f.cleanup);
  const cwd = join(f.dir,'empty'); await mkdir(cwd);
  await assert.rejects(requireReady(cwd), /orchestrate setup/);
  assert.equal(await ensureGit(cwd, dialogs([],false), signal),false);
  await assert.rejects(git(cwd,'status'));
  let prompts = 0;
  await ensureGit(cwd,{...dialogs(),confirm:async()=>++prompts === 1},signal);
  assert.equal(prompts,2);
  await assert.rejects(git(cwd,'rev-parse','--verify','HEAD'));
});

test('explicit empty commit in an empty repository; clean repo setup never prompts again', async t => {
  const f = await repo(true); t.after(f.cleanup);
  await ensureGit(f.root,dialogs(),signal);
  await requireReady(f.root);
  const next = dialogs(); await ensureGit(f.root,next,signal);
  assert.deepEqual(next.messages,[]);
  assert.equal(await git(f.root,'rev-list','--count','HEAD'),'1');
});

test('only selected literal paths are committed; ignores and leftovers are respected', async t => {
  const f = await repo(true); t.after(f.cleanup);
  for (const name of ['plan [1].md','plan 1.md','.env','.gitignore','ignored']) {
    await writeFile(join(f.root,name),name === '.gitignore' ? 'ignored\n' : 'content');
  }
  const ui = dialogs(['plan [1].md','.gitignore']);
  await ensureGit(f.root,ui,signal);
  assert.equal(await git(f.root,'ls-tree','--name-only','HEAD'),'.gitignore\nplan [1].md');
  assert.ok(!ui.messages.some(m=>m.endsWith(' ignored')));
  assert.match(ui.messages.join(' '),/clean/i);
  await assert.rejects(requireReady(f.root),/git status/i);
  const dirty = dialogs(); await ensureGit(f.root,dirty,signal);
  assert.match(dirty.messages.join(' '),/git status/i);
  assert.equal(await git(f.root,'rev-list','--count','HEAD'),'1');
});

test('decline, changed content and pre-existing staging cannot make a first commit', async t => {
  const f = await repo(true); t.after(f.cleanup);
  const file = join(f.root,'plan.md'); await writeFile(file,'original');
  await ensureGit(f.root,dialogs(['plan.md'],false),signal);
  assert.equal(await git(f.root,'diff','--cached','--name-only'),'');
  await assert.rejects(ensureGit(f.root,{...dialogs(['plan.md']),confirm:async()=>{
    await writeFile(file,'different'); return true;
  }},signal),/changed/i);
  assert.equal(await git(f.root,'diff','--cached','--name-only'),'');
  await git(f.root,'add','plan.md');
  const staged = dialogs(); await ensureGit(f.root,staged,signal);
  assert.match(staged.messages.join(' '),/staged/i);
  assert.equal(await git(f.root,'show',':plan.md'),'different');
  await assert.rejects(git(f.root,'rev-parse','--verify','HEAD'));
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
