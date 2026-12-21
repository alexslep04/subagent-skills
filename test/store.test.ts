import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {createHash} from 'node:crypto';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { repo } from './fixtures/repo.ts';
import { openWorkspace } from '../src/git.ts';
import { initial } from '../src/loop.ts';
import { openStore, type RecordV2 } from '../src/store.ts';

async function fixture(t: TestContext) {
  const f = await repo();
  t.after(f.cleanup);
  const ws = await openWorkspace(f.root, 'fixture');
  const model = { id: 'stub', provider: 'fake' };
  const state=initial([{id:'a',instructions:'test'}],{worker:model,reviewer:model},2);
  const record:RecordV2={version:2,state,ws,phase:'paused',head:ws.baseline,tree:'tree'};
  const userDir = join(f.dir, 'private');
  const main = await openStore(userDir, f.root);
  const linked = await openStore(userDir, ws.path);
  return { main, linked, record, userDir };
}
test('linked worktrees share one lease and read-only status; stale leases cannot write or release', async t => {
  const { main, linked, record } = await fixture(t);
  const results = await Promise.allSettled([main.claim(), linked.claim()]);
  const winners = results.filter(x => x.status === 'fulfilled');
  assert.equal(winners.length, 1);
  const lease = winners[0]!.value;
  assert.equal(await linked.read(), null);
  await main.save(lease, record);
  assert.deepEqual(await linked.read(), JSON.parse(JSON.stringify(record)));
  await main.release(lease);
  const current = await linked.claim();
  await assert.rejects(main.save(lease, record), /owner/i);
  await assert.rejects(main.release(lease), /owner/i);
  await assert.rejects(main.claim(), /locked/i);
  await linked.release(current);
});

test('a real second process cannot acquire the lease until the owner exits', async t => {
  const { main, record, userDir } = await fixture(t);
  const script = `import { openStore } from '${new URL('../src/store.ts', import.meta.url).href}';
    const store = await openStore(process.argv[1],process.argv[2]);
    await store.claim();`;
  const claimElsewhere = () => promisify(execFile)(process.execPath, ['--experimental-strip-types','--input-type=module','-e',script,userDir,record.ws.path]);
  const lease = await main.claim();
  await assert.rejects(claimElsewhere(), /locked/i);
  await main.release(lease);
  await claimElsewhere(); // hard exit without release
  await main.release(await main.claim());
  await writeFile(join(main.dir,'owner.json'), 'unreadable');
  await assert.rejects(main.claim(), /owner/i);
});

test('partial replacement is ignored; damaged data only recovers as interrupted', async t => {
  const { main, record } = await fixture(t);
  const lease = await main.claim();
  await main.save(lease, record);
  await writeFile(join(main.dir,'current.json.tmp'), '{');
  assert.equal((await main.read())?.phase, 'paused');
  await main.save(lease, { ...record, phase: 'running', reason:'fixture:1' });
  assert.deepEqual((await main.read())?.reason, 'fixture:1');
  const current = join(main.dir,'current.json');
  await writeFile(current, (await readFile(current,'utf8')).replace('running','complete'));
  const recovered = await main.read();
  assert.equal(recovered?.phase, 'interrupted');
  assert.equal(recovered?.recovered, true);
  await writeFile(join(main.dir,'previous.json'), '{');
  await assert.rejects(main.read(), /corrupt/i);
  await main.release(lease);
});

test('legacy record stays intact with instructions to finish on previous version',async t=>{
  const {main}=await fixture(t);
  const record={version:1,state:{plan:{}}};
  const checksum=createHash('sha256').update(JSON.stringify(record)).digest('hex');
  const content=JSON.stringify({record,checksum});
  const path=join(main.dir,'current.json');
  await writeFile(path,content);
  await assert.rejects(main.read(),/prior extension/);
  assert.equal(await readFile(path,'utf8'),content);
});
