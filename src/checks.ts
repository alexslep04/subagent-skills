import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
const relative = (path: string) => path.split('/').every(part => /^[\w][\w.-]*$/.test(part) && !part.endsWith('.'));
const swift = (path = ''): Check => ({ executable:'swift', argv:path ? ['test','--package-path',path] : ['test'] });

function xcode(text: string): Check | undefined {
  const match = /^xcodebuild test -(project|workspace) (\S+) -scheme ([\w][\w.-]*) -destination "platform=iOS Simulator,(id=(?:\$SIMULATOR_UDID|[\da-fA-F-]+)|name=[\w][\w .-]*(?:,OS=[\d.]+)?)"$/.exec(text);
  if (!match) return;
  const [,kind,path,scheme,destination] = match;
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

export async function discoverChecks(root: string, source: string, configured: Checks): Promise<Checks> {
  const candidates = new Map<string,Map<string,Check>>();
  function add(id: string, check: Check) {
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
  for (const match of source.matchAll(/`([^`\n]+)`/g)) recognize(match[1]!.trim());
  for (const line of source.replace(/[ \t]+\\\r?\n[ \t]*/g,' ').split(/\r?\n/)) recognize(line.trim());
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
    if (!Object.hasOwn(checks,id) && options.size === 1) checks[id] = [...options.values()][0]!;
  }
  return checks;
}
