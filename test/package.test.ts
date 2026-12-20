import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

test('npm package exposes only the documented Pi extension, runtime and operating guide', async t => {
  const cwd = await mkdtemp(join(tmpdir(),'orchestrate package '));
  t.after(() => rm(cwd,{force:true,recursive:true}));
  for (const path of ['package.json','README.md','docs','src','extensions']) {
    await cp(path,join(cwd,path),{recursive:true});
  }
  for (const dir of ['test','skills','.pi','.superpowers']) {
    await mkdir(join(cwd,dir));
    await writeFile(join(cwd,dir,'private.txt'),'not for distribution');
  }
  const args = ['pack','--dry-run','--json','--ignore-scripts'];
  const npm = process.env.npm_execpath;
  const {stdout} = await promisify(execFile)(npm ? process.execPath : process.platform === 'win32' ? 'cmd.exe' : 'npm',
    npm ? [npm,...args] : process.platform === 'win32' ? ['/d','/c','npm',...args] : args, {cwd});
  const files = JSON.parse(stdout)[0].files.map((f:{path:string}) => f.path) as string[];
  for (const path of ['extensions/orchestrate.ts','src/prepare.ts','src/host.ts','README.md','docs/acceptance.md']) {
    assert.ok(files.includes(path),`missing ${path}`);
  }
  assert.deepEqual(files.filter(p=>! /^(?:extensions\/orchestrate\.ts|src\/[\w-]+\.ts|README\.md|package\.json|docs\/acceptance\.md)$/.test(p)),[]);
  const manifest = JSON.parse(await readFile(join(cwd,'package.json'),'utf8'));
  assert.deepEqual(manifest.pi,{extensions:['./extensions/orchestrate.ts']});
  assert.ok(!manifest.private && manifest.keywords.includes('pi-package'));
  const readme = await readFile(join(cwd,'README.md'),'utf8');
  for (const action of ['setup','validate','start','status','pause','resume','reset']) assert.ok(readme.includes(`/orchestrate ${action}`));
  assert.match(readme,/pi install git:github.com\/alexslep04\/subagent-skills@/);
});
