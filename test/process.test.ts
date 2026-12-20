import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, type Job } from '../src/pi.ts';
import { runProcess, verifyWindowsExit } from '../src/process.ts';

test('Windows cleanup rechecks transient survivors and tracks every observed descendant', async () => {
  let calls = 0;
  assert.equal(await verifyWindowsExit(new Set([10]), async roots => {
    if (++calls === 1) return new Set([11]);
    assert.ok(roots.has(10) && roots.has(11));
    return new Set();
  }),true);
  assert.equal(calls,2);
  assert.equal(await verifyWindowsExit(new Set([10]),async () => new Set([11])),false);
  assert.equal(await verifyWindowsExit(new Set([10]),async () => { throw Error('CIM unavailable'); }),false);
});

const script = fileURLToPath(new URL('./fixtures/child.mjs', import.meta.url));
async function fixture(t: TestContext): Promise<Job> {
  const cwd = await mkdtemp(join(tmpdir(), 'pi & test '));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return {
    entrypoint: script, cwd, prompt: 'review this & do not interpret $HOME',
    key: { runId: 'r', taskId: 'A', attemptId: '1', stage: 'review', snapshot: 'abc' },
    model: { provider: 'local', id: 'test:7b', thinking: 'medium' },
    extensions: [join(cwd, 'trusted provider.ts')], skills: [join(cwd, 'approved.md')],
    workerTools: ['read','edit','write','bash'],
  };
}
const signal = () => AbortSignal.timeout(15000);

test('passes task by stdin, restricts review tools and opts into only approved resources', async t => {
  const job = await fixture(t);
  assert.deepEqual(await launch(job, signal(), {}), { key: job.key, decision: 'approved' });
  const request = JSON.parse(await readFile(join(job.cwd, 'request.json'), 'utf8'));
  const args: string[] = request.args;
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  for (const flag of ['--no-mcp','--no-session','--no-extensions','--no-context-files','--no-skills','--no-approve','--no-prompt-templates']) assert.ok(args.includes(flag));
  assert.deepEqual(value('--tools')?.split(',').sort(), ['approve_task','find','grep','ls','read','report_blocker','request_changes','request_evidence']);
  assert.doesNotMatch(request.input,/Return one JSON|attemptId|response contract/);
  assert.equal(value('--provider'), 'local');
  assert.equal(value('--model'), 'test:7b');
  assert.equal(value('--thinking'), 'medium');
  assert.equal(value('--mode'), 'json');
  assert.equal(value('--extension'), job.extensions[0]);
  assert.equal(value('--skill'), job.skills[0]);
  assert.ok(request.input.includes(job.prompt));
  assert.ok(!args.includes(job.prompt));
});
test('missing provider or fuzzy match never receives a prompt', async t => {
  const job = await fixture(t);
  await assert.rejects(launch({ ...job, extensions: [] }, signal(), {}), /model/i);
  await assert.rejects(launch({ ...job, model: { ...job.model, id: 'test' } }, signal(), {}), /model/i);
  await assert.rejects(readFile(join(job.cwd, 'request.json')), { code: 'ENOENT' });
});
for (const prompt of ['nonzero','different']) test(`rejects valid approval from ${prompt} exit or model`, async t => {
  await assert.rejects(launch({ ...await fixture(t), prompt }, signal(), {}), prompt === 'nonzero' ? /exit/i : /model/i);
});
test('pre-cancelled request does not spawn; missing executable fails', async () => {
  const spec = { executable: join(tmpdir(), 'no-such-program.exe'), argv: [], cwd: tmpdir() };
  await assert.rejects(runProcess(spec, AbortSignal.abort(), {}), { name: 'AbortError' });
  await assert.rejects(runProcess(spec, signal(), {}), { code: 'ENOENT' });
});

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
}
for (const orphan of [false, true]) test(orphan ? 'surviving descendant requires recovery' : 'cancel stops child and grandchild', async t => {
  const controller = new AbortController();
  let pid = 0, grandchild = 0;
  t.after(() => {
    for (const id of [grandchild, pid]) if (id > 0 && alive(id)) process.kill(id, 'SIGKILL');
  });
  const result = await runProcess({ executable: process.execPath, argv: [script, 'tree', orphan ? 'orphan' : 'wait'], cwd: tmpdir() },
    AbortSignal.any([controller.signal, signal()]), {
      onSpawn: child => { pid = child.pid; },
      onStdout: data => { grandchild = Number(data.toString()); if (!orphan) controller.abort(); },
    });
  assert.ok(pid > 0 && grandchild > 0);
  assert.equal(alive(pid), false);
  if (orphan) {
    assert.equal(alive(grandchild), true);
    assert.equal(result.state, 'recovery-required');
  } else {
    assert.equal(result.state, 'cancelled');
    assert.equal(alive(grandchild), false);
  }
});
