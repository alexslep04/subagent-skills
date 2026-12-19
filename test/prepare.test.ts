import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { prepare, validate, type Approval, type Methodology, type PreparationInput } from '../src/prepare.ts';

const source = await readFile(new URL('./fixtures/plan.md', import.meta.url), 'utf8');
const worker = { provider: 'local', id: 'worker' };
const reviewer = { provider: 'cloud', id: 'reviewer' };
const architect = { provider: 'cloud', id: 'architect' };
const checks = { unit: { executable: 'npm', argv: ['test'] }, build: { executable: 'npm', argv: ['run','build'] } };
const settings = { roles: { worker, reviewer, architect }, checks };
const format = { id: 'format', requirements: 'Add formatter', acceptance: ['empty input returns an empty string'],
  dependsOn: [], scope: ['src/format.ts'], checks: ['unit'] };
const publish = { ...format, id: 'export', requirements: 'Expose formatter', acceptance: ['import from package root'],
  scope: ['src/index.ts'], dependsOn: ['format'] };
const draft = { tasks: [format,publish], completion: ['both criteria hold'], finalChecks: ['build'] };
const template = (path: string, content: string) => ({ path, content });
const superpowers: Methodology = {
  name: 'Superpowers',
  implement: template('implementer-prompt.md', 'Follow the brief and test before implementing.'),
  review: template('task-reviewer-prompt.md', 'Review spec compliance and code quality.'),
  reReview: template('re-review-prompt.md', 'Verify findings and check fixes for regressions.'),
  finalReview: template('code-reviewer.md', 'Review the whole branch.'),
};
const other = { ...superpowers, name: 'Other', review: template('other.md','UNRELATED') };
function fixture() {
  const prompts: string[] = [], selections: string[] = [], approvals: Approval[] = [];
  const input: PreparationInput = {
    source, format: 'markdown', runId: 'demo', baseline: 'abc', settings, resources: [],
    choose: async ({ suggested }) => { selections.push(suggested); return suggested; },
    consent: async () => true,
    translate: async (model, prompt) => { assert.deepEqual(model, architect); prompts.push(prompt); return draft; },
    approve: async () => true,
    save: async value => { approvals.push(value); },
  };
  return { input, prompts, selections, approvals };
}

test('plan-only translation preserves source, criteria, dependency, checks and narrow stage defaults', async () => {
  const { input, prompts, selections, approvals } = fixture();
  const plan = await prepare(input);
  assert.equal(input.source, source);
  assert.deepEqual(selections, ['plan-only']);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0]!.includes(source));
  assert.doesNotMatch(prompts[0]!, /"executable"/);
  assert.partialDeepStrictEqual(plan, { ...draft, methodology: 'plan-only', instructions: [] });
  assert.equal(plan.finalReview, undefined);
  assert.match(plan.tasks[0]!.review,/acceptance/i);
  assert.deepEqual(validate(plan,settings), []);
  assert.equal(approvals.length, 1);
});

test('fixture-only prefix keeps later gates out of execution; genuine blockers remain fatal',async()=>{
  const f=fixture();
  f.input.source='Fixtures can run independently. Live requires approval. Provision staging in parallel.';
  const deferred=[{id:'live',reason:'roadmap.md: obtain device approval'}];
  const proposal={...draft,tasks:[format],completion:['fixture tests'],finalChecks:['unit'],deferred};
  f.input.translate=async(_model,prompt)=>{
    assert.match(prompt,/optional.*parallel/i);
    assert.match(prompt,/execution readiness/i);
    assert.match(prompt,/deferred/i);
    return proposal;
  };
  const plan=await prepare(f.input);
  assert.deepEqual(plan.deferred,deferred);
  assert.deepEqual(plan.tasks.map(t=>t.id),['format']);
  for (const invalid of [
    {...proposal,blockers:['roadmap.md:2: missing required scope']},
    {...proposal,deferred:[{id:'format',reason:'needs approval'}]},
    {...proposal,deferred:[{id:'later',reason:''}]},
    {...proposal,tasks:[{...format,dependsOn:['live']}]},
    {...proposal,tasks:[]},
  ]) {
    f.input.translate=async()=>invalid;
    await assert.rejects(prepare(f.input),/Preparation blocked|deferred|Missing dependency|No tasks/i);
  }
  assert.equal(f.approvals.length,1);
});

