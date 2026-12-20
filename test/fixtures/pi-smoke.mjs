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
const method = process.argv[2] ? 'Superpowers' : 'plan-only';
const guided = method === 'Superpowers';
const taskPlan = {tasks:[{id:'one',requirements:'write demo.txt and verify with `node --test`',scope:['demo.txt'],acceptance:['scripted'],dependsOn:[],checks:['unit']}],completion:['done'],finalChecks:['unit']};
let requests = 0, reviewer = false, failure, exerciseBlocker = false, reviewBlocked = true, omitDecision = guided;
const submissions = [];
const stages = [];
const server = createServer(async (req,res) => {
  try {
    const body = JSON.parse(await text(req));
    const content = body.messages.find(m=>m.role==='user').content;
    const prompt = typeof content === 'string' ? content : content.map(p=>p.text).join('');
    const proposal = body.tools?.[0]?.function.name;
    if (proposal === 'submit_plan' || proposal === 'suggest_models') {
      submissions.push(proposal);
      assert.equal(body.tools.length,1);
      assert.doesNotMatch(prompt,/Return JSON|to a JSON object|Shape:/i);
      const binding = {provider:'fixture',id:'demo'};
      const data = proposal === 'submit_plan' ? taskPlan : {roles:{worker:binding,reviewer:binding},rationale:'Fixture only'};
      return respond(res,{role:'assistant',content:'Here is my proposal.',tool_calls:[{index:0,id:'proposal',type:'function',function:{name:proposal,arguments:JSON.stringify(data)}}]},true);
    }
    const worker = prompt.includes('assigned implement agent');
    const architect=prompt.includes('assigned architect agent');
    const key = {stage:architect?'architect':worker ? 'implement' : prompt.includes('assigned final agent') ? 'final' : 'review'};
    assert.doesNotMatch(prompt,/Return one JSON|JSON response contract|attemptId/);
    assert.ok(body.tools.some(t=>t.function.name==='report_blocker'));
    assert.equal(body.tools.some(t=>t.function.name==='approve_task'),!worker&&!architect);
    assert.equal(body.tools.some(t=>t.function.name==='request_evidence'),!worker&&!architect);
    if (architect) {
      assert.match(prompt,/How to assess the interface/);
      assert.ok(body.tools.every(t=>['read','grep','ls','find','guide_task','report_blocker'].includes(t.function.name)));
    }
    if (++requests === 1) return; // Keep the first assignment pending until /pause cancels Pi.
    if (requests===2) {
      assert.ok(worker);
      return respond(res,{role:'assistant',content:'Done.'},false); // No write, not a blocker.
    }
    if (requests===3) {
      assert.ok(worker);
      assert.match(prompt,/no changes.*editing tools/i);
    }
    if (stages.at(-1) !== key.stage) stages.push(key.stage);
    if (key.stage === 'final') {
      assert.ok(prompt.includes('+scripted'));
      assert.ok(!prompt.includes('"reReview":'), 'Final reviewer received unrelated task-stage templates');
    }
    const tool = !body.messages.some(m=>m.role==='tool') && !(omitDecision && !worker);
    if(omitDecision && !worker) omitDecision=false;
    if (key.stage === 'review') {
      reviewer = true;
      assert.ok(prompt.includes('+scripted'));
      assert.ok(prompt.includes('unit passed'));
      assert.ok(body.tools.every(t=>['read','grep','ls','find','approve_task','request_changes','request_evidence','ask_architect','report_blocker'].includes(t.function.name)));
    }
    const result = worker ? 'I wrote demo.txt. Ready for review.' : 'The change meets the requirements.';
    const ask=guided && key.stage==='review' && !reviewBlocked && !prompt.includes('Preserve the interface');
    if(ask) assert.ok(body.tools.some(t=>t.function.name==='ask_architect'));
    const fn = architect ? {name:'guide_task',arguments:JSON.stringify({message:'Preserve the interface'})}
      : ask ? {name:'ask_architect',arguments:JSON.stringify({message:'How to assess the interface?'})}
      : !worker && reviewBlocked ? {name:'report_blocker',arguments:JSON.stringify({reason:'Device access required'})}
      : !worker ? {name:'approve_task',arguments:'{}'} : exerciseBlocker ? {name:'report_blocker',arguments:JSON.stringify({reason:'Device confirmation needed'})} : {name:'write',arguments:JSON.stringify({path:'demo.txt',content:'scripted\n'})};
    const delta = tool ? {role:'assistant',tool_calls:[{index:0,id:'call_worker',type:'function',function:fn}]} : {role:'assistant',content:result};
    respond(res,delta,tool);
  } catch (e) { failure=e; res.writeHead(400); res.end(); }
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
  const filename = guided ? 'plan.md' : 'plan.json';
  const source = join(f.root,filename);
  await writeFile(source, guided ? 'Write demo.txt containing scripted. Run `node --test`.' : JSON.stringify(taskPlan));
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
      else if (e.method==='select') response.value=['Resume','Accept',guided?'Autonomous':'Bounded',guided ? 'Recommend' : 'Manual','None',method,'fixture/demo'].find(v=>e.options.includes(v)) ?? e.options[0];
      else if (e.method==='input') response.value=source;
      else continue;
      send(response);
    }
  });
  async function until(predicate) {
    for(let i=0;i<500;i++) {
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
  if (process.argv[2]) assert.ok(commands.some(c=>c.name==='skill:subagent-driven-development'));
  await command('config','setup');
  assert.equal(await git(f.root,'ls-tree','--name-only','HEAD'),'');
  await command('plan',`validate ${source}`);
  assert.ok(notes.some(n=>n.includes(`tasks · ${method}`)));
  assert.equal(requests,0);
  assert.deepEqual(submissions,guided ? ['suggest_models','submit_plan'] : []);
  await command('start',`start ${source}`);
  await until(()=>requests===1);
  await command('status','status');
  assert.ok(notes.some(n=>n.includes('running')&&n.includes('implement')));
  assert.ok(widgets.some(w=>w.includes('fixture/demo')));
  await command('pause','pause');
  await until(()=>notes.some(n=>n.startsWith('paused')));
  await command('resume','resume');
  await until(()=>requests>=3);
  if (guided) await until(()=>reviewer);
  await until(()=>notes.some(n=>n.startsWith('blocked')));
  assert.match(notes.at(-1),/Reviewer reported a blocker: Device access required/);
  reviewBlocked=false;
  notes.length=0;
  await command('retry-review-blocker','resume');
  if (guided) {
    await until(()=>stages.includes('architect'));
    await until(()=>stages.includes('final'));
  }
  await until(()=>notes.some(n=>n.startsWith('complete') || n.startsWith('blocked') || n.startsWith('interrupted')));
  assert.ok(reviewer && notes.some(n=>n.startsWith('complete')));
  assert.deepEqual(submissions,guided ? ['suggest_models','submit_plan'] : []);
  assert.deepEqual(stages,method==='plan-only'?['implement','review']:['implement','review','architect','review','final']);
  const branch = await git(f.root,'branch','--format=%(refname:short)','--list','orchestrate/*');
  assert.equal(await git(f.root,'show',`${branch}:demo.txt`),'scripted');
  assert.equal(await git(f.root,'status','--porcelain'),`?? ${filename}`);
  exerciseBlocker = true;
  stages.length = 0;
  await command('blocker',`start ${source}`);
  await until(()=>notes.some(n=>n.startsWith('blocked')));
  assert.match(notes.at(-1),/Worker reported a blocker: Device confirmation needed/);
  assert.deepEqual(stages,['implement']);
  console.log(`PASS: ${requests + submissions.length} scripted HTTP requests, submissions: ${submissions.join(', ') || 'manual'}, original unchanged, ${branch}`);
} finally {
  if(child && child.exitCode===null) {
    const closed=once(child,'close'); child.stdin.end();
    const timer = setTimeout(()=>child.kill('SIGKILL'), 10000);
    await closed; clearTimeout(timer);
  }
  server.closeAllConnections(); server.close();
  await f.cleanup();
}
