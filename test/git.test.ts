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

test('scoped content uses only nonempty regular Git blobs, not metadata, links or ignored output',async t=>{
  const {hasScopedContent}=await import('../src/git.ts');
  const ws=await fixture(t);
  await mkdir(join(ws.path,'code'));
  await writeFile(join(ws.path,'.gitignore'),'code/build/\n');
  await mkdir(join(ws.path,'code/build'));
  await writeFile(join(ws.path,'code/build/out'),'artifact');
  await writeFile(join(ws.path,'code/empty'),'');
  let snapshot=await inspect(ws,ws.baseline);
  assert.equal(await hasScopedContent(ws,snapshot.tree,['code/','.gitignore']),false);
  await writeFile(join(ws.path,'code/main.txt'),'implementation');
  snapshot=await inspect(ws,ws.baseline);
  assert.equal(await hasScopedContent(ws,snapshot.tree,['code/']),true);
  assert.equal(await hasScopedContent(ws,snapshot.tree,['code/main']),false);
});

test('oversized diff never hides path violations or produces partial review input',async t=>{
  const ws=await fixture(t);
  await writeFile(join(ws.path,'huge.txt'),'x'.repeat(17*1024*1024));
  const summary=await inspect(ws,ws.baseline,false);
  assert.deepEqual(summary.paths,['huge.txt']);
  assert.equal(summary.diff,'');
  await assert.rejects(inspect(ws,ws.baseline),/16 MiB.*reset/);
});

async function swiftPackage(t:TestContext) {
  const ws=await fixture(t);
  const dir=join(ws.path,'Packages/Core');
  const products=join(dir,'.build/out/Products');
  const bundle=join(products,'Debug-windows-x86_64/Core_CoreTests.bundle');
  await mkdir(bundle,{recursive:true});
  await writeFile(join(ws.path,'.gitignore'),'.build/\n');
  await writeFile(join(dir,'Package.swift'),'// swift-tools-version: 6.0');
  const file=join(dir,'Info.plist');
  const output=join(bundle,'Info.plist');
  const xml=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleDevelopmentRegion</key><string>en</string>
<key>CFBundleIdentifier</key><string>core.CoreTests.resources</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleName</key><string>Core_CoreTests</string>
<key>CFBundlePackageType</key><string>BNDL</string>
</dict></plist>`;
  return {ws,products,file,output,xml};
}

test('Swift test bundle duplicate does not change verification tree or enter the checkpoint',async t=>{
  const {ws,file,output,xml}=await swiftPackage(t);
  const before=await inspect(ws,ws.baseline);
  await writeFile(file,xml);
  await writeFile(output,xml);
  const after=await inspect(ws,ws.baseline);
  assert.equal(after.tree,before.tree);
  assert.deepEqual(after.generated,['Packages/Core/Info.plist']);
  assert.doesNotMatch(after.diff,/Info.plist/);
  const commit=await checkpoint(ws,after,['.gitignore','Packages/Core/Package.swift']);
  assert.equal(await git(ws.path,'ls-tree',commit,'--','Packages/Core/Info.plist'),'');
  assert.equal(await readFile(file,'utf8'),xml);
});

test('a verified duplicate under a platform scratch path is excluded',async t=>{
  const {ws,file,output,xml}=await swiftPackage(t);
  await writeFile(file,xml);
  await writeFile(output,xml);
  const build=join(ws.path,'Packages/Core/.build');
  await mkdir(join(build,'pi-'+process.platform));
  await rename(join(build,'out'),join(build,'pi-'+process.platform,'out'));
  assert.deepEqual((await inspect(ws,ws.baseline)).generated,['Packages/Core/Info.plist']);
});

test('plists without proof, app metadata, linked products and staged or tracked files stay in scope checks',async t=>{
  const {ws,file,output,products,xml}=await swiftPackage(t);
  const visible=async()=>assert.ok((await inspect(ws,ws.baseline)).paths.includes('Packages/Core/Info.plist'));
  await writeFile(file,xml);
  await visible();
  await writeFile(output,xml+' ');
  await visible();
  const app=xml.replace('BNDL','APPL');
  await writeFile(file,app);
  await writeFile(output,app);
  await visible();
  const custom=xml.replace('CFBundleDevelopmentRegion','CustomAppConfiguration');
  await writeFile(file,custom);
  await writeFile(output,custom);
  await visible();
  await writeFile(file,xml);
  await writeFile(output,xml);
  await rename(products,products+'-real');
  await symlink(products+'-real',products,'junction');
  await visible();
  await rename(products,products+'-link');
  await rename(products+'-real',products);
  await git(ws.path,'add','Packages/Core/Info.plist');
  await visible();
  await git(ws.path,'commit','-m','tracked metadata');
  await visible();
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
