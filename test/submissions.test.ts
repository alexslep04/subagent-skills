import assert from 'node:assert/strict';
import test from 'node:test';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import { submission, submissions } from '../src/submissions.ts';
import { providerFailure } from '../src/protocol.ts';

const prose = {type:'text',text:'My written reply is independent of the proposal.'};
const plan = {tasks:[{id:'a',requirements:'work',acceptance:['verified'],scope:['a'],checks:[],dependsOn:[]}],completion:['done'],finalChecks:[]};
const call = {type:'toolCall',id:'a',name:'submit_plan',arguments:plan};
const message = (...content:unknown[])=>({content,stopReason:'toolUse'} as AssistantMessage);

test('plan tool distinguishes current blockers from later evidence at submission',()=>{
  const fields=submissions.plan.parameters.properties;
  assert.match(Reflect.get(fields.blockers,'description'),/entry prerequisite/i);
  assert.match(Reflect.get(fields.deferred,'description'),/exit evidence/i);
  assert.match(Reflect.get(fields.completion,'description'),/approved portion/i);
});

test('only one typed proposal is ingested; text is never a substitute',()=>{
  assert.deepEqual(submission(message(prose,call),submissions.plan),plan);
  const assignments={roles:{worker:{provider:'local',id:'worker'},fallback:null}};
  assert.deepEqual(submission(message({...call,name:'suggest_models',arguments:assignments}),submissions.models),assignments);
  assert.throws(()=>submission(message({type:'text',text:JSON.stringify(plan)}),submissions.plan),/submit_plan/);
  assert.throws(()=>submission(message(call,call),submissions.plan),/submit_plan/);
  assert.throws(()=>submission(message(call),submissions.models),/suggest_models/);
  assert.throws(()=>submission(message({...call,arguments:{tasks:[{secret:'SECRET'}]}}),submissions.plan),
    (error:Error)=>error.message.includes('Invalid submit_plan')&&!error.message.includes('SECRET'));
  assert.throws(()=>submission({...message(call),stopReason:'length'},submissions.plan),/interrupted/);
});

test('diagnostics describe common failures without copying private details',()=>{
  for (const [raw,expected] of [['401','authentication'],['429','quota'],['context length','context'],['ECONNRESET','connection']] as const) {
    const message=providerFailure(`${raw} SECRET`);
    assert.ok(message.includes(expected));
    assert.doesNotMatch(message,/SECRET/);
  }
});
