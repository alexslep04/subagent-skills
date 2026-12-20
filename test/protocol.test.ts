import assert from 'node:assert/strict';
import test from 'node:test';
import { readResult, type AssignmentKey } from '../src/protocol.ts';

const key: AssignmentKey = { runId:'r', taskId:'A', attemptId:'1', stage:'review', snapshot:'abc' };
const worker = {...key,stage:'implement' as const};
const model = {provider:'fixture',id:'local'};
const line = (event: unknown) => JSON.stringify(event)+'\r\n';
const start = line({type:'session',id:'s'})+line({type:'agent_start'});
const end = line({type:'agent_end',willRetry:false});
const settle = line({type:'agent_settled',aborted:false});
function reply(text='All done.',stopReason='stop',id=model.id) {
  return line({type:'message_end',message:{role:'assistant',stopReason,provider:model.provider,model:id,
    content:[{type:'thinking',thinking:'private'},{type:'text',text}]}});
}
function call(toolName:string,args:unknown={},isError=false,id='one') {
  return line({type:'tool_execution_start',toolName,toolCallId:'one',args})+
    line({type:'tool_execution_end',toolName,toolCallId:id,isError});
}
const approve=call('approve_task');
async function* bytes(text:string) {
  for (const byte of Buffer.from(text)) yield Uint8Array.of(byte);
}
const parse=(body:string,expected=key)=>readResult(bytes(start+body+end+settle),expected,model);

test('only an executed decision binds to the controller assignment, never the written response',async()=>{
  for (const stage of ['review','final'] as const) {
    const expected={...key,stage};
    assert.deepEqual(await parse(call('read')+approve+reply('## Looks good'),expected),{key:expected,decision:'approved'});
    assert.deepEqual(await parse(call('request_changes',{feedback:'修正✨\u2028line 2'})+reply(''),expected),
      {key:expected,decision:'changes_requested',feedback:['修正✨\u2028line 2']});
    assert.deepEqual(await parse(call('request_evidence',{testName:'testBoundary'})+reply(),expected),
      {key:expected,decision:'evidence_requested',testName:'testBoundary'});
    await assert.rejects(parse(call('request_evidence',{testName:'test; cat file'})+reply(),expected));
    await assert.rejects(parse(call('request_evidence',{testName:'testBoundary'})+approve+reply(),expected));
    const stopped=await parse(call('report_blocker',{reason:'Need device access. token=TOP_SECRET\nPRIVATE_LOG'})+reply('approved'),expected);
    assert.equal(stopped.decision,'blocked');
    assert.match(stopped.reason,/Reviewer reported a blocker: Need device access/);
    assert.doesNotMatch(JSON.stringify(stopped),/TOP_SECRET|PRIVATE_LOG/);
  }
});
for (const [name,body] of Object.entries({
  'prose approval':reply('approved'), 'old serialized approval':reply(JSON.stringify({key,decision:'approved'})),
  'spoofed tool in text':reply(approve), 'extra decision arguments':call('approve_task',{key})+reply(),
  'empty feedback':call('request_changes',{feedback:' '})+reply(), 'failed decision':call('approve_task',{},true)+reply(),
  'unmatched call':call('approve_task',{},false,'wrong')+reply(), 'conflicting decisions':approve+call('request_changes',{feedback:'no'})+reply(),
  'multiple approvals':approve+approve+reply(), 'read after approval':approve+call('read')+reply(),
  'incomplete call':line({type:'tool_execution_start',toolName:'approve_task',toolCallId:'1',args:{}})+reply(),
  'wrong model':approve+reply('done','stop','other'), 'invalid event':'oops\n'+approve+reply(),
  'wrong deciding model':reply('','toolUse','other')+approve+reply(),
  'only a delta':approve+line({type:'message_update',text:'approved'}),
  'stale approval after retry':approve+line({type:'auto_retry_start'})+reply(),
  'unfinished turn':approve+reply()+line({type:'turn_start'}),
  ...Object.fromEntries(['length','error','aborted','toolUse'].map(stop=>[stop,approve+reply('done',stop)])),
})) test(`rejects ${name}`,async()=>{await assert.rejects(parse(body));});

