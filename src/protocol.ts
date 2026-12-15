export type AssignmentKey = {
  runId: string;
  taskId: string;
  attemptId: string;
  stage: 'implement' | 'review' | 'final';
  snapshot: string;
};
export type Result = { key: AssignmentKey } & (
  | { decision: 'done'; evidence: string[] }
  | { decision: 'approved' }
  | { decision: 'changes_requested'; feedback: string[] }
  | { decision: 'blocked'; reason: string }
);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function lines(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(text);
}
export function matchesKey(value: unknown, key: AssignmentKey): boolean {
  return object(value) && Object.keys(value).length === 5 &&
    value.runId === key.runId && value.taskId === key.taskId && value.attemptId === key.attemptId &&
    value.stage === key.stage && value.snapshot === key.snapshot;
}
function decodeReview(value: unknown, key: AssignmentKey): Result {
  if (!object(value) || !matchesKey(value.key, key)) throw Error('Wrong assignment');
  const count = Object.keys(value).length;
  const { decision, feedback, reason } = value;
  if (decision === 'blocked' && count === 3 && text(reason)) return { key, decision, reason };
  if (decision === 'approved' && count === 2) return { key, decision };
  if (decision === 'changes_requested' && count === 3 && lines(feedback)) return { key, decision, feedback };
  throw Error('Invalid assignment result');
}

// Do not include source text in exceptions: it may contain credentials or private messages.
function json(source: string): unknown {
  try { return JSON.parse(source); } catch { throw Error('Malformed Pi JSON'); }
}
async function* events(stdout: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  for await (const chunk of stdout) {
    const records = decoder.decode(chunk, { stream: true }).split('\n');
    pending += records[0];
    for (let i = 1; i < records.length; i++) {
      const event = json(pending);
      if (!object(event) || !text(event.type)) throw Error('Malformed Pi event');
      yield event;
      pending = records[i]!;
    }
  }
  if (pending + decoder.decode()) throw Error('Truncated Pi event');
}

export async function readResult(stdout: AsyncIterable<Uint8Array>, expected: AssignmentKey,
    model?: { provider: string; id: string }): Promise<Result> {
  let message: unknown;
  let ended = false;
  let settled = false;
  let workerBlocked = false;
  for await (const event of events(stdout)) {
    if (settled) throw Error('Unexpected event after settlement');
    switch (event.type) {
      case 'agent_start': case 'turn_start': case 'auto_retry_start': case 'message_start':
        message = undefined;
        ended = false;
        break;
      case 'tool_execution_start': case 'tool_execution_end':
        if (event.toolName === 'report_blocker') workerBlocked = true;
        break;
      case 'message_end':
        message = event.message;
        break;
      case 'agent_end':
        ended = event.willRetry === false;
        if (!ended) message = undefined;
        break;
      case 'agent_settled':
        if (!ended || event.aborted !== false) throw Error('Incomplete Pi run');
        settled = true;
    }
  }
  if (!settled || !object(message) || message.role !== 'assistant' || message.stopReason !== 'stop' ||
      !Array.isArray(message.content)) throw Error('No successful final assistant message');
  if (model && (message.model !== model.id || message.provider !== model.provider)) {
    throw Error('Unexpected Pi model');
  }
  // One isolated stream per assignment. Worker prose is neither a verdict nor evidence.
  if (expected.stage === 'implement') {
    if (workerBlocked) return { key: expected, decision: 'blocked', reason: 'Worker reported a blocker; inspect the task and workspace.' };
    return { key: expected, decision: 'done', evidence: [] };
  }
  const parts: string[] = [];
  for (const part of message.content) {
    if (object(part) && part.type === 'thinking') continue;
    if (!object(part) || part.type !== 'text' || typeof part.text !== 'string') throw Error('Invalid response block');
    parts.push(part.text);
  }
  return decodeReview(json(parts.join('')), expected);
}
