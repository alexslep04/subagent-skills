import {resolve,relative} from 'node:path';
import type {RunContext} from './run.ts';
import {ordinaryPath} from './paths.ts';
import {git,inScope,type Snapshot,type Workspace} from './git.ts';
import type {State} from './loop.ts';

// The plan is never widened. This list belongs to one tree, not a directory,
// a model, or a later task. Git supplies paths and modes, not the worker.
export function additionalPaths(state:State,snapshot:Snapshot) {
  const task=state.task;
  return task?snapshot.paths.filter(p=>!inScope(p,task.scope)):[];
}

export const adaptiveNotice='Autonomous: planned paths guide implementation. Required checks and independent review cover additional ordinary project files. Engineering questions may share task context and diff with the configured architect (otherwise a fresh reviewer session).';

// Inferred scope may not rewrite build, deployment, agent or access policy.
const controls=new Set([
  'agents.md','claude.md','gemini.md','makefile','jenkinsfile','procfile','cmakelists.txt',
  'package.swift','package.resolved','cargo.toml','go.mod','go.sum','go.work','package.json',
  'package-lock.json','pnpm-workspace.yaml','pyproject.toml','setup.py','pom.xml','gradlew',
]);
function protectedPath(path:string) {
  if (!ordinaryPath(path)) return true;
  const parts=path.split('/');
  const name=parts.pop()!;
  return controls.has(name.toLowerCase()) ||
    parts.some(p=>/^(?:node_modules|vendor|build|dist|target|coverage|__pycache__|hooks|workflows|deploy|infra|migrations?)$/i.test(p)) ||
    /^(?:Dockerfile.*|requirements.*\.txt|.*\.config\..+|id_.+|.*(?:credentials?|secrets?)(?:\..+)?)$/i.test(name) ||
    /\.(?:env|pem|p12|pfx|key|jks|keystore|kdbx|crt|lock|exe|dll|so|dylib|cmd|bat|ps1|sh|gradle|csproj|pbxproj|log|db|sqlite|zip|tar|gz)$/i.test(name);
}

export type ScopeCheck={extra:string[];blocked:string[];modified:boolean};
export async function assessScope(ws:Workspace,state:State,snapshot:Snapshot,
    context?:Pick<RunContext,'sourcePaths'|'checks'>):Promise<ScopeCheck> {
  const extra=additionalPaths(state,snapshot);
  const deny={extra,blocked:extra,modified:false};
  if (!extra.length || !state.autonomy || !state.task?.checks.length ||
      snapshot.head!==snapshot.base || extra.length>128 || extra.join(' ').length>20000 || extra.some(p=>p.length>512)) return deny;
  const pinned=new Set((context?.sourcePaths??[]).map(p=>p.toLowerCase()));
  for(const {executable,argv} of Object.values(context?.checks??{})) {
    for(const arg of [executable,...argv]) {
      const value=arg.replace(/^--[\w-]+=/,'');
      for (const root of [ws.path,ws.root]) {
        pinned.add(relative(root,resolve(ws.path,value)).replaceAll('\\','/').toLowerCase());
      }
    }
  }
  const blocked=extra.filter(p=>protectedPath(p)||pinned.has(p.toLowerCase()));
  if (blocked.length) return {...deny,blocked};
  // Require whole, regular, non-executable text. No removal, link, gitlink,
  // binary patch, executable bit change, or unbounded blob under inferred scope.
  const raw=(await git(ws.path,['diff','--raw','--no-renames','--no-ext-diff','--no-textconv',
    '-z',snapshot.base,snapshot.tree,'--'])).split('\0');
  const modes=new Map<string,string>();
  for(let i=0;i+1<raw.length;i+=2) modes.set(raw[i+1]!,raw[i]!);
  const sizes=(await git(ws.path,['ls-tree','-r','-l','-z',snapshot.tree,'--',...extra])).split('\0');
  let total=0;
  const blobs=new Map<string,string>();
  for(const entry of sizes) {
    const file=/^100644 blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(entry);
    if (!file) continue;
    total+=Number(file[2]);
    blobs.set(file[3]!,file[1]!);
  }
  if (total>2*1024*1024) return deny;
  let modified=false;
  for(const p of extra) {
    const mode=modes.get(p)??'',blob=blobs.get(p);
    if (!blob || !/^:(?:000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(mode)) {
      blocked.push(p);continue;
    }
    modified ||= mode.endsWith(' M');
    const text=await git(ws.path,['cat-file','blob',blob]);
    if (/[\x00\ufffd]|-----BEGIN [^-\n]*PRIVATE KEY-----|(?:github_pat_|gh[pousr]_|AKIA|sk-)[\w-]{16,}/.test(text)) blocked.push(p);
  }
  return {extra,blocked,modified};
}