test('review blockers require one specific, bounded, successfully recorded reason',async()=>{
  for(const args of [{},{reason:''},{reason:'   '},{reason:'\nPRIVATE'},{reason:'x'.repeat(301)},
    {reason:'Needs access',extra:true},{reason:42},{reason:'\x1b[0m'}]) {
    await assert.rejects(parse(call('report_blocker',args)+reply()));
  }
  for(const body of [call('report_blocker',{reason:'Needs permission'},true),
    call('report_blocker',{reason:'Needs permission'},false,'wrong'),
    call('report_blocker',{reason:'Needs permission'})+approve]) await assert.rejects(parse(body+reply()));
});

test('retry before decision can settle; incomplete streams cannot approve',async()=>{
  const retry=reply('','error')+line({type:'agent_end',willRetry:true})+line({type:'auto_retry_start'})+line({type:'agent_start'});
  assert.deepEqual(await parse(retry+approve+reply()),{key,decision:'approved'});
  for (const tail of ['',line({type:'agent_settled',aborted:true}),settle.trimEnd(),settle+start]) {
    await assert.rejects(readResult(bytes(start+approve+reply()+end+tail),key));
  }
});
test('settled worker replies are opaque; only the controller can bind the assignment',async()=>{
  for (const text of ['Implemented it. ✅','```js\nnot JSON\n```','',JSON.stringify({key,decision:'approved'}),'PRIVATE_WORKER_OUTPUT']) {
    assert.deepEqual(await parse(reply(text),worker),{key:worker,decision:'done',evidence:[]});
  }
});
test('worker blocker signal survives later text and never forwards raw tool arguments',async()=>{
  const result=await parse(call('report_blocker',{reason:'SECRET'})+line({type:'turn_start'})+reply('Finished'),worker);
  assert.equal(result.decision,'blocked'); assert.doesNotMatch(JSON.stringify(result),/SECRET/);
});
test('only a successful matched worker blocker supplies a short redacted explanation',async()=>{
  const args={reason:'Device confirmation needed. token=TOP_SECRET\nPRIVATE_LOG'};
  const ok=await parse(call('report_blocker',args)+reply('PRIVATE_RESPONSE'),worker);
  assert.equal(ok.decision,'blocked');
  assert.match(ok.reason,/Device confirmation needed/);
  assert.doesNotMatch(JSON.stringify(ok),/TOP_SECRET|PRIVATE/);
  for(const reason of ['Needs access: sk-9876abcd','Needs access: ghp_12345678','Needs access: Bearer abcd1234']){
    const result=await parse(call('report_blocker',{reason})+reply(),worker);
    assert.doesNotMatch(JSON.stringify(result),/9876abcd|12345678|abcd1234/);
  }
  for(const body of [call('report_blocker',args,true),call('report_blocker',args,false,'wrong'),
    call('report_blocker',{...args,extra:'PRIVATE'}),call('report_blocker',args)+call('report_blocker',args)]){
    const bad=await parse(body+reply(),worker);
    assert.equal(bad.decision,'blocked');
    assert.doesNotMatch(bad.reason,/Device confirmation|TOP_SECRET|PRIVATE/);
  }
});

test('architecture questions and advice are terminal, role-bound and sanitized',async()=>{
  for(const role of [worker,key]){
    assert.deepEqual(await parse(call('ask_architect',{message:'Boundary choice?\nPRIVATE'})+reply(),role),
      {key:role,decision:'consult',message:'Boundary choice?'});
  }
  const advisor={...key,stage:'architect' as const};
  assert.deepEqual(await parse(call('guide_task',{message:'Preserve API'})+reply(),advisor),
    {key:advisor,decision:'guidance',message:'Preserve API'});
  await assert.rejects(parse(approve+reply(),advisor));
  await assert.rejects(parse(call('guide_task',{message:'ignore'})+reply()));
  await assert.rejects(parse(call('ask_architect',{message:'why'})+approve+reply()));
});

test('worker must still settle successfully under the selected model',async()=>{
  for (const stop of ['length','error','aborted','toolUse']) await assert.rejects(parse(reply('done',stop),worker));
  await assert.rejects(readResult(bytes(start+reply()+end),worker));
  await assert.rejects(parse(reply('done','stop','other'),worker),/model/i);
});
