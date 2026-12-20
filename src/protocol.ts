import { testIdentifier } from './evidence.ts';
import { safeDetail } from './diagnostics.ts';

export const legacyReviewerBlocker='Reviewer reported a blocker.';
export const legacyBlocker='Worker reported a blocker; inspect the task and workspace.';
export type AssignmentKey = {
  runId: string;
  taskId: string;
  attemptId: string;
  stage: 'implement' | 'review' | 'final' | 'architect';
  snapshot: string;
};
export type Result = { key: AssignmentKey } & (
  | { decision: 'done'; evidence: string[] }
  | { decision: 'approved' }
  | { decision: 'consult' | 'guidance'; message:string }
  | { decision:'evidence_requested'; testName:string }
  | { decision: 'changes_requested'; feedback: string[] }
  | { decision: 'blocked'; reason: string; workerStop?:true }
);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
export function matchesKey(value: unknown, key: AssignmentKey): boolean {
  return object(value) && Object.keys(value).length === 5 &&
    value.runId === key.runId && value.taskId === key.taskId && value.attemptId === key.attemptId &&
    value.stage === key.stage && value.snapshot === key.snapshot;
}

// Only controller-authored diagnostics may reach the checkpoint. Never echo provider payloads.
export class SessionError extends Error {}
export class MissingDecision extends SessionError {}
export function providerFailure(detail = '') {
  if (/401|403|unauthorized|authentication|invalid api key/i.test(detail)) return 'Provider authentication failed. Check credentials.';
  if (/429|quota|rate limit/i.test(detail)) return 'Provider quota or rate limit reached.';
  if (/context length|context window|too many tokens/i.test(detail)) return 'Model context limit exceeded.';
  if (/ECONN|ENOTFOUND|timed? ?out|fetch failed/i.test(detail)) return 'Provider connection failed.';
  return 'Provider reported an error.';
}
function decision(name: string, args: unknown, key: AssignmentKey): Result | undefined {
  if (!object(args)) return;
  const count = Object.keys(args).length;
  if (name==='ask_architect' || name==='guide_task') {
    if ((name==='guide_task')!==(key.stage==='architect') || count!==1 || !text(args.message) || args.message.length>600) return;
    const message=safeDetail(args.message);
    if (message) return {key,decision:name==='guide_task'?'guidance':'consult',message};
    return;
  }
  if (key.stage==='implement') {
    if (name==='report_blocker' && (!count || (count===1 && text(args.reason) && args.reason.length<=300))) {
      const detail=text(args.reason)?safeDetail(args.reason):undefined;
      return {key,decision:'blocked',workerStop:true,reason:'Worker reported a blocker: '+(detail||'No explanation supplied.')};
    }
    return;
  }
  if (key.stage==='architect' && name!=='report_blocker') return;
  if (name === 'approve_task' && !count) return {key,decision:'approved'};
  if (name==='request_evidence' && count===1 && testIdentifier(args.testName)) {
    return {key,decision:'evidence_requested',testName:args.testName};
  }
  if (name === 'request_changes' && count === 1 && text(args.feedback)) {
    return {key,decision:'changes_requested',feedback:[args.feedback]};
  }
  if (name==='report_blocker' && count===1 && text(args.reason) && args.reason.length<=300) {
    const detail=safeDetail(args.reason);
    if (detail) return {key,decision:'blocked',reason:(key.stage==='architect'?'Architect':'Reviewer')+' reported a blocker: '+detail};
  }
}

// Parse the host's event transport only, never an assistant's written reply.
async function* events(stdout: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const chunk of stdout) {
    const records = decoder.decode(chunk, { stream: true }).split('\n');
    pending += records[0];
    for (let i = 1; i < records.length; i++) {
      let event: unknown;
      try { event = JSON.parse(pending); } catch { throw new SessionError('Malformed Pi event stream'); }
      if (!object(event) || !text(event.type)) throw new SessionError('Malformed Pi event');
      yield event;
      pending = records[i]!;
    }
  }
  if (pending + decoder.decode()) throw new SessionError('Truncated Pi event');
}

// Exactly one successful, terminal decision in this isolated session. A retry cannot
// inherit an approval, and a failed or conflicting call cannot be repaired by prose.
function decisions(key: AssignmentKey) {
  const actions = new Set(['approve_task','request_changes','request_evidence','report_blocker','ask_architect','guide_task']);
  let pending: { id:string; name:string; result:Result } | undefined;
  let verdict: Result | undefined;
  let invalid = false;
  return {
    observe(event: Record<string, unknown>) {
      if (event.type === 'agent_start' || event.type === 'auto_retry_start') {
        if (pending || verdict) invalid = true;
        return;
      }
      if (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return;
      if (verdict) invalid = true;
      if (!text(event.toolName) || !actions.has(event.toolName)) {
        if (pending) invalid = true;
        return;
      }
      if (event.type === 'tool_execution_start') {
        const result = decision(event.toolName,event.args,key);
        if (pending || !result || !text(event.toolCallId)) invalid = true;
        else pending = {id:event.toolCallId,name:event.toolName,result};
      } else {
        if (!pending || pending.id !== event.toolCallId || pending.name !== event.toolName || event.isError !== false) invalid = true;
        else verdict = pending.result;
        pending = undefined;
      }
    },
    finish():Result {
      if (key.stage==='implement') {
        if (invalid || pending) return {key,decision:'blocked',reason:'Invalid worker blocker call; inspect manually.'};
        return verdict ?? {key,decision:'done',evidence:[]};
      }
      if (invalid || pending) throw new SessionError('Invalid, unfinished or conflicting review actions.');
      if (!verdict) throw new MissingDecision((key.stage==='architect'?'Architect':'Reviewer')+' finished without a decision tool call.');
      return verdict;
    },
  };
}

export async function readResult(stdout: AsyncIterable<Uint8Array>, expected: AssignmentKey,
    model?: { provider: string; id: string }): Promise<Result> {
  let message: unknown;
  let ended = false;
  let settled = false;
  let unexpectedModel = false;
  const terminal=decisions(expected);
  for await (const event of events(stdout)) {
    if (settled) throw new SessionError('Unexpected event after settlement');
    terminal.observe(event);
    switch (event.type) {
      case 'agent_start': case 'turn_start': case 'auto_retry_start': case 'message_start':
        message = undefined;
        ended = false;
        break;
      case 'message_end':
        message = event.message;
        if (model && object(message) && message.role === 'assistant' &&
            (message.model !== model.id || message.provider !== model.provider)) unexpectedModel = true;
        break;
      case 'agent_end':
        ended = event.willRetry === false;
        if (!ended) message = undefined;
        break;
      case 'agent_settled':
        if (!ended || event.aborted !== false) throw new SessionError('Incomplete Pi run');
        settled = true;
    }
  }
  // Drain the stream before reporting a mismatch. Cancelling an already exiting child
  // can race Windows process cleanup and mask the actual error.
  if (unexpectedModel) throw new SessionError('Unexpected Pi model');
  if (object(message) && message.stopReason === 'error') {
    throw new SessionError(providerFailure(text(message.errorMessage) ? message.errorMessage : undefined));
  }
  if (!settled || !object(message) || message.role !== 'assistant' || message.stopReason !== 'stop' ||
      !Array.isArray(message.content)) throw new SessionError('No successful final assistant message');
  return terminal.finish();
}
