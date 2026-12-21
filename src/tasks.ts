export type WorkItem = { id:string; instructions:string };

export function readTasks(source:string, format:'markdown'|'structured'):WorkItem[] {
  const items = format === 'markdown' ? markdown(source) : structured(source);
  if (!items.length) throw Error('Supply ## Task 1: Title headings or JSON with a nonempty tasks array.');
  if (new Set(items.map(t=>t.id)).size !== items.length) throw Error('Use unique task IDs.');
  return items;
}

function markdown(source:string):WorkItem[] {
  const items:WorkItem[] = [];
  let shared = '', fence = '';
  for (const line of source.split(/\r?\n/)) {
    if (fence) {
      if (line.trim().length >= fence.length && [...line.trim()].every(c=>c===fence[0])) fence='';
    } else {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
      if (/^ {0,3}#{2,3}\s+Task\b/i.test(line)) {
        const id = /^ {0,3}#{2,3}\s+Task\s+(\d+)(?:\s*:|\s*$)/i.exec(line)?.[1];
        if (!id) throw Error('Use ## Task 1: Title for each task boundary.');
        items.push({id,instructions:shared});
      }
    }
    const current = items.at(-1);
    if (current) current.instructions += line+'\n';
    else shared += line+'\n';
  }
  if (fence) throw Error('Close the code fence before importing the plan.');
  return items;
}

function structured(source:string):WorkItem[] {
  const plan = JSON.parse(source);
  if (!Array.isArray(plan?.tasks)) throw Error('Provide a JSON object containing tasks.');
  const {tasks,...shared} = plan;
  const pending = tasks.map((task:Record<string,unknown>)=>{
    if (typeof task?.id !== 'string' || !task.id.trim()) throw Error('Each task needs a string ID.');
    const deps = task.dependsOn ?? [];
    if (!Array.isArray(deps) || deps.some(d=>typeof d!=='string')) throw Error('Use an array of dependency IDs.');
    return {id:task.id,deps,instructions:JSON.stringify({shared,task})};
  }) as (WorkItem & {deps:string[]})[];
  const done = new Set<string>();
  const result:WorkItem[] = [];
  while (pending.length) {
    const index = pending.findIndex(t=>t.deps.every(id=>done.has(id)));
    if (index<0) throw Error('Resolve missing or cyclic task dependencies.');
    const {id,instructions} = pending.splice(index,1)[0]!;
    result.push({id,instructions});
    done.add(id);
  }
  return result;
}
