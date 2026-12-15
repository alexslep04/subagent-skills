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
const worker = { ...key, stage: 'implement' as const };
const workerMessage = (reply: string, stopReason='stop') => line({type:'message_end', message:{
  role:'assistant', provider:'fixture', model:'local', stopReason, content:[{type:'text',text:reply}],
}});
test('settled worker replies are opaque; only the controller can bind the assignment', async () => {
  for (const reply of ['Implemented it. ✅','```js\nnot JSON\n```','',JSON.stringify(approved),'PRIVATE_WORKER_OUTPUT']) {
    const result=await parse(workerMessage(reply),worker);
    assert.deepEqual(result,{key:worker,decision:'done',evidence:[]});
  }
  const blocked = { key: { ...key, stage: 'final' as const }, decision: 'blocked', reason: 'missing spec' };
  assert.deepEqual(await parse(answer(blocked),blocked.key),blocked);
});
test('worker blocker signal survives later text and never forwards raw tool arguments',async()=>{
  const event=line({type:'tool_execution_start',toolName:'report_blocker',toolCallId:'1',args:{reason:'SECRET'}});
  const result=await parse(event+line({type:'turn_start'})+workerMessage('Finished'),worker);
  assert.equal(result.decision,'blocked');
  assert.doesNotMatch(JSON.stringify(result),/SECRET/);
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

test('worker must still settle successfully under the selected model',async()=>{
  for (const stop of ['length','error','aborted','toolUse']) await assert.rejects(parse(workerMessage('done',stop),worker));
  const stream=start+workerMessage('done')+end;
  await assert.rejects(readResult(bytes(stream),worker));
  await assert.rejects(readResult(bytes(stream+settle),worker,{provider:'fixture',id:'other'}),/model/);
  await assert.rejects(parse(workerMessage('Done'),key));
});
test('agent_end, abort, truncated EOF or a later run cannot certify success', async () => {
  for (const tail of ['', line({ type: 'agent_settled', aborted: true }), settle.trimEnd(), settle + start]) {
    await assert.rejects(readResult(bytes(start + answer(approved) + end + tail), key));
  }
});
