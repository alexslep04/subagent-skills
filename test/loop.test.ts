import test from 'node:test';
import assert from 'node:assert/strict';
import {initial,reserve} from '../src/loop.ts';

const model = {provider:'fixture',id:'m'};
test('no implementation without a funded review; session limits survive serialization',()=>{
  const s=initial([{id:'a',instructions:'x'}],{worker:model,reviewer:model},1);
  reserve(s);
  s.stage='review';
  reserve(s);
  s.stage='implement';
  assert.throws(()=>reserve(JSON.parse(JSON.stringify(s))),/limit/);
  assert.equal(s.spent,1);
  assert.throws(()=>reserve({...s,spent:0,workers:4}),/limit/);
  assert.throws(()=>reserve({...s,spent:0,reviews:2}),/limit/);
});
