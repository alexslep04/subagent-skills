import { readFile } from 'node:fs/promises';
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

export async function discoverChecks(root: string, source: string, configured: Checks): Promise<Checks> {
  if (Object.hasOwn(configured,'unit')) return configured;
  const candidates = new Set<string>();
  for (const match of source.matchAll(/`([^`\n]+)`/g)) {
    const text = match[1]!.trim();
    if (runners.has(text)) candidates.add(text);
  }
  for (const line of source.split(/\r?\n/)) if (runners.has(line.trim())) candidates.add(line.trim());
  if (!candidates.size) {
    async function metadata(path: string) {
      try { return await readFile(join(root,path),'utf8'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; return undefined; }
    }
    const pkg = await metadata('package.json');
    if (pkg) {
      let scripts;
      try { scripts = JSON.parse(pkg)?.scripts; } catch { throw Error('Invalid package.json; cannot identify the test command'); }
      if (typeof scripts?.test === 'string' && scripts.test.trim()) candidates.add('npm test');
    }
    if (await metadata('Cargo.toml') !== undefined) candidates.add('cargo test');
    if (await metadata('go.mod') !== undefined) candidates.add('go test ./...');
    if (await metadata('pytest.ini') !== undefined || (await metadata('pyproject.toml'))?.includes('[tool.pytest.')) candidates.add('pytest');
    if (!candidates.size && /\bnode:test\b/.test(source)) candidates.add('node --test');
  }
  if (candidates.size !== 1) return configured;
  return { ...configured, unit:runners.get([...candidates][0]!)! };
}
