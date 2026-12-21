import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent';
import { git, repo } from './fixtures/repo.ts';
import { register } from '../extensions/orchestrate.ts';
import { openStore } from '../src/store.ts';
import type { RunContext } from '../src/run.ts';

const model = { provider: 'fixture', id: 'agent', name: 'Demo', reasoning: false };
const draft = { tasks: [{ id: 'one', requirements: 'test', acceptance: ['works'], dependsOn: [],
  scope: ['one.txt'], checks: [], implement: 'SECRET_FIXTURE' }], completion: ['done'], finalChecks: [] };
async function fixture(t: TestContext, unborn = false) {
  const f = await repo(unborn);
  t.after(f.cleanup);
  const data = join(f.dir, 'user');
  const source = join(f.dir, 'input plan.json');
  await writeFile(source, JSON.stringify(draft));
  const store = await openStore(data, f.root);
  let calls = 0;
  const prompts:string[]=[];
  function session(agent?: RunContext['agent']) {
    type Handler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;
    const commands = new Map<string, Handler>();
    const events = new Map<string, (e: unknown, ctx: ExtensionCommandContext) => unknown>();
    const notes: string[] = [], widgets: string[][] = [], confirmations: string[] = [];
    const pi = {
      registerCommand(name: string, cmd: { handler: Handler }) { commands.set(name, cmd.handler); },
      on(name: string, fn: (e: unknown, ctx: ExtensionCommandContext) => unknown) { events.set(name, fn); },
      getCommands: () => [],
    } as unknown as ExtensionAPI;
    const ctx = {
      cwd: f.root, hasUI: true, isIdle: () => true, isProjectTrusted: () => true,
      model, thinkingLevel: 'off', scopedModels: [], getSystemPromptOptions: () => ({ skills: [] }),
      modelRegistry: { getAvailable: () => [model], find: () => model,
        streamSimple:()=>{calls++;throw Error('unexpected inference');} },
      ui: {
        select: async (title: string, options: string[]) => {
          if (options.includes('Accept')) return 'Accept';
          if (options.includes('Manual')) return 'Manual';
          if (options.includes('None')) return 'None';
          if (options.includes('plan-only')) return 'plan-only';
          return options[0];
        },
        editor: async () => { throw Error('Unexpected JSON editor'); }, input: async (title:string) => title.includes('Maximum')?'2':source,
        confirm: async (title: string, body: string) => { confirmations.push(title + ' ' + body); return true; },
        notify: (msg: string) => notes.push(msg),
        setWidget: (_: string, lines?: string[]) => { if (lines) widgets.push(lines); },
      },
    } as unknown as ExtensionCommandContext;
    register(pi, { data, agent });
    return { ctx, commands, notes, widgets, confirmations,
      command: (args: string) => commands.get('orchestrate')!(args, ctx),
      event: async (name: string, e = {}) => events.get(name)?.(e,ctx) };
  }
  return { ...f, store, session, source, prompts, calls: () => calls };
}

test('one command; missing setup and status do not start inference or create a workspace', async t => {
  const f = await fixture(t);
  const p = f.session();
  assert.deepEqual([...p.commands.keys()], ['orchestrate']);
  await p.command('status');
  await p.command('start');
  assert.match(p.notes.join(' '), /orchestrate setup/);
  assert.equal(f.calls(), 0);
  assert.equal(await f.store.read(), null);
  assert.equal((await git(f.root, 'branch', '--list')).split('\n').length, 1);
});

test('validate and start explain missing baseline; setup can create it without inference',async t=>{
  const f = await fixture(t,true);
  const p = f.session();
  for (const action of ['validate','start']) {
    await p.command(`${action} ${f.source}`);
    assert.match(p.notes.at(-1)!,/initial commit.*orchestrate setup/i);
  }
  assert.equal(p.confirmations.length,0);
  await p.command('setup');
  assert.equal(await git(f.root,'rev-list','--count','HEAD'),'1');
  await p.command(`validate ${f.source}`);
  assert.match(p.notes.at(-1)!,/Validated/);
  assert.equal(f.calls(),0);
});
