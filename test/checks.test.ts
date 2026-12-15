import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repo } from './fixtures/repo.ts';
import { discoverChecks } from '../src/checks.ts';

test('sample plan discovers unit without parsing shell text or overriding manual checks',async t=>{
  const f=await repo(); t.after(f.cleanup);
  const source='Run the approved `unit` check (`node --test`).';
  assert.deepEqual(await discoverChecks(f.root,source,{}),{unit:{executable:'node',argv:['--test']}});
  assert.deepEqual(await discoverChecks(f.root,'Run `node --test && echo unexpected`',{}),{});
  const explicit={unit:{executable:'custom',argv:['test']}};
  assert.deepEqual(await discoverChecks(f.root,source,explicit),explicit);
});

test('project metadata proposes fixed runners, never raw package script bodies',async t=>{
  const f=await repo(); t.after(f.cleanup);
  await writeFile(join(f.root,'package.json'),JSON.stringify({scripts:{test:'some arbitrary script'}}));
  const checks=await discoverChecks(f.root,'Run unit tests',{});
  assert.ok(checks.unit);
  assert.doesNotMatch(JSON.stringify(checks),/arbitrary/);
  assert.deepEqual(await discoverChecks(f.root,'Use `pytest`',{}),{unit:{executable:'pytest',argv:[]}});
  await writeFile(join(f.root,'go.mod'),'module example');
  assert.deepEqual(await discoverChecks(f.root,'Run unit tests',{}),{});
  assert.deepEqual((await discoverChecks(f.root,'Use `go test ./...`',{})).unit?.argv,['test','./...']);
  assert.deepEqual((await discoverChecks(f.root,'Use `cargo test`',{})).unit?.argv,['test']);
});