test('exit evidence gates the successor, not the work producing it; a true entry gate still blocks',async()=>{
  const f=fixture();
  f.input.source=[
    'Work in order. A: build and demonstrate a device client. B: expand to multiple clients.',
    'Evidence needed before proceeding: phase A must pass a physical device demo before B.',
    'Start with fixture tests. Confirm deployment target before creating the app.',
  ].join('\n');
  const deferred=[
    {id:'app',reason:'Confirm deployment target before creating the app'},
    {id:'demo',reason:'Physical demonstration of A pending'},
    {id:'B',reason:'Requires recorded A demonstration'},
  ];
  f.input.translate=async(_model,prompt)=>{
    const instructions=prompt.split('Source plan:')[0]!;
    assert.match(instructions,/entry prerequisites/i);
    assert.match(instructions,/exit criteria/i);
    assert.match(instructions,/do not require.*evidence.*before.*produc/i);
    assert.match(instructions,/before B.*not.*before A/i);
    return {tasks:[{...format,id:'A1',requirements:'Build fixture decoder',acceptance:['fixture tests pass']}],
      completion:['Fixture decoder tested'],finalChecks:['unit'],deferred};
  };
  const plan=await prepare(f.input);
  assert.deepEqual(plan.tasks.map(task=>task.id),['A1']);
  assert.deepEqual(plan.deferred,deferred);
  assert.deepEqual(plan.completion,['Fixture decoder tested']);
  f.input.source='Start with B only. Phase A must already have passed its demonstration.';
  f.input.translate=async()=>({...draft,blockers:['No evidence is supplied that A passed.']});
  await assert.rejects(prepare(f.input),/Preparation blocked: No evidence is supplied that A passed/);
  assert.equal(f.approvals.length,1);
});

test('translator sees plan-only as the confirmed methodology, not an extra stage or a ban on implementation', async () => {
  const f = fixture();
  f.input.source = 'Use plan-only mode. Implement exactly two tasks in order.\n' + source;
  await prepare(f.input);
  const instructions = f.prompts[0]!.split('Source plan:')[0]!;
  assert.match(instructions, /Confirmed methodology: plan-only/);
  assert.match(instructions, /no external methodology/i);
  assert.match(instructions, /not a task stage/i);
  assert.match(instructions, /implementation and review still apply/i);
  f.input.translate = async () => ({...draft,blockers:['Explicit instruction: do not implement']});
  await assert.rejects(prepare(f.input), /Preparation blocked: Explicit instruction/);
  assert.equal(f.approvals.length,1);
});

test('explicit reference beats installation order; exactly one task reviewer, scoped re-review and branch review', async () => {
  const f = fixture();
  f.input.source = 'Use superpowers:subagent-driven-development\n' + source;
  f.input.resources = [other,superpowers];
  const plan = await prepare(f.input);
  assert.deepEqual(f.selections, ['Superpowers']);
  assert.equal(plan.tasks[0]?.review, superpowers.review.content);
  assert.equal(plan.tasks[1]?.reReview, superpowers.reReview.content);
  assert.equal(plan.finalReview, superpowers.finalReview?.content);
  assert.equal(plan.instructions.length, 4);
  assert.doesNotMatch(JSON.stringify([plan, f.prompts]), /UNRELATED/);
});

test('unchanged approved inputs bypass inference and confirmation; selected content changes force new approval', async () => {
  const f = fixture();
  f.input.resources = [superpowers];
  f.input.choose = async () => 'Superpowers';
  const plan = await prepare(f.input);
  f.input.cached = f.approvals[0];
  f.input.resources = [other,superpowers];
  f.input.choose = async () => assert.fail('unchanged approval');
  assert.deepEqual(await prepare(f.input), plan);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.approvals.length, 1);
  f.input.choose = async () => 'Superpowers';
  f.input.resources = [{ ...superpowers, review: template(superpowers.review.path, 'new criteria') }];
  assert.equal((await prepare(f.input)).tasks[0]?.review, 'new criteria');
  assert.equal(f.approvals.length, 2);
  f.input.cached = f.approvals[1];
  f.input.source += '\nUpdated requirement.';
  await prepare(f.input);
  assert.equal(f.prompts.length, 3);
});

