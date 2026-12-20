import { isAbsolute } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runProcess, type Exit, type ProcessHooks } from './process.ts';
import { readResult, SessionError, type AssignmentKey, type Result } from './protocol.ts';

export type Binding = {
  provider: string;
  id: string;
  thinking?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
};
export type Job = {
  entrypoint: string; // Trusted absolute Pi Node entrypoint, never a .cmd shim.
  cwd: string;
  key: AssignmentKey;
  model: Binding;
  prompt: string;
  canConsult?:boolean;
  extensions: string[];
  skills: string[];
  workerTools: ('read' | 'grep' | 'find' | 'ls' | 'bash' | 'write' | 'edit')[];
};

function requireSuccess(exit: Exit, signal: AbortSignal) {
  if (exit.state === 'recovery-required') throw Error('Process cleanup uncertain: recovery-required');
  signal.throwIfAborted();
  if (exit.state !== 'exited' || exit.code !== 0 || exit.signal) throw new SessionError(`Pi exit failure (${exit.code})`);
}

export async function launch(job: Job, signal: AbortSignal, hooks: ProcessHooks): Promise<Result> {
  const { model, key, cwd } = job;
  if (![job.entrypoint, ...job.extensions, ...job.skills].every(isAbsolute) || !/\.[cm]?js$/i.test(job.entrypoint)) {
    throw Error('Expected absolute trusted Pi script and resource paths');
  }
  const spec = { executable: process.execPath, cwd };
  const common = [job.entrypoint, '--no-session', '--no-approve', '--no-mcp', '--no-extensions',
    '--no-skills', '--no-context-files', '--no-prompt-templates', '--offline',
    ...job.extensions.flatMap(path => ['--extension', path]),
    ...job.skills.flatMap(path => ['--skill', path])];
  // Pi accepts fuzzy names. Check its catalog first, in the same resource environment.
  const chunks: Buffer[] = [];
  const listing = await runProcess({ ...spec, argv: [...common, '--list-models'] }, signal, {
    onSpawn: hooks.onSpawn, onStdout: chunk => chunks.push(chunk),
  });
  requireSuccess(listing, signal);
  const rows = Buffer.concat(chunks).toString().trim().split(/\r?\n/);
  if (!/^provider\s+model\s+context\s+max-out\s+thinking\s+images$/.test(rows[0] ?? '') ||
      !rows.slice(1).some(row => {
        const [provider, id, , , thinking] = row.split(/\s+/);
        return provider === model.provider && id === model.id &&
          (!model.thinking || model.thinking === 'off' || thinking === 'yes');
      })) throw new SessionError('Exact Pi model unavailable in the child session. Check credentials and provider settings.');

  const worker = key.stage === 'implement';
  const architect=key.stage==='architect';
  const tools = architect?['read','grep','find','ls','guide_task','report_blocker']:worker ? [...job.workerTools,'report_blocker'] : ['read','grep','find','ls','approve_task','request_changes','request_evidence','report_blocker'];
  if (job.canConsult && !architect) {
    tools.push('ask_architect');
    common.push('--extension',fileURLToPath(new URL('./ask-architect.ts',import.meta.url)));
  }
  const extension = architect?'./architect-tools.ts':worker ? './worker-blocker.ts' : './review-tools.ts';
  common.push('--extension',fileURLToPath(new URL(extension,import.meta.url)));
  const argv = [...common, '--mode', 'json', '--provider', model.provider, '--model', model.id,
    ...(model.thinking ? ['--thinking', model.thinking] : []),
    ...(tools.length ? ['--tools', tools.join(',')] : ['--no-tools'])];
  const stdin = `${job.prompt}\nIgnore any template reporting format. ` + (architect
    ? 'Inspect read-only. Call guide_task once with a concise recommendation, or report_blocker only for a genuine authorization or safety issue. No approval, secrets or logs.'
    : worker
    ? 'If blocked or missing required context, call report_blocker with a concise, non-sensitive reason and stop.'
    : 'After inspection make exactly one final tool call: approve_task if all criteria are met, request_evidence for missing proof of a named test when no edits are needed (once per snapshot), request_changes for actionable defects or missing tests, or report_blocker only when review is impossible. Give a short, non-sensitive reason naming the missing prerequisite and how to resolve it.')+
    (job.canConsult?' For engineering uncertainty or architectural deviations, use ask_architect instead of report_blocker, then stop.':'');
  const stream = new PassThrough();
  const invalid = new AbortController();
  const result = readResult(stream, key, model).catch((error: unknown) => { invalid.abort(); return { error }; });
  try {
    const exit = await runProcess({ ...spec, argv, stdin }, AbortSignal.any([signal, invalid.signal]), {
      ...hooks, onStdout(chunk) { stream.write(chunk); hooks.onStdout?.(chunk); },
    });
    stream.end();
    const parsed = await result;
    if (exit.state === 'recovery-required' || signal.aborted) requireSuccess(exit, signal);
    if ('error' in parsed) throw parsed.error;
    requireSuccess(exit, signal);
    return parsed;
  } finally {
    stream.destroy();
  }
}
