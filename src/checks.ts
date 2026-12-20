import { stripVTControlCharacters } from 'node:util';
import { swiftEnvironment } from './swift-environment.ts';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import type { Project } from './setup.ts';

type Checks = Project['checks'];
// Never split user/model text into shell arguments. These are proposals, shown at launch.
const runners = new Map<string, Checks[string]>([
  ['node --test', { executable:'node', argv:['--test'] }],
  ['npm test', process.platform === 'win32'
    ? { executable:process.execPath, argv:[join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),'test'] }
    : { executable:'npm', argv:['test'] }],
  ['pytest', { executable:'pytest', argv:[] }],
  ['cargo test', { executable:'cargo', argv:['test'] }],
  ['go test ./...', { executable:'go', argv:['test','./...'] }],
]);

type Check = Checks[string];

// Probe files, never execute a project command during validation.
function installed(executable: string) {
  const paths = isAbsolute(executable) ? [executable] :
    (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir,executable));
  return paths.some(path => {
    try {
      const file = process.platform === 'win32' && !/\.(exe|com)$/i.test(path) ? path+'.exe' : path;
      accessSync(file,constants.X_OK);
      return statSync(file).isFile();
    } catch { return false; }
  });
}

// A summary is a retry hint only. It never overrides the exit code or review.
export function testCounts(text:string,includeSuccess=false) {
  let total=0,failed=0;
  for (const line of text.split(/\r?\n/)) {
    const swift=/^\s*Executed (\d+) tests?, with (\d+) failures?\b/.exec(line);
    const jest=/^Tests:\s+(\d+) failed,.*? (\d+) total\s*$/.exec(line);
    const pytest=/^=*\s*(\d+) failed, (\d+) passed in [\d.]+s[ =]*$/.exec(line);
    const tap=/^(?:#|ℹ) (tests|fail) (\d+)\s*$/.exec(line);
    if (swift) { total=Number(swift[1]); failed=Number(swift[2]); }
    if (jest) { total=Number(jest[2]); failed=Number(jest[1]); }
    if (pytest) { failed=Number(pytest[1]); total=failed+Number(pytest[2]); }
    if (tap?.[1]==='tests') {total=Number(tap[2]);failed=-1;}
    if (tap?.[1]==='fail') failed=Number(tap[2]);
  }
  if (Number.isSafeInteger(total) && total>0 && (failed>0 || (includeSuccess && failed===0)) && failed<=total) return {total,failed};
}

// Only recognize tool startup diagnostics here. The verifier separately
// handles compiler errors, assertions and unexplained exits. Never echo logs.
export function toolchainIssue(executable:string, output:string, exitCode?:number):string | undefined {
  const tool = executable.split(/[\\/]/).at(-1)!.toLowerCase().replace(/\.exe$/,'');
  output=stripVTControlCharacters(output);
  // Windows STATUS_DLL_NOT_FOUND may be returned by Swift itself or
  // reported by SwiftPM when it launches the test executable.
  if (tool==='swift' && (exitCode===3221225781 || exitCode===-1073741515 ||
      /\b(?:exit code|exit status|signal code)[: ]+(?:0xc0000135|3221225781|-1073741515)\b/i.test(output))) {
    return 'Swift runtime DLL missing. Check the Windows runtime and PATH, then resume.';
  }
  if (tool==='swift' && /error: unable to load standard library for target|Missing or empty JSON output from manifest compilation|error while loading shared libraries: libswift/i.test(output)) {
    return 'Swift toolchain unavailable. Check SDKROOT and PATH, then resume.';
  }
  if (tool==='xcodebuild' && /invalid active developer path|requires Xcode, but active developer directory|SDK "iphonesimulator" cannot be located/i.test(output)) {
    return 'Xcode toolchain unavailable. Check the active developer directory and simulator SDK.';
  }
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type Host = { platform: string; simulator?: string; installed: typeof installed };
export function readyCheck({executable,argv}: Check, host: Host = {
  platform:process.platform, simulator:process.env.SIMULATOR_UDID, installed,
}): { argv: string[]; blocker?: string } {
  const xcode = executable === 'xcodebuild' || executable.endsWith('/xcodebuild');
  if (xcode && host.platform !== 'darwin') return {argv, blocker:'xcodebuild requires macOS with Xcode and an iOS simulator'};
  if ((isAbsolute(executable) || !/[\\/]/.test(executable)) && !host.installed(executable)) {
    return {argv, blocker:`Install ${executable} or correct its path in project settings`};
  }
  if (xcode && argv.includes('platform=iOS Simulator,id=$SIMULATOR_UDID')) {
    const id = host.simulator;
    if (!id || !uuid.test(id)) {
      return {argv, blocker:'Set SIMULATOR_UDID to an available iOS simulator UUID before launching Pi'};
    }
    return {argv:argv.map(arg => arg === 'platform=iOS Simulator,id=$SIMULATOR_UDID' ? 'platform=iOS Simulator,id='+id : arg)};
  }
  return {argv};
}

const relative = (path: string) => path.split('/').every(part => /^[\w][\w.-]*$/.test(part) && !part.endsWith('.'));
const swift = (path = ''): Check => ({ executable:'swift', argv:path ? ['test','--package-path',path] : ['test'] });

export async function prepareCheck(check:Check,environment=swiftEnvironment) {
  const {executable,env,blocker}=await environment(check.executable);
  const ready=readyCheck({...check,executable});
  return {executable,env,argv:ready.argv,blocker:blocker ?? ready.blocker};
}

export function swiftTest(check:Check) {
  return /(?:^|[\\/])swift(?:\.exe)?$/i.test(check.executable) && check.argv[0]==='test';
}

// Only augment the standard forms. Never reinterpret custom SwiftPM flags.
export function swiftScratch(check:Check,platform:NodeJS.Platform=process.platform) {
  if (!swiftTest(check)) return;
  const {argv}=check;
  const suffix='.build/pi-'+platform;
  if (argv.length===1) return suffix;
  if (argv.length===3 && argv[1]==='--package-path' && relative(argv[2]!)) return argv[2]+'/'+suffix;
}

// Missing components are expected in greenfield plans. Recheck in the worker tree before spawn.
export async function checkPath(root: string, {executable,argv}: Check): Promise<boolean> {
  const scratch=swiftScratch({executable,argv});
  if (scratch) {
    let dir=root;
    for (const part of scratch.split('/')) {
      dir=join(dir,part);
      try { if (!(await lstat(dir)).isDirectory()) return false; }
      catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') break; return false; }
    }
  }
  const flags = swiftTest({executable,argv}) || executable==='swift' ? ['--package-path'] : executable === 'xcodebuild' ? ['-project','-workspace'] : [];
  for (const [index,arg] of argv.entries()) {
    if (!flags.includes(arg)) continue;
    const path = argv[index+1];
    if (!path || !relative(path)) return false;
    let current = root;
    for (const part of path.split('/')) {
      current = join(current,part);
      try {
        if (!(await lstat(current)).isDirectory()) return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
        return false;
      }
    }
  }
  return true;
}

function xcode(text: string): Check | undefined {
  const match = /^xcodebuild test -(project|workspace) (\S+) -scheme ([\w][\w.-]*) -destination "platform=iOS Simulator,(id=(?:\$SIMULATOR_UDID|[\da-fA-F-]+)|name=[\w][\w .-]*(?:,OS=[\d.]+)?)"$/.exec(text);
  if (!match) return;
  const [,kind,path,scheme,destination] = match;
  if (destination!.startsWith('id=') && destination !== 'id=$SIMULATOR_UDID' && !uuid.test(destination!.slice(3))) return;
  if (!relative(path!) || !path!.endsWith(kind === 'project' ? '.xcodeproj' : '.xcworkspace')) return;
  return { executable:'xcodebuild', argv:['test','-'+kind,path!,'-scheme',scheme!,'-destination','platform=iOS Simulator,'+destination] };
}

async function packages(root: string, add: (check: Check) => void, dir = '') {
  for (const entry of await readdir(join(root,dir),{withFileTypes:true})) {
    if (entry.isFile() && entry.name === 'Package.swift') add(swift(dir));
    if (entry.isDirectory() && relative(entry.name) && !['node_modules','vendor','Pods','DerivedData'].includes(entry.name)) {
      await packages(root,add,dir ? dir+'/'+entry.name : entry.name);
    }
  }
}

export async function discoverChecks(root: string, source: string, configured: Checks, linked: string[] = []): Promise<Checks> {
  const candidates = new Map<string,Map<string,Check>>();
  const explicit = new Set<string>();
  function add(id: string, check: Check) {
    if (explicit.has(id)) return;
    if (!candidates.has(id)) candidates.set(id,new Map());
    candidates.get(id)!.set(JSON.stringify(check),check);
  }
  let explicitUnit = false;
  function recognize(text: string) {
    const fixed = runners.get(text);
    if (fixed) add('unit',fixed);
    if (/^swift test\b/.test(text)) {
      explicitUnit = true;
      if (text === 'swift test') add('unit',swift());
      const path = /^swift test --package-path (\S+)$/.exec(text)?.[1];
      if (path && relative(path)) add('unit',swift(path));
    }
    const ios = xcode(text);
    if (ios) add('ios',ios);
  }
  function scan(text: string) {
    for (const match of text.matchAll(/`([^`\n]+)`/g)) recognize(match[1]!.trim());
    for (const line of text.replace(/[ \t]+\\\r?\n[ \t]*/g,' ').split(/\r?\n/)) recognize(line.trim());
  }
  scan(source);
  // A roadmap can define the repository-level command for package-local subplans.
  for (const id of candidates.keys()) explicit.add(id);
  for (const detail of linked) scan(detail);
  if (!Object.hasOwn(configured,'unit') && !explicitUnit && !candidates.has('unit')) {
    const fixed = (name: string) => add('unit',runners.get(name)!);
    async function metadata(path: string) {
      try { return await readFile(join(root,path),'utf8'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return undefined; }
    }
    const pkg = await metadata('package.json');
    if (pkg) {
      let scripts;
      try { scripts = JSON.parse(pkg)?.scripts; } catch { throw Error('Invalid package.json; cannot identify the test command'); }
      if (typeof scripts?.test === 'string' && scripts.test.trim()) fixed('npm test');
    }
    if (await metadata('Cargo.toml') !== undefined) fixed('cargo test');
    if (await metadata('go.mod') !== undefined) fixed('go test ./...');
    if (await metadata('pytest.ini') !== undefined || (await metadata('pyproject.toml'))?.includes('[tool.pytest.')) fixed('pytest');
    await packages(root,check => add('unit',check));
    if (!candidates.has('unit') && /\bnode:test\b/.test(source)) fixed('node --test');
  }
  const checks = { ...configured };
  for (const [id,options] of candidates) {
    if (Object.hasOwn(checks,id) || options.size !== 1) continue;
    const check = [...options.values()][0]!;
    if (await checkPath(root,check)) checks[id] = check;
  }
  return checks;
}
