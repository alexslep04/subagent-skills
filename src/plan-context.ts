import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute, join, posix, relative, sep } from 'node:path';

const maxBytes = 256 * 1024;
type Role = 'root' | 'implementation' | 'supporting';
type Document = { path:string; role:Role; content:string };

// Deliberately limited to inline links. Do not interpret examples in code as dependencies.
function* links(content:string) {
  let fence = '';
  for (const [i,line] of content.split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence='';
      continue;
    }
    if (marker) { fence=marker; continue; }
    const prose = line.replace(/`[^`]*`/g,'');
    for (const match of prose.matchAll(/(?<![!\\])\[[^\[\]]*\]\(\s*(?:<([^>]+)>|([^\s()]+))(?:\s+"[^"]*")?\s*\)/g)) {
      const target = (match[1] ?? match[2]!).split(/[?#]/,1)[0]!;
      if (!target || /^(?:https?:|mailto:|\/\/)/i.test(target)) continue;
      yield {target,line:i+1};
    }
  }
}

const outside = (path:string) => isAbsolute(path) || path==='..' || path.startsWith('../');

// Inspect every component, not only the final file: a parent can be a junction.
async function localFile(root:string,path:string,origin:string) {
  const parts=path.split('/');
  const sensitive = /^(?:credentials?|secrets?|passwords?|private[-_]?keys?)(?:\.|$)/i;
  if ((origin!==path && parts.some(p=>sensitive.test(p))) || outside(path) || /[\\:\x00-\x1f]/.test(path) || parts.some(p=>!p || p.startsWith('.') || /[. ]$/.test(p))) {
    throw Error(`${origin}: unsafe reference ${path}`);
  }
  let current=root;
  for (const [index,part] of parts.entries()) {
    current=join(current,part);
    const stat=await lstat(current).catch(()=>undefined);
    if (!stat || stat.isSymbolicLink()) throw Error(`${origin}: missing or unsafe reference ${path}`);
    if (index===parts.length-1 && stat.isFile()) return stat.size;
    if (!stat.isDirectory()) break;
  }
  throw Error(`${origin}: not a file: ${path}`);
}

export async function resolvePlanContext(root:string,selected:string) {
  const path=relative(root,selected).split(sep).join('/');
  const standalone=(source:string)=>({source,rootSource:source,implementations:[] as string[],inventory:[] as string[]});
  if (outside(path) || !/\.md$/i.test(path)) return standalone(await readFile(selected,'utf8'));

  const queue=[{path,depth:0,origin:path}];
  const seen=new Set([path]);
  const docs:Document[]=[];
  const fixtures:string[]=[];
  let bytes=0;
  for (const item of queue) {
    const size=await localFile(root,item.path,item.origin);
    if (/\.json$/i.test(item.path)) { fixtures.push(item.path); continue; }
    bytes+=size;
    if (bytes>maxBytes) throw Error(`${item.origin}: plan context size exceeds 256 KiB at ${item.path}`);
    const content=await readFile(join(root,item.path),'utf8');
    if (content.includes('\0') || !content.trim()) throw Error(`${item.origin}: empty or binary Markdown: ${item.path}`);
    const role = !item.depth ? 'root' : /(?:^|\/)(?:specs?|references?|designs?)(?:\/|[.-])/i.test(item.path)
      ? 'supporting' : 'implementation';
    docs.push({path:item.path,role,content});
    for (const {target,line} of links(content)) {
      const origin=item.path+':'+line;
      let name:string;
      try { name=decodeURIComponent(target); } catch { throw Error(`${origin}: invalid link ${target}`); }
      if (!/\.(?:md|json)$/i.test(name)) continue;
      if (/^(?:\/|[a-z]+:)/i.test(name) || /[\\:\x00-\x1f]/.test(name)) throw Error(`${origin}: unsafe reference ${target}`);
      const next=posix.join(posix.dirname(item.path),name);
      if (seen.has(next)) continue;
      if (item.depth>=6) throw Error(`${origin}: link depth exceeds 6 at ${next}`);
      if (seen.size>=16) throw Error(`${origin}: document count exceeds 16 at ${next}`);
      seen.add(next);
      queue.push({path:next,depth:item.depth+1,origin});
    }
  }
  const rootSource=docs[0]!.content;
  if (seen.size===1) return standalone(rootSource);
  return {
    source:JSON.stringify({documents:docs,fixturePaths:fixtures}), rootSource,
    implementations:docs.filter(d=>d.role==='implementation').map(d=>d.content),
    inventory:[...docs.map(d=>d.role+': '+d.path),...fixtures.map(f=>'fixture (path only): '+f)],
  };
}
