import test from 'node:test';
import assert from 'node:assert/strict';
import {win32} from 'node:path';
import {runProcess} from '../src/process.ts';
import {resolveSwift,swiftEnvironment} from '../src/swift-environment.ts';

const root='C:\\Program Files\\Swift';
const bin=root+'\\Toolchains\\6.4.4+Asserts\\usr\\bin';
const exe=bin+'\\swift.exe';
const sdk=root+'\\Platforms\\6.4.4\\Windows.platform\\Developer\\SDKs\\Windows.sdk';
const runtime=root+'\\Runtimes\\6.4.4\\usr\\bin';
const files=new Set([exe,win32.join(runtime,'swiftCore.dll'),win32.join(sdk,'usr/lib/swift/windows/Swift.swiftmodule')]);
const exists=(p:string)=>files.has(p);

test('a pinned Windows toolchain finds matching SDK and runtime despite a stale parent',()=>{
  const env={Path:'C:\\Old',sdkroot:'C:\\OldSDK',OTHER:'kept'};
  const result=resolveSwift(exe,env,[],exists);
  assert.equal(result.executable,exe);
  assert.equal(result.blocker,undefined);
  assert.equal(result.env?.SDKROOT,sdk);
  assert.equal(result.env?.PATH,[bin,runtime,env.Path].join(';'));
  assert.equal(result.env?.OTHER,'kept');
  assert.equal(result.env?.Path,undefined);
  assert.equal(result.env?.sdkroot,undefined);
  assert.deepEqual(env,{Path:'C:\\Old',sdkroot:'C:\\OldSDK',OTHER:'kept'});
});

test('current user and machine settings supply only validated Swift paths, never a replacement for an absolute pin',()=>{
  const env={PATH:'C:\\Original'};
  const settings=[{path:'C:\\Unrelated;'+bin,sdk},{path:runtime}];
  const found=resolveSwift('swift',env,settings,exists);
  assert.equal(found.executable,exe);
  assert.equal(found.env?.PATH,[bin,runtime,env.PATH].join(';'));
  const missing=resolveSwift('C:\\Absent\\swift.exe',env,settings,exists);
  assert.equal(missing.executable,'C:\\Absent\\swift.exe');
  assert.ok(missing.blocker);
  assert.match(resolveSwift(exe,env,[],p=>p===exe).blocker!,/SDKROOT|runtime/);
  assert.ok(resolveSwift('swift',{},[{path:'relative;.;\\\\host\\Share'}],()=>true).blocker);
});

test('a custom Windows Swift installation can use a refreshed SDK and runtime without replacing unrelated paths',()=>{
  const compiler='C:\\Standalone\\swift.exe';
  const result=resolveSwift(compiler,{PATH:'C:\\Old',SDKROOT:'C:\\Broken'},
    [{sdk,path:'C:\\Other'},{path:runtime}],p=>p===compiler||exists(p));
  assert.equal(result.executable,compiler);
  assert.equal(result.env?.SDKROOT,sdk);
  assert.equal(result.env?.PATH,['C:\\Standalone',runtime,'C:\\Old'].join(';'));
});

test('non-Swift commands and workspace launchers never import user settings',async()=>{
  for(const executable of ['node','./swift','other-swift.exe']){
    assert.deepEqual(await swiftEnvironment(executable),{executable});
  }
});

test('process environment overrides are private to the launched child',async()=>{
  let value='';
  const result=await runProcess({executable:process.execPath,cwd:process.cwd(),
    argv:['-e','process.stdout.write(process.env.CHECK_CHILD_ONLY ?? "absent")'],
    env:{...process.env,CHECK_CHILD_ONLY:'child'}},new AbortController().signal,{onStdout:b=>value+=b});
  assert.equal(result.code,0);
  assert.equal(value,'child');
  assert.equal(process.env.CHECK_CHILD_ONLY,undefined);
});
