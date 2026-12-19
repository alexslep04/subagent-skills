import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repo } from './fixtures/repo.ts';
import { resolvePlanContext } from '../src/plan-context.ts';
import { discoverChecks } from '../src/checks.ts';

test('roadmap resolves nested links, fragments, cycles and fixture paths, not remote or supporting commands',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const plans=join(f.root,'plans');
  await mkdir(plans);
  await mkdir(join(f.root,'specs'));
  const root=join(plans,'roadmap.md');
  await writeFile(root,'[A](a.md#first) [B](b.md) [C](c.md) [again](a.md)\n[design](../specs/design.md)\nswift test --package-path Packages/Core');
  await writeFile(join(plans,'a.md'),'# First\nUnique A detail\n[back](roadmap.md) [data](../sample.json)\nswift test');
  await writeFile(join(plans,'b.md'),'[C](c.md)\n[web](https://example.org/never.md)');
  await writeFile(join(plans,'c.md'),'[nested](extra.md#topic)');
  await writeFile(join(plans,'extra.md'),'# Topic\nNested detail');
  await writeFile(join(f.root,'sample.json'),'PRIVATE');
  await writeFile(join(f.root,'specs/design.md'),'Background only\nxcodebuild test -project App.xcodeproj -scheme App -destination "platform=iOS Simulator,name=iPhone 16"');
  const before=await resolvePlanContext(f.root,root);
  assert.deepEqual(await resolvePlanContext(f.root,root),before);
  assert.equal(before.source.split('Unique A detail').length,2);
  assert.match(before.source,/Nested detail/);
  assert.match(before.source,/Background only/);
  assert.doesNotMatch(before.source,/PRIVATE/);
  assert.match(before.inventory.join('\n'),/support.*specs\/design.md/i);
  assert.match(before.inventory.join('\n'),/path only.*sample.json/i);
  const checks=await discoverChecks(f.root,before.rootSource,{},before.implementations);
  assert.deepEqual(Object.keys(checks),['unit']);
  assert.equal(checks.unit?.argv.at(-1),'Packages/Core');
  await writeFile(join(plans,'extra.md'),'Changed');
  assert.notEqual((await resolvePlanContext(f.root,root)).source,before.source);
  await writeFile(join(plans,'c.md'),'No link');
  assert.doesNotMatch((await resolvePlanContext(f.root,root)).source,/plans\/extra.md/);
});

test('standalone, external and structured inputs retain exact source; links in code are inert',async t=>{
  const f=await repo(); t.after(f.cleanup);
  for(const [file,source] of [['plan.md','`[x](missing.md)`\n~~~md\n[x](missing.md)\n~~~'],['../private.md','[x](missing.md)'],['plan.json','{"text":"[x](missing.md)"}']] as const){
    const path=join(f.root,file);
    await writeFile(path,source);
    assert.equal((await resolvePlanContext(f.root,path)).source,source);
  }
});

test('links fail closed with origin and line for missing, escaped or symlinked documents',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const root=join(f.root,'root.md');
  await symlink(f.dir,join(f.root,'link'),'junction');
  for(const target of ['missing.md','../outside.md','%2e%2e/out.md','.git/config.md','link/secret.md','/private.md','file:///tmp/out.md']){
    await writeFile(root,'Heading\n[read]('+target+')');
    await assert.rejects(resolvePlanContext(f.root,root),/root.md:2.*\.md/i);
  }
});

test('linked sensitive names are rejected before reading and linked checks fill only missing IDs',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const root=join(f.root,'root.md');
  await writeFile(root,'[secret](credentials.md)');
  await writeFile(join(f.root,'credentials.md'),'private');
  await assert.rejects(resolvePlanContext(f.root,root),/unsafe/i);
  const commands=await discoverChecks(f.root,'node --test',{},['pytest','xcodebuild test -project App.xcodeproj -scheme App -destination "platform=iOS Simulator,name=iPhone 16"']);
  assert.equal(commands.unit?.executable,'node');
  assert.equal(commands.ios?.executable,'xcodebuild');
});

test('bounded context refuses oversized, deep and wide graphs',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const file=(i:number)=>join(f.root,i+'.md');
  for(let i=0;i<17;i++) await writeFile(file(i),'[next]('+(i+1)+'.md)');
  await assert.rejects(resolvePlanContext(f.root,file(0)),/depth/i);
  await writeFile(file(0),Array.from({length:16},(_,i)=>'[a]('+(i+1)+'.md)').join(' '));
  await assert.rejects(resolvePlanContext(f.root,file(0)),/count/i);
  await writeFile(file(0),'[a](1.md)');
  await writeFile(file(1),'x'.repeat(256*1024));
  await assert.rejects(resolvePlanContext(f.root,file(0)),/size/i);
});
