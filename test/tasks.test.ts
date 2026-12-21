import test from 'node:test';
import assert from 'node:assert/strict';
import { readTasks } from '../src/tasks.ts';

test('logical Markdown tasks preserve context, examples and links', () => {
  const items = readTasks(['# Plan','shared constraint','## Task 1: first','```md','### Task 99: example','```',
    '### Task 2: next','- [ ] Read [spec](spec.md)'].join('\r\n'),'markdown');
  assert.deepEqual(items.map(t=>t.id), ['1','2']);
  assert.match(items[1]!.instructions,/shared constraint/);
  assert.match(items[1]!.instructions,/spec.md/);
  assert.match(items[0]!.instructions,/Task 99/);
  assert.doesNotMatch(items[1]!.instructions,/Task 99/);
});
test('structured tasks retain details and follow dependencies', () => {
  const items = readTasks(JSON.stringify({goal:'reuse',tasks:[{id:'b',dependsOn:['a'],requirements:'edit'}, {id:'a',scope:['x']}]}),'structured');
  assert.deepEqual(items.map(t=>t.id),['a','b']);
  assert.match(items[1]!.instructions,/edit/);
  assert.match(items[0]!.instructions,/reuse/);
});
test('invalid tasks require correction', () => {
  for (const source of ['no tasks','## Task 1: A\n## Task 1: B','### Task 1: A\n~~~','### Task 1: A\n## Task X: b'])
    assert.throws(()=>readTasks(source,'markdown'));
  for (const tasks of [[],[{id:'a'},{id:'a'}],[{id:'b',dependsOn:['x']}],[{id:'a',dependsOn:['a']}]])
    assert.throws(()=>readTasks(JSON.stringify({tasks}),'structured'));
});
