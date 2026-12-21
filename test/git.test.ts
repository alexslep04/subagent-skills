import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { git, repo } from './fixtures/repo.ts';
import { checkpoint, inspect, openWorkspace } from '../src/git.ts';

async function fixture(t: TestContext) {
  const f = await repo();
  t.after(f.cleanup);
  return openWorkspace(f.root, 'first-run');
}

test('oversized diff never hides path violations or produces partial review input',async t=>{
  const ws=await fixture(t);
  await writeFile(join(ws.path,'huge.txt'),'x'.repeat(17*1024*1024));
  const summary=await inspect(ws,ws.baseline,false);
  assert.deepEqual(summary.paths,['huge.txt']);
  assert.equal(summary.diff,'');
  await assert.rejects(inspect(ws,ws.baseline),/16 MiB.*partial/);
});

test('rejects unborn or dirty sources and unsafe run names', async t => {
  const f = await repo(true);
  t.after(f.cleanup);
  await assert.rejects(openWorkspace(f.root, 'empty'), /commit/i);
  const g = await repo();
  t.after(g.cleanup);
  await assert.rejects(openWorkspace(g.root, '../bad'), /run/i);
  await writeFile(join(g.root, 'new'), 'dirty');
  await assert.rejects(openWorkspace(g.root, 'dirty'), /clean/i);
});

test('new files appear in review without staging; approved commit stays isolated', async t => {
  const ws = await fixture(t);
  await writeFile(join(ws.path, 'added file.txt'), 'new content\n');
  const snap = await inspect(ws, ws.baseline);
  assert.deepEqual(snap.paths, ['added file.txt']);
  assert.match(snap.diff, /\+new content/);
  assert.equal(await git(ws.path, 'diff','--cached','--name-only'), '');
  const commit = await checkpoint(ws, snap, ['added file.txt']);
  assert.notEqual(commit, ws.baseline);
  assert.equal(await git(ws.path, 'rev-parse', 'HEAD^{tree}'), snap.tree);
  assert.equal(await git(ws.path, 'status', '--porcelain'), '');
  assert.equal(await git(ws.root, 'rev-parse', 'HEAD'), ws.baseline);
  assert.equal(await git(ws.root, 'status', '--porcelain'), '');
});

test('worker commit is included in review and not duplicated', async t => {
  const ws = await fixture(t);
  await writeFile(join(ws.path, 'base.txt'), 'worker');
  await git(ws.path, 'commit', '-am', 'worker');
  const snap = await inspect(ws, ws.baseline);
  assert.match(snap.diff, /\+worker/);
  assert.equal(await checkpoint(ws, snap, ['base.txt']), snap.head);
  assert.equal(await git(ws.path, 'rev-list','--count',`${ws.baseline}..HEAD`), '1');
});

test('rejects drift, unrelated edits and switching away from the plan branch', async t => {
  const ws = await fixture(t);
  const file = join(ws.path, 'base.txt');
  await writeFile(file, 'first');
  const snap = await inspect(ws, ws.baseline);
  await assert.rejects(checkpoint(ws, snap, ['base']), /scope/i);
  await writeFile(file, 'manual');
  await assert.rejects(checkpoint(ws, snap, ['base.txt']), /changed/i);
  assert.equal(await readFile(file, 'utf8'), 'manual');
  assert.equal(await git(ws.path, 'rev-parse','HEAD'), ws.baseline);
  await git(ws.path, 'switch','-c','other');
  await assert.rejects(inspect(ws, ws.baseline), /branch/i);
});

test('never replaces a partially staged user edit', async t => {
  const ws = await fixture(t);
  await writeFile(join(ws.path, 'base.txt'), 'staged');
  await git(ws.path, 'add', 'base.txt');
  await writeFile(join(ws.path, 'base.txt'), 'different');
  const snap = await inspect(ws, ws.baseline);
  await assert.rejects(checkpoint(ws, snap, ['base.txt']), /staged/i);
  assert.equal(await git(ws.path, 'show', ':base.txt'), 'staged');
});
