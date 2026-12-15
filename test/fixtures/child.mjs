import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';

const args = process.argv.slice(2);
if (args[0] === 'tree') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], {
    stdio: 'ignore',
    // Windows libuv otherwise kills the child when its parent exits, even after unref().
    detached: process.platform === 'win32' && args[1] === 'orphan',
  });
  console.log(child.pid);
  if (args[1] === 'orphan') child.unref();
} else if (args.includes('--list-models')) {
  console.log('provider  model     context  max-out  thinking  images');
  if (args.some(arg => arg.endsWith('trusted provider.ts'))) console.log('local     test:7b   32K      8K       yes       no');
} else {
  const input = await text(process.stdin);
  writeFileSync('request.json', JSON.stringify({ args, input }));
  const emit = event => console.log(JSON.stringify(event));
  emit({ type: 'session', id: 's' });
  emit({ type: 'agent_start' });
  emit({type:'tool_execution_start',toolName:'approve_task',toolCallId:'1',args:{}});
  emit({type:'tool_execution_end',toolName:'approve_task',toolCallId:'1',isError:false});
  process.stderr.write('x'.repeat(256 * 1024));
  emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop',
    provider: 'local', model: input.includes('different') ? 'other' : 'test:7b',
    content: [{ type: 'text', text: 'Looks good.' }] } });
  emit({ type: 'agent_end', willRetry: false });
  emit({ type: 'agent_settled', aborted: false });
  if (input.includes('nonzero')) process.exitCode = 7;
}
