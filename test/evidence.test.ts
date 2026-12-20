import test from 'node:test';
import assert from 'node:assert/strict';
import {testReader} from '../src/evidence.ts';
import {testCounts} from '../src/checks.ts';

test('success evidence requires a complete summary, never infer zero failures from a total',()=>{
  assert.deepEqual(testCounts('Executed 29 tests, with 0 failures',true),{total:29,failed:0});
  assert.equal(testCounts('# tests 29',true),undefined);
  assert.deepEqual(testCounts('# tests 29\n# fail 0',true),{total:29,failed:0});
});

test('keep bounded complete identifiers, prioritizing an exact requested pass after truncation',()=>{
  const reader=testReader('testLate');
  reader.stdout("Test Case 'Suite.testLate' started.\nTest Case 'Suite.testLate' failed (0.1 seconds)\n");
  reader.stdout('ok 1 - apiKey_SECRET\nok 2 - token1234\nok 3 - testLate # SKIP\n✔ /home/private\n');
  reader.stderr('a'.repeat(8192)+'ok 4 - testLate\n');
  reader.stdout("Test Case '-[App.Suite testBoundary]' passed (0.001 seconds)\n");
  reader.stderr('--- PASS: TestGo (0.00s)\ntest testRust ... ok\nok 4 - testTap\n✔ testNode (15.55ms)\n');
  for(let i=0;i<200;i++) reader.stdout('ok '+i+' - testItem'+i+'\n');
  assert.equal(reader.finish().matched,false);
  reader.stdout("Test Case 'Suite.testLate' passed (0.1 seconds)");
  const {matched,names,omitted}=reader.finish();
  assert.ok(matched && omitted);
  assert.deepEqual(names.slice(0,6),['Suite.testLate','App.Suite.testBoundary','TestGo','testRust','testTap','testNode']);
  assert.ok(names.length<=49);
  assert.doesNotMatch(names.join(','),/SECRET|token|private/);
});
