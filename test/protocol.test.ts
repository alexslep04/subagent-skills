import assert from 'node:assert/strict';
import test from 'node:test';
import { readResult, type AssignmentKey } from '../src/protocol.ts';

const key: AssignmentKey = { runId: 'r', taskId: 'A', attemptId: '1', stage: 'review', snapshot: 'abc' };
const approved = { key, decision: 'approved' };
const line = (event: unknown) => JSON.stringify(event) + '\r\n';
const start = line({ type: 'session', id: 's' }) + line({ type: 'agent_start' });
const end = line({ type: 'agent_end', willRetry: false });
const settle = line({ type: 'agent_settled', aborted: false });
function answer(value: unknown, stopReason = 'stop') {
  return line({ type: 'message_end', message: { role: 'assistant', stopReason,
    content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: JSON.stringify(value) }] } });
}
async function* bytes(text: string) {
  for (const byte of Buffer.from(text)) yield Uint8Array.of(byte);
}
const parse = (body: string, expected = key) => readResult(bytes(start + body + end + settle), expected);

test('only the settled response after retry can approve', async () => {
  const retry = answer({ key, decision: 'blocked', reason: 'error' }, 'error') +
    line({ type: 'agent_end', willRetry: true }) + line({ type: 'auto_retry_start' }) +
    line({ type: 'agent_start' });
  assert.deepEqual(await parse(retry + answer(approved)), approved);
});
test('feedback survives split UTF-8, unicode line separators and CRLF', async () => {
  const verdict = { key, decision: 'changes_requested', feedback: ['修正✨\u2028line 2'] };
  assert.deepEqual(await parse(answer(verdict)), verdict);
});
test('worker evidence and blocked final review are distinct results', async () => {
  const done = { key: { ...key, stage: 'implement' as const }, decision: 'done', evidence: ['tests passed'] };
  const blocked = { key: { ...key, stage: 'final' as const }, decision: 'blocked', reason: 'missing spec' };
  for (const value of [done, blocked]) assert.deepEqual(await parse(answer(value), value.key), value);
});
for (const field of Object.keys(key)) {
  test(`rejects stale ${field}`, async () => {
    await assert.rejects(parse(answer({ ...approved, key: { ...key, [field]: 'other' } })));
  });
}
for (const [name, body] of Object.entries({
  'worker result for reviewer': answer({ key, decision: 'done', evidence: ['ok'] }),
  'ambiguous approval': answer({ ...approved, feedback: ['not OK'] }),
  'empty feedback': answer({ key, decision: 'changes_requested', feedback: [] }),
  'blank feedback': answer({ key, decision: 'changes_requested', feedback: [' '] }),
  'missing reason': answer({ key, decision: 'blocked' }),
  'non JSON answer': answer('approve'),
  'invalid event': 'oops\n' + answer(approved),
  'only a delta': line({ type: 'message_update', text: JSON.stringify(approved) }),
  'unfinished retry': answer(approved) + line({ type: 'auto_retry_start' }),
  'unfinished tool turn': answer(approved) + line({ type: 'turn_start' }),
  ...Object.fromEntries(['length', 'error', 'aborted', 'toolUse'].map(stop => [stop, answer(approved, stop)])),
})) test(`rejects ${name}`, async () => { await assert.rejects(parse(body)); });

test('worker cannot self-approve or omit evidence', async () => {
  const worker = { ...key, stage: 'implement' as const };
  for (const decision of ['approved', 'done']) await assert.rejects(parse(answer({ key: worker, decision }), worker));
});
test('agent_end, abort, truncated EOF or a later run cannot certify success', async () => {
  for (const tail of ['', line({ type: 'agent_settled', aborted: true }), settle.trimEnd(), settle + start]) {
    await assert.rejects(readResult(bytes(start + answer(approved) + end + tail), key));
  }
});
