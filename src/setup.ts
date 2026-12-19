import type { ExecutionMode, Roles } from './loop.ts';
import type { Binding } from './pi.ts';
import type { RunContext } from './run.ts';

export type Personal = Omit<Roles, 'fallbackEnabled'>;
export type Project = { checks: RunContext['checks']; fallbackEnabled: boolean; executionMode?:ExecutionMode };
export type Settings = { roles: Roles; checks: Project['checks']; executionMode?:ExecutionMode };
// The Pi adapter supplies one binding per supported thinking setting, plus the default.
export type Candidate = Binding & {
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
  cost?: { input: number; output: number };
};
type Storage<T> = { read(): Promise<T | undefined>; save(value: T): Promise<void> };
type Choice = 'reuse' | 'manual' | 'recommend' | 'cancel';
type Review = { action: 'accept' | 'cancel' | 'manual' } | { action: 'edit'; request: string };
export type SetupContext = {
  catalog: Candidate[];
  scoped: Binding[];
  active?: Binding;
  personal: Storage<Personal>;
  project: Storage<Project>;
  choose(previous?: Personal): Promise<Choice>;
  pick(choices: Candidate[], current?: Personal): Promise<Personal | null>;
  configure(previous: Project | undefined, models: Personal): Promise<Project | null>;
  consent(model: Binding, notice: string): Promise<boolean>;
  recommend(model: Binding, prompt: string): Promise<unknown>;
  review(settings: Settings, rationale?: string): Promise<Review>;
};

function binding({ provider, id, thinking }: Binding): Binding {
  return thinking === undefined ? { provider, id } : { provider, id, thinking };
}
function same(a: Binding, b: Binding) { return a.provider === b.provider && a.id === b.id; }
export function resolve(request: Binding, catalog: Binding[]): Binding {
  const match = catalog.find(m => same(m, request) && m.thinking === request.thinking);
  if (!match) throw Error('Exact model or thinking level unavailable; select manually');
  return binding(match);
}
export function discover(catalog: Candidate[], scoped: Binding[]): Candidate[] {
  return catalog.filter(m => !scoped.length || scoped.some(s => same(m, s) &&
    (s.thinking === undefined || s.thinking === m.thinking))).map(m => ({
    ...binding(m), name: m.name, contextWindow: m.contextWindow, reasoning: m.reasoning,
    cost: m.cost && { input: m.cost.input, output: m.cost.output },
  }));
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function assignments(value: unknown, choices: Candidate[]): Personal {
  if (!object(value)) throw Error('Expected model assignments');
  function model(v: unknown) {
    if (!object(v) || typeof v.provider !== 'string' || typeof v.id !== 'string') throw Error('Ambiguous role');
    return resolve(v as Binding, choices);
  }
  return { worker: model(value.worker), reviewer: model(value.reviewer),
    ...(value.architect != null && { architect: model(value.architect) }),
    ...(value.fallback != null && { fallback: model(value.fallback) }) };
}

export function validCheck(name: string, command: unknown): command is Project['checks'][string] {
  return /^[\w.-]+$/.test(name) && object(command) && typeof command.executable === 'string' &&
    !!command.executable.trim() && !command.executable.includes('\0') && Array.isArray(command.argv) &&
    command.argv.every(a => typeof a === 'string' && !a.includes('\0'));
}
function projectSettings(input: Project, roles: Personal): Project {
  if (input.fallbackEnabled && !roles.fallback) throw Error('Select a fallback before enabling it');
  const checks = Object.fromEntries(Object.entries(input.checks).map(([name, spec]) => {
    if (!validCheck(name, spec)) throw Error(`Invalid check: ${name}`);
    return [name, { executable: spec.executable, argv: [...spec.argv] }];
  }));
  return { checks, fallbackEnabled: input.fallbackEnabled === true,
    ...(input.executionMode && {executionMode:executionMode(input.executionMode)}) };
}

export function executionMode(value:unknown):ExecutionMode {
  if (value===undefined || value==='bounded') return 'bounded';
  if (value==='autonomous') return value;
  throw Error('Invalid execution mode; run /orchestrate setup');
}

const notice = 'Send model metadata and preferences to this model? Capability and cost estimates are uncertain; catalog pricing does not establish quota or availability.';
export async function setup(ctx: SetupContext): Promise<Settings | null> {
  const choices = discover(ctx.catalog, ctx.scoped);
  if (!choices.length) throw Error('No available chat models in scope');
  const previous = await ctx.personal.read();
  const project = await ctx.project.read();
  let choice = await ctx.choose(previous);
  let current: Personal | undefined;
  let request: string | undefined;
  let configured: Project | null | undefined;
  let changed = false;
  while (choice !== 'cancel') {
    let rationale: string | undefined;
    if (choice === 'reuse') current = assignments(previous, choices);
    if (choice === 'recommend') {
      if (!ctx.active) throw Error('Select an active recommendation model or use manual setup');
      const model = resolve(ctx.active, choices);
      if (!await ctx.consent(model, notice)) return null;
      const prompt = [
        'Recommend a routine implementation worker and independent reviewer, optionally an architect and fallback.',
        'Consider capability and user preferences. Zero or missing price does not imply free inference. Explain uncertainty.',
        'Use exact catalog bindings including thinking when listed. Models may repeat. Leave ambiguous assignments for manual selection.',
        'For edits change only the requested assignments.',
        JSON.stringify({ catalog: choices, current, request }),
      ].join('\n');
      const proposed = await ctx.recommend(model, prompt);
      if (object(proposed) && object(proposed.roles)) {
        try {
          current = assignments({ ...current, ...proposed.roles }, choices);
          rationale = typeof proposed.rationale === 'string' ? proposed.rationale : undefined;
          changed = true;
        } catch { choice = 'manual'; }
      } else choice = 'manual';
    }
    if (choice === 'manual') {
      const selected = await ctx.pick(choices, current ?? previous);
      if (!selected) return null;
      current = assignments(selected, choices);
      changed = true;
    }
    if (!current) throw Error('Model assignments required');
    configured ??= await ctx.configure(project, current);
    if (!configured) return null;
    const approved = projectSettings(configured, current);
    const settings = { roles: { ...current, fallbackEnabled: approved.fallbackEnabled }, checks: approved.checks, executionMode:approved.executionMode };
    const review = await ctx.review(settings, rationale);
    if (review.action === 'accept') {
      if (changed) await ctx.personal.save(current);
      await ctx.project.save(approved);
      return settings;
    }
    if (review.action === 'cancel') return null;
    request = review.action === 'edit' ? review.request : undefined;
    choice = review.action === 'edit' ? 'recommend' : 'manual';
  }
  return null;
}
