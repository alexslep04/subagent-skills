import {execFile} from 'node:child_process';
import {lstat,open,readFile,readdir,readlink} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

// Never follow an artifact link. Node cannot lstat WSL's LX_SYMLINK on
// Windows, so check the tag and the exact relative target before renaming it.
async function debugLink(path:string,target:string) {
  try { return await readlink(path)===target; }
  catch {
    if (process.platform!=='win32') return false;
    const {stdout}=await promisify(execFile)(join(process.env.SystemRoot ?? 'C:\\Windows','System32','fsutil.exe'),
      ['reparsepoint','query',path],{windowsHide:true,timeout:5000,maxBuffer:8192});
    const bytes=stdout.split(/\r?\n/).filter(l=>/^[\da-f]{4}: /i.test(l))
      .map(l=>l.slice(6,55).replace(/\s/g,'')).join('');
    return /0xa000001d/i.test(stdout) && bytes.toLowerCase()==='02000000'+Buffer.from(target).toString('hex');
  }
}
async function regular(file:string,max:number) {
  const stat=await lstat(file);
  if (!stat.isFile() || stat.size>max) throw Error('Unexpected SwiftPM file');
  return readFile(file,'utf8');
}

// Only recognize a complete root-level SwiftPM debug build, not files named
// "build.db" in isolation. Tracked paths are checked separately by the caller.
export async function swiftOutput(root:string):Promise<string[]> {
  const refusal=Error('No verified root SwiftPM build. Inspect unexpected files manually; nothing moved.');
  try {
    const entries=await readdir(root);
    const triples=entries.filter(p=>/^(?:x86_64|aarch64)-unknown-linux-gnu$/.test(p));
    const triple=triples[0];
    if (triples.length!==1 || !triple) throw refusal;
    const dir=join(root,triple);
    const debug=join(dir,'debug');
    if (!(await lstat(dir)).isDirectory() || (await readdir(dir)).join()!=='debug' ||
        !(await lstat(debug)).isDirectory()) throw refusal;
    const files=await readdir(debug);
    if (!files.every(f=>/^(?:ModuleCache|Modules|index|description\.json|swift-version-[\da-fA-F]+\.txt|[\w.-]+\.(?:build|derived|product|resources|xctest))$/.test(f))) throw refusal;
    const version=files.find(f=>/^swift-version-/.test(f));
    if (!version || !(await regular(join(debug,version),4096)).includes('Swift version') ||
        !(await lstat(join(debug,'description.json'))).isFile()) throw refusal;
    const yaml=await regular(join(root,'debug.yaml'),2*1024*1024);
    if (!yaml.startsWith('client:') || !yaml.includes('name: basic') ||
        !yaml.includes(triple+'-debug.module') || !yaml.includes(triple+'/debug/')) throw refusal;
    const state=JSON.parse(await regular(join(root,'workspace-state.json'),1024*1024));
    if (!Number.isInteger(state.version) || !Array.isArray(state.object?.dependencies) ||
        !Array.isArray(state.object?.artifacts)) throw refusal;
    const db=join(root,'build.db');
    if (!(await lstat(db)).isFile()) throw refusal;
    const file=await open(db,'r');
    try {
      const bytes=Buffer.alloc(16);
      await file.read(bytes,0,16,0);
      if (bytes.toString()!=='SQLite format 3\0') throw refusal;
    } finally {await file.close();}
    const names=['build.db','debug.yaml','workspace-state.json',triple];
    if (entries.includes('debug')) {
      if (!await debugLink(join(root,'debug'),triple+'/debug')) throw refusal;
      names.push('debug');
    }
    for (const name of ['artifacts','repositories','checkouts']) {
      const path=join(root,name);
      if (entries.includes(name) && (await lstat(path)).isDirectory() && !(await readdir(path)).length) names.push(name);
    }
    return names;
  } catch { throw refusal; }
}
