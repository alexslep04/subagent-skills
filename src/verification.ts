import {testReader} from './evidence.ts';
import {mkdir,mkdtemp} from 'node:fs/promises';
import {basename,dirname,join} from 'node:path';
import {stripVTControlCharacters} from 'node:util';
import {checkPath,prepareCheck,swiftScratch,swiftTest,testCounts,toolchainIssue} from './checks.ts';
import {diagnosticReader} from './diagnostics.ts';
import {inspect,type Snapshot,type Workspace} from './git.ts';
import {runProcess,type ProcessHooks,type ProcessSpec} from './process.ts';
import type {RunContext} from './run.ts';

type Result =
  | {kind:'passed';tests:ReturnType<ReturnType<typeof testReader>['finish']>;counts?:ReturnType<typeof testCounts>}
  | {kind:'unavailable';reason:string}
  | {kind:'error';reason:string}
  | {kind:'failed';code:number;diagnostic?:string;counts?:ReturnType<typeof testCounts>};
type Attempt=Result | {kind:'cache';reason:string} | {kind:'toolchain';reason:string};

// Each retry has separate bounded readers. Never reuse diagnostics from a
// previous attempt, log environment values or treat output as proof of a pass.
async function attempt(command:typeof runProcess,spec:ProcessSpec,signal:AbortSignal,hooks:ProcessHooks,requested?:string):Promise<Attempt> {
  const tests=testReader(requested);
  const {executable}=spec;
  const swift=swiftTest(spec);
  let issue:string|undefined,diagnostic:string|undefined;
  let cache=false;
  const tails={stdout:'',stderr:''};
  function watch(stream:keyof typeof tails,activity?:(chunk:Buffer)=>void) {
    const read=diagnosticReader();
    return (chunk:Buffer)=>{
      activity?.(chunk);
      const part=chunk.toString('utf8');
      tests[stream](part);
      diagnostic ??= read(part);
      const text=tails[stream].slice(-512)+part;
      issue ??= toolchainIssue(executable,text);
      if (swift && /(?:build\.db|build database).{0,180}(?:malformed|corrupt|database is locked)|PCH was compiled with module cache path|module file .{1,300} is out of date and needs to be rebuilt/i.test(stripVTControlCharacters(text))) cache=true;
      tails[stream]=(tails[stream]+part).slice(-8192);
    };
  }
  let exit;
  try {
    exit=await command(spec,signal,{...hooks,onStdout:watch('stdout',hooks.onStdout),onStderr:watch('stderr',hooks.onStderr)});
  } catch(error) {
    const {syscall,code}=error as NodeJS.ErrnoException;
    if (!signal.aborted && syscall?.startsWith('spawn ') && (code==='ENOENT' || code==='EACCES')) {
      return {kind:'unavailable',reason:'Cannot launch the approved executable. Check its installation and permissions.'};
    }
    throw error;
  }
  if (exit.state==='recovery-required') throw Error('recovery-required');
  signal.throwIfAborted();
  if (exit.state!=='exited' || exit.signal || exit.code===null) return {kind:'error',reason:'Check interrupted'};
  const stdout=stripVTControlCharacters(tails.stdout),stderr=stripVTControlCharacters(tails.stderr);
  const counts=testCounts(stdout,exit.code===0) ?? testCounts(stderr,exit.code===0);
  if (exit.code===0) return {kind:'passed',tests:tests.finish(),counts};
  issue ??= toolchainIssue(executable,'',exit.code);
  if (issue) return {kind:'toolchain',reason:issue};
  if (cache) return {kind:'cache',reason:'Swift build cache unavailable. Inspect the scratch directory and retry verification.'};
  diagnostic ??= diagnosticReader()(stderr,true) ?? diagnosticReader()(stdout,true);
  if (swift && !counts && !diagnostic) {
    if (/XCTAssert\w* failed|Test Case .{1,300} failed|Test .{1,300} recorded an issue/i.test(stdout+'\n'+stderr)) {
      diagnostic='Swift test assertion failed';
    } else {
      return {kind:'unavailable',reason:'Swift exited '+exit.code+' without an identifiable compiler or test failure. Inspect the approved check before retrying.'};
    }
  }
  return {kind:'failed',code:exit.code,counts,diagnostic};
}

export async function verify(ctx:RunContext,ws:Workspace,check:RunContext['checks'][string],before:Snapshot,
    signal:AbortSignal,hooks:ProcessHooks,requested?:string):Promise<Result> {
  const cwd=ws.path;
  let scratch=swiftScratch(check);
  let prepared=await prepareCheck(check,ctx.environment);
  for (let retry=0;;retry++) {
    signal.throwIfAborted();
    if (prepared.blocker) return {kind:'unavailable',reason:prepared.blocker};
    if (!await checkPath(cwd,check)) return {kind:'error',reason:'unsafe package or project path'};
    const {executable,env,argv}=prepared;
    const spec={executable,env,cwd,argv:scratch?[...argv,'--scratch-path',scratch]:argv};
    const result=await attempt(ctx.command ?? runProcess,spec,signal,hooks,requested);
    if (result.kind!=='cache' && result.kind!=='toolchain') return result;
    const stop={kind:'unavailable' as const,reason:result.reason};
    if (retry || !swiftTest(check)) return stop;
    const current=await inspect(ws,before.base,false);
    if (current.tree!==before.tree || current.head!==before.head) return {kind:'error',reason:'Workspace changed during verification'};
    if (result.kind==='cache') {
      // Never remove or replace a user's cache, or override explicit flags.
      if (!scratch || !await checkPath(cwd,check)) return stop;
      try {
        await mkdir(dirname(join(cwd,scratch)),{recursive:true});
        const fresh=await mkdtemp(join(cwd,scratch)+'-');
        scratch=dirname(scratch).replaceAll('\\','/')+'/'+basename(fresh);
      } catch { return stop; }
    } else {
      const fresh=await prepareCheck(check,ctx.environment);
      if (fresh.executable!==executable || !fresh.env ||
          (fresh.env.SDKROOT===env?.SDKROOT && fresh.env.PATH===env?.PATH)) return stop;
      prepared=fresh;
    }
  }
}
