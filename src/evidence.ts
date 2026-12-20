// Untrusted runner output. Keep identifiers, never arbitrary descriptions,
// parameters, paths or diagnostic lines. No match is not proof of failure.
export function testIdentifier(value:unknown):value is string {
  return typeof value==='string' && /^[A-Za-z_]\w{0,95}$/.test(value) &&
    !/(?:secret|password|passwd|authorization|api_?key|credential|private_?key|bearer|cookie|token|gh[pousr]_|github_pat_|AKIA|[0-9a-f]{24}|\d{12})/i.test(value);
}

export function testReader(requested?:string) {
  const names=new Set<string>();
  let requestedPass:string|undefined, omitted=false;
  function record(line:string) {
    const name=/^Test Case '([\w.]+)' passed \([\d.]+ seconds?\)$/.exec(line)?.[1] ??
      /^Test Case '-\[([\w.]+) (\w+)\]' passed \([\d.]+ seconds?\)$/.exec(line)?.slice(1).join('.') ??
      /^test (\w+) \.\.\. ok$/.exec(line)?.[1] ??
      /^(?:ok \d+ - |✔ |--- PASS: )([\w.]+)(?: \([\d.]+(?:ms|s)\))?$/.exec(line)?.[1];
    if (!name || name.length>160) return;
    const parts=name.split('.');
    if (!parts.every(testIdentifier)) return;
    if (requested && parts.at(-1)===requested) requestedPass=name;
    if (names.size<48) names.add(name);
    else omitted=true;
  }
  function stream() {
    let pending='';
    return (part:string)=>{
      const lines=part.split('\n');
      lines[0]=pending+lines[0];
      pending=lines.pop()!.slice(0,513);
      for (const line of lines) if (line.length<=512) record(line.trim());
    };
  }
  const stdout=stream(),stderr=stream();
  return {stdout,stderr,finish(){
    stdout('\n');stderr('\n');
    const list=[...names];
    if(requestedPass) list.unshift(requestedPass);
    const shown:string[]=[];
    let size=0;
    for(const name of new Set(list)){
      if((size+=name.length+2)>2048){omitted=true;break;}
      shown.push(name);
    }
    return {names:shown,omitted,matched:!!requestedPass};
  }};
}
