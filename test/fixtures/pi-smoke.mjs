// Real Pi CLI + RPC UI, disposable Git repository and scripted local HTTP responses only.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getPackageDir } from '@earendil-works/pi-coding-agent';
import { repo, git } from './repo.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = join(getPackageDir(), 'dist', 'cli.js');
const f = await repo(true);
const agentDir = join(f.dir,'agent');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|pathext|systemroot|windir|comspec|temp|tmp|lang|localappdata|appdata)$/i.test(key)));
Object.assign(env, { HOME:f.dir, USERPROFILE:f.dir, PI_CODING_AGENT_DIR:agentDir, PI_OFFLINE:'1', NO_PROXY:'127.0.0.1' });
const options = { cwd:f.root, env, windowsHide:true };
let failure, requests=0;
const stages=[];
const server=createServer(async(req,res)=>{
  try {
    const body=JSON.parse(await text(req));
    const content=body.messages.find(m=>m.role==='user').content;
    const prompt=typeof content==='string'?content:content.map(p=>p.text).join('');
    const worker=prompt.includes('You are the implementation worker');
    const tools=body.tools.map(t=>t.function.name);
    assert.equal(tools.includes('approve_task'),!worker);
    assert.equal(tools.includes('write'),worker);
    assert.ok(!tools.includes('request_evidence')&&!tools.includes('ask_architect'));
    requests++;
    if(body.messages.some(m=>m.role==='tool'))
      return respond(res,{role:'assistant',content:worker?'Checked the scripted file.':'Review finished.'},false);
    stages.push(worker?'worker':'reviewer');
    const second=prompt.includes('Task 2:');
    if(stages.length===3) assert.match(prompt,/correct spelling/);
    if(!worker) {
      assert.match(prompt,/Checked the scripted file/);
      assert.ok(prompt.includes(stages.length===2?'+scriped':'+scripted'));
      assert.ok(tools.every(t=>['read','grep','find','ls','approve_task','request_changes','report_blocker'].includes(t)));
    }
    const fn=worker?{name:'write',arguments:JSON.stringify({path:second?'second.txt':'demo.txt',
      content:stages.length===1?'scriped\n':'scripted\n'})}
      :stages.length===2?{name:'request_changes',arguments:JSON.stringify({feedback:'correct spelling'})}
      :{name:'approve_task',arguments:'{}'};
    respond(res,{role:'assistant',tool_calls:[{index:0,id:'call_'+requests,type:'function',function:fn}]},true);
  } catch(e) {failure=e;res.writeHead(400);res.end();}
});
function respond(res,delta,tool) {
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for (const choice of [{index:0,delta,finish_reason:null},{index:0,delta:{},finish_reason:tool?'tool_calls':'stop'}]) {
      res.write(`data: ${JSON.stringify({id:'chatcmpl-test',model:'demo',object:'chat.completion.chunk',created:1,choices:[choice]})}\n\n`);
    }
    res.end('data: [DONE]\n\n');
}
server.listen(0,'127.0.0.1');
await once(server,'listening');
let child;
try {
  await mkdir(agentDir);
  const config = { providers: { fixture: { baseUrl:`http://127.0.0.1:${server.address().port}/v1`, api:'openai-completions',apiKey:'dummy',models:[{id:'demo',name:'Demo',reasoning:false,contextWindow:32000,maxTokens:2048}] } } };
  await writeFile(join(agentDir,'models.json'), JSON.stringify(config));
  const filename='plan.md';
  const source=join(f.root,filename);
  await writeFile(source,'# Scripted plan\n## Task 1: write demo.txt containing scripted\n## Task 2: write second.txt containing scripted');
  for (const path of [root,...process.argv.slice(2).map(p=>resolve(p))]) {
    await promisify(execFile)(process.execPath,[cli,'install',path],{...options,timeout:25000});
  }
  child = spawn(process.execPath,[cli,'--mode','rpc','--no-session','--no-mcp','--model','fixture/demo'],options);
  const send = (msg) => child.stdin.write(JSON.stringify(msg)+'\n');
  const notes = [], widgets = [];
  const responses = new Map();
  let pending = '';
  child.stderr.on('data',chunk=>process.stderr.write(chunk));
  child.stdout.setEncoding('utf8').on('data',chunk=>{
    const rows = (pending+chunk).split('\n'); pending=rows.pop();
    for (const row of rows) {
      const e = JSON.parse(row);
      if (e.type === 'response') { responses.set(e.id,e); continue; }
      if (e.type !== 'extension_ui_request') continue;
      if (e.method==='notify') { notes.push(e.message); console.log(e.message); if(e.notifyType==='error') failure=Error(e.message); continue; }
      if (e.method==='setWidget') { if(e.widgetLines) widgets.push(...e.widgetLines); continue; }
      const response = {type:'extension_ui_response',id:e.id};
      if (e.method==='confirm') response.confirmed = true;
      else if (e.method==='editor') { failure=Error('Unexpected JSON editor'); response.cancelled=true; }
      else if (e.method==='select') response.value=e.options.find(v=>v==='fixture/demo')??e.options[0];
      else if (e.method==='input') response.value='3';
      else continue;
      send(response);
    }
  });
  async function until(predicate) {
    for(let i=0;i<3000;i++) {
      if(failure) throw failure;
      if(predicate()) return;
      if(child.exitCode !== null) throw Error('Pi exited early');
      await wait(60);
    }
    throw Error(`Timeout: requests=${requests}, widget=${widgets.at(-1)}, last=${notes.at(-1)}`);
  }
  async function command(id, action) {
    send(action ? {type:'prompt',message:`/orchestrate ${action}`,id} : {type:'get_commands',id});
    await until(()=>responses.has(id));
    const r=responses.get(id); assert.ok(r.success,r.error); return r.data;
  }
  const {commands} = await command('list');
  assert.equal(commands.filter(c=>c.name==='orchestrate').length,1);
  await command('config','setup');
  await command('plan','validate '+source);
  assert.ok(notes.some(n=>n.includes('Validated 2 tasks')));
  assert.equal(requests,0);
  await command('start','start '+source);
  await until(()=>notes.some(n=>/^(complete|paused)/.test(n)));
  assert.match(notes.at(-1),/^complete/);
  assert.deepEqual(stages,['worker','reviewer','worker','reviewer','worker','reviewer']);
  const branch=await git(f.root,'branch','--format=%(refname:short)','--list','orchestrate/*');
  assert.equal(await git(f.root,'rev-list','--count','HEAD..'+branch),'2');
  for(const path of ['demo.txt','second.txt']) assert.equal(await git(f.root,'show',branch+':'+path),'scripted');
  assert.equal(await git(f.root,'status','--porcelain'),'?? plan.md');
  console.log('PASS: two approved checkpoints, one revision, original unchanged');
} finally {
  if(child && child.exitCode===null) {
    const closed=once(child,'close'); child.stdin.end();
    const timer = setTimeout(()=>child.kill('SIGKILL'), 10000);
    await closed; clearTimeout(timer);
  }
  server.closeAllConnections(); server.close();
  await f.cleanup();
}
