import {readFile} from 'node:fs/promises';
import {readTasks} from './tasks.ts';

export async function prepare(path:string) {
  const source=await readFile(path,'utf8');
  const tasks=readTasks(source,path.toLowerCase().endsWith('.json')?'structured':'markdown');
  const preview=tasks.map(t=>{
    const heading=t.instructions.split(/\r?\n/).find(l=>/^#{2,3}\s+Task\s/i.test(l));
    return t.id+' — '+(heading??t.instructions).slice(0,120);
  }).join('\n');
  return {source,tasks,preview};
}