test('structured input skips translation but cannot skip validation or approval', async () => {
  const f = fixture();
  f.input.format = 'structured';
  f.input.source = JSON.stringify(draft);
  f.input.consent = async () => assert.fail('no inference needed');
  const plan = await prepare(f.input);
  assert.equal(f.prompts.length, 0);
  assert.equal(f.approvals.length, 1);
  for (const [tasks, reason] of [
    [[format, format], /duplicate/i], [[publish], /dependency/i],
    [[{ ...format, dependsOn: ['export'] },publish], /cycle/i],
    [[{ ...format, acceptance: [] }], /acceptance/i], [[{ ...format, requirements: ' ' }], /requirements/i],
    [[{ ...format, checks: ['npm install bad'] }], /unapproved/i],
    [[{ ...format, scope: ['../escape'] }], /scope/i],
    [[{ ...format, humanGate: true }], /unsupported/i], [[{ ...format, review: ['one','two'] }], /review/i],
    [[{ ...format, dependsOn: null }], /dependsOn/i],
  ] as const) {
    f.input.source = JSON.stringify({ ...draft, tasks });
    await assert.rejects(prepare(f.input), reason);
  }
  assert.ok(validate({ ...plan, finalChecks: ['unknown'] },settings).length);
  assert.ok(validate(plan,{ ...settings, roles: { ...settings.roles, fallbackEnabled: true } }).length);
  assert.equal(f.approvals.length, 1);
});

test('unsupported stages, missing references and opaque command definitions cannot be silently dropped', async () => {
  const f = fixture();
  for (const proposal of [null, { ...draft, blockers: ['manual acceptance required'] },
    { ...draft, stages: ['run-another-controller'] }, { ...draft, commands: { install: 'curl' } },
    { ...draft, methodology: 'unknown' }, { ...draft, finalReview: ['two','reviews'] }]) {
    f.input.translate = async () => proposal;
    await assert.rejects(prepare(f.input));
  }
  assert.equal(f.approvals.length, 0);
});

test('live runs, cancelled selections and denied inference or approval never overwrite preparation', async () => {
  for (const step of ['live','selection','consent','approval']) {
    const f = fixture();
    if (step === 'live') f.input.liveRun = true;
    if (step === 'selection') f.input.choose = async () => null;
    if (step === 'consent') f.input.consent = async () => false;
    if (step === 'approval') f.input.approve = async () => false;
    await assert.rejects(prepare(f.input));
    assert.equal(f.prompts.length, step === 'approval' ? 1 : 0);
    assert.equal(f.approvals.length, 0);
  }
});

test('a v1 plan can be reimported without inheriting run identity, approvals or stale template bindings', async () => {
  const f = fixture();
  f.input.resources = [superpowers];
  f.input.choose = async () => 'Superpowers';
  const original = await prepare(f.input);
  f.input.source = JSON.stringify(original);
  f.input.format = 'structured';
  f.input.runId = 'new-run';
  const imported = await prepare(f.input);
  assert.equal(imported.runId, 'new-run');
  assert.notEqual(imported.sourceFingerprint, original.sourceFingerprint);
  assert.deepEqual(imported.tasks, original.tasks);
  assert.equal(f.prompts.length, 1);
  assert.equal(f.approvals.length, 2);
  f.input.resources = [{ ...superpowers, implement: template('replaced.md',superpowers.implement.content) }];
  await assert.rejects(prepare(f.input), /references/i);
  assert.ok(validate({ ...original, gates: ['manual'] } as typeof original, settings).length);
});

test('new command IDs require approval in setup, and a changed check never reuses cached approval', async () => {
  const f = fixture();
  const approved = await prepare(f.input);
  f.input.cached = f.approvals[0];
  f.input.settings = { ...settings, checks: { ...checks, unit: { executable: 'npm', argv: ['run','unit'] } } };
  f.input.approve = async (plan, candidate) => {
    assert.deepEqual(plan.tasks, approved.tasks);
    assert.deepEqual(candidate.checks.unit?.argv, ['run','unit']);
    return false;
  };
  await assert.rejects(prepare(f.input), /approval cancelled/i);
  assert.equal(f.approvals.length, 1);
});

test('an active model is only used after approval when no architect was assigned', async () => {
  const f = fixture();
  f.input.settings = { ...settings, roles: { worker, reviewer } };
  await assert.rejects(prepare(f.input), /model/i);
  f.input.active = worker;
  const calls: string[] = [];
  f.input.consent = async model => { calls.push(`consent:${model.id}`); return true; };
  f.input.translate = async model => { calls.push(`translate:${model.id}`); return draft; };
  await prepare(f.input);
  assert.deepEqual(calls, ['consent:worker','translate:worker']);
});
