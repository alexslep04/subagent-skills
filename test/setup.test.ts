import test from 'node:test';
import assert from 'node:assert/strict';
import { discover, resolve, setup, type SetupContext, type Settings, type Personal, type Project } from '../src/setup.ts';

const local = { provider: 'local', id: 'qwen:7b' };
const cloud = { provider: 'paid', id: 'sol', thinking: 'medium' as const };
const catalog = [
  { ...local, name: 'Qwen', contextWindow: 8192, apiKey: 'PRIVATE_KEY', baseUrl: 'PRIVATE_URL', cost: { input: 0, output: 0 } },
  { ...cloud, name: 'Sol', reasoning: true, headers: { authorization: 'PRIVATE_HEADER' } },
  { ...cloud, thinking: 'high' as const },
];
const defaults = { worker: local, reviewer: cloud };
const project = { checks: { unit: { executable: 'npm', argv: ['test'] } }, fallbackEnabled: false };
function fixture(personal?: Personal, previous?: Project) {
  const prompts: string[] = [], warnings: string[] = [];
  const writes: (Personal | Project)[] = [];
  const ctx: SetupContext = {
    catalog, scoped: [], active: cloud,
    personal: { read: async () => personal, save: async value => { writes.push(value); } },
    project: { read: async () => previous, save: async value => { writes.push(value); } },
    choose: async () => personal ? 'reuse' : 'manual',
    pick: async () => defaults,
    configure: async () => project,
    consent: async (model, notice) => { assert.deepEqual(model, cloud); warnings.push(notice); return true; },
    recommend: async (_, prompt) => { prompts.push(prompt); return { roles: defaults, rationale: 'estimated' }; },
    review: async () => ({ action: 'accept' }),
  };
  return { ctx, prompts, warnings, writes };
}

test('manual mode needs no model calls, allows a single model and stores only approved fields', async () => {
  const f = fixture();
  f.ctx.active = undefined;
  f.ctx.scoped = [local];
  f.ctx.pick = async choices => {
    assert.equal(choices.length, 1);
    return { worker: catalog[0]!, reviewer: catalog[0]! };
  };
  const result = await setup(f.ctx);
  assert.deepEqual(result?.roles, { worker: local, reviewer: local, fallbackEnabled: false });
  assert.equal(f.prompts.length, 0);
  assert.deepEqual(f.writes, [{ worker: local, reviewer: local }, project]);
});

test('discovery respects scope, pinned thinking and exact provider, including zero available', () => {
  assert.deepEqual(discover(catalog, [cloud]).map(m => m.thinking), ['medium']);
  assert.equal(discover(catalog, [{ provider: 'paid', id: 'sol' }]).length, 2);
  assert.equal(discover(catalog, [{ ...local, id: 'missing' }]).length, 0);
  for (const binding of [{ ...cloud, thinking: 'max' as const }, { ...cloud, provider: 'local' }, { ...local, id: 'qwen' }]) {
    assert.throws(() => resolve(binding, catalog), /unavailable/i);
  }
});

test('each recommendation needs consent; natural language edits preserve other roles and require approval', async () => {
  const f = fixture();
  f.ctx.choose = async () => 'recommend';
  const previews: Settings[] = [];
  f.ctx.recommend = async (_, prompt) => {
    f.prompts.push(prompt);
    return { roles: f.prompts.length === 1 ? { worker: cloud, reviewer: cloud, architect: cloud } : { worker: local }, rationale: 'estimated' };
  };
  f.ctx.review = async (settings, rationale) => {
    assert.equal(f.writes.length, 0);
    assert.equal(rationale, 'estimated');
    previews.push(settings);
    return previews.length === 1 ? { action: 'edit', request: 'Use Qwen for implementation' } : { action: 'accept' };
  };
  const result = await setup(f.ctx);
  assert.deepEqual(result?.roles, { ...defaults, architect: cloud, fallbackEnabled: false });
  assert.equal(f.warnings.length, 2);
  assert.match(f.warnings[0]!, /uncertain/i);
  assert.match(f.prompts[1]!, /Use Qwen/);
  assert.doesNotMatch(JSON.stringify([f.prompts, f.writes]), /PRIVATE_|baseUrl|apiKey|headers/);
  assert.match(f.prompts[0]!, /not.*free/i);
  assert.doesNotMatch(f.prompts[0]!, /return JSON|respond only|response format/i);
});

test('ambiguous names or unavailable assignments require manual resolution, never fuzzy replacement', async () => {
  for (const suggestion of [{ worker: 'Qwen' }, { worker: { ...local, id: 'qwen' } }, { worker: local }]) {
    const f = fixture();
    f.ctx.choose = async () => 'recommend';
    f.ctx.recommend = async () => ({ roles: suggestion });
    let picked = false;
    f.ctx.pick = async () => { picked = true; return null; };
    assert.equal(await setup(f.ctx), null);
    assert.ok(picked);
    assert.deepEqual(f.writes, []);
  }
});

test('cancel at inference consent or final confirmation writes nothing', async () => {
  for (const approve of [false,true]) {
    const f = fixture();
    f.ctx.choose = async () => 'recommend';
    f.ctx.consent = async () => approve;
    f.ctx.review = async () => ({ action: 'cancel' });
    assert.equal(await setup(f.ctx), null);
    assert.equal(f.prompts.length, Number(approve));
    assert.equal(f.writes.length, 0);
  }
});

test('new project reuses personal defaults; stale defaults cannot silently select a replacement', async () => {
  const f = fixture(defaults);
  f.ctx.pick = async () => assert.fail('valid defaults must not require reselection');
  const reused = await setup(f.ctx);
  assert.deepEqual(reused?.roles.worker, local);
  assert.deepEqual(f.writes, [project]);
  f.ctx.scoped = [cloud];
  await assert.rejects(setup(f.ctx), /unavailable/i);
  assert.deepEqual(f.writes, [project]);
});

test('autonomous execution is an explicit project preference, never a personal default',async()=>{
  const f=fixture();
  f.ctx.configure=async()=>({...project,executionMode:'autonomous'});
  const result=await setup(f.ctx);
  assert.equal(result?.executionMode,'autonomous');
  assert.deepEqual(f.writes,[defaults,{...project,executionMode:'autonomous'}]);
  assert.equal((await setup(fixture().ctx))?.executionMode ?? 'bounded','bounded');
});

test('automatic fallback requires both a selected model and an explicit project opt-in', async () => {
  const f = fixture(defaults);
  f.ctx.configure = async () => ({ ...project, fallbackEnabled: true });
  await assert.rejects(setup(f.ctx), /fallback/i);
  assert.equal(f.writes.length, 0);
  const enabled = fixture({ ...defaults, fallback: cloud });
  enabled.ctx.configure = f.ctx.configure;
  assert.equal((await setup(enabled.ctx))?.roles.fallbackEnabled, true);
});

test('editing project settings does not expose project command arguments to the recommending model', async () => {
  const prior = { ...project, checks: { unit: { ...project.checks.unit, argv: ['PRIVATE_PROJECT'] } } };
  const f = fixture(defaults, prior);
  f.ctx.choose = async () => 'recommend';
  f.ctx.configure = async previous => { assert.deepEqual(previous, prior); return project; };
  await setup(f.ctx);
  assert.doesNotMatch(f.prompts.join(''), /PRIVATE_PROJECT/);
});
