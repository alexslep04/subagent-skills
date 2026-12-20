import {execFile} from 'node:child_process';
import {statSync} from 'node:fs';
import {win32} from 'node:path';
import {promisify} from 'node:util';

type Settings={path?:string;sdk?:string};
export type SwiftEnvironment={executable:string;env?:NodeJS.ProcessEnv;blocker?:string};
const local=(p:string)=>/^[a-z]:[\\/]/i.test(p) && !p.includes(';');
const split=(value='')=>value.split(';').filter(local);
const key=(env:NodeJS.ProcessEnv,name:string)=>Object.keys(env).find(k=>k.toUpperCase()===name);
const installed=(p:string)=>{try{return statSync(p).isFile() || p.endsWith('.swiftmodule') && statSync(p).isDirectory();}catch{return false;}};

// Resolve only the approved compiler and Swift components, not a new shell
// environment. Windows treats Path/PATH as aliases; Node sorts duplicate keys.
export function resolveSwift(executable:string,parent:NodeJS.ProcessEnv,settings:Settings[],
    exists=installed):SwiftEnvironment {
  const path=parent[key(parent,'PATH') ?? 'PATH'] ?? '';
  const current=split(path);
  const configured=settings.flatMap(s=>split(s.path));
  const bare=/^swift(?:\.exe)?$/i.test(executable);
  const resolved=bare ? [...current,...configured].map(dir=>win32.join(dir,'swift.exe')).find(exists) : executable;
  if (!resolved || !exists(resolved)) return {executable,blocker:'Approved Swift executable unavailable. Check the installed toolchain.'};
  if (!local(resolved)) return {executable:resolved};
  const bin=win32.dirname(resolved);
  const layout=/^(.*)\\Toolchains\\(\d+\.\d+(?:\.\d+)?)(?:\+[^\\]+)?\\usr\\bin$/i.exec(bin);
  const sdks:string[]=[],runtimes:string[]=[];
  if (layout) {
    const [,root,version]=layout;
    sdks.push(win32.join(root!,'Platforms',version!,'Windows.platform/Developer/SDKs/Windows.sdk'));
    runtimes.push(win32.join(root!,'Runtimes',version!,'usr/bin'));
  }
  sdks.push(...settings.map(s=>s.sdk ?? ''),parent[key(parent,'SDKROOT') ?? 'SDKROOT'] ?? '');
  runtimes.push(bin,...configured,...current);
  const sdk=sdks.find(p=>local(p) && exists(win32.join(p,'usr/lib/swift/windows/Swift.swiftmodule')));
  const runtime=runtimes.find(p=>exists(win32.join(p,'swiftCore.dll')));
  if (layout && (!sdk || !runtime)) return {executable:resolved,
    blocker:'Swift SDK or runtime missing. Repair SDKROOT and the Swift runtime PATH, then resume.'};
  const env={...parent};
  for (const name of Object.keys(env)) {
    if (name.toUpperCase()==='PATH' || (sdk && name.toUpperCase()==='SDKROOT')) delete env[name];
  }
  if (sdk) env.SDKROOT=sdk;
  const prefix=[...new Set([bin,...(runtime?[runtime]:[])])];
  env.PATH=[...prefix,...path.split(';').filter(p=>p && !prefix.includes(p))].join(';');
  return {executable:resolved,env};
}

async function windowsSettings():Promise<Settings[]> {
  const system=win32.join(process.env.SystemRoot ?? 'C:\\Windows','System32');
  try {
    // Fixed script, no project input, no profiles. Never log or checkpoint its output.
    const {stdout}=await promisify(execFile)(win32.join(system,'WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; 'User','Machine' | ForEach-Object { @{sdk=[Environment]::GetEnvironmentVariable('SDKROOT',$_);path=[Environment]::GetEnvironmentVariable('Path',$_)} } | ConvertTo-Json -Compress"],
      {cwd:system,windowsHide:true,timeout:5000,maxBuffer:256*1024});
    const entries=JSON.parse(stdout.replace(/^\uFEFF/,''));
    if (Array.isArray(entries)) return entries.map(s=>({path:s.path??'',sdk:s.sdk??''}));
  } catch { /* Matching installation and inherited settings may still suffice. */ }
  return [];
}

export async function swiftEnvironment(executable:string):Promise<SwiftEnvironment> {
  if (process.platform!=='win32' || !/^swift(?:\.exe)?$/i.test(win32.basename(executable)) ||
      (!win32.isAbsolute(executable) && win32.basename(executable)!==executable)) return {executable};
  return resolveSwift(executable,process.env,await windowsSettings());
}
