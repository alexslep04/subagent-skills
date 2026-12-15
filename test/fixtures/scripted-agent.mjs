import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { text } from 'node:stream/consumers';

if (process.argv.includes('--list-models')) {
  console.log('provider  model  context  max-out  thinking  images\nfixture  agent  32K  8K  yes  no');
} else if (process.argv.includes('check')) {
  console.error('PRIVATE_CHECK_OUTPUT');
  if (existsSync('A.txt') && readFileSync('A.txt','utf8') === 'first') process.exitCode = 1;
} else {
  const input = await text(process.stdin);
  const worker = input.includes('assigned implement agent');
  let result;
  if (worker) {
    if (/Return one JSON|JSON response contract|attemptId/.test(input)) throw Error('worker response contract');
    if (!input.includes('report_blocker')) throw Error('missing escalation');
    const file = JSON.parse(input.split('\n').find(line=>line.startsWith('{"requirements"'))).paths[0];
    let content = file === 'A.txt' ? 'first' : 'done';
    if (existsSync(file)) {
      if (input.includes('fix boundary')) content = 'fixed';
      else if (input.includes('unit')) content = 'second';
    }
    writeFileSync(file, content);
    result = 'I made the changes. PRIVATE_WORKER_OUTPUT';
  } else {
    if (/Return one JSON|JSON response contract|attemptId/.test(input)) throw Error('reviewer response contract');
    const final = input.includes('assigned final agent');
    if (input.includes('PRIVATE_WORKER_OUTPUT')) throw Error('raw worker output leaked');
    if (!input.includes('diff --git') || !input.includes('verify criteria') || !input.includes('passed')) throw Error('missing reviewer context');
    if (final && existsSync('A.txt') && !input.includes('diff --git a/A.txt')) throw Error('missing final diff');
    const changes = !final && input.includes('+second');
    result = {toolName:changes ? 'request_changes' : 'approve_task',args:changes ? {feedback:'fix boundary'} : {}};
  }
  for (const event of [{type:'session'}, {type:'agent_start'},
    ...(worker ? [] : [{type:'tool_execution_start',toolCallId:'1',...result},
      {type:'tool_execution_end',toolCallId:'1',toolName:result.toolName,isError:false}]),
    {type:'message_end', message:{role:'assistant', stopReason:'stop', provider:'fixture', model:'agent',content:[{type:'text',text:worker ? result : 'Review finished.'}]}},
    {type:'agent_end',willRetry:false}, {type:'agent_settled',aborted:false}]) console.log(JSON.stringify(event));
}
