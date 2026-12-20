import { stripVTControlCharacters } from 'node:util';

// Only one bounded line can leave the process. Drop the rest of a line at
// credentials rather than attempting to determine the length of a secret.
export function safeDetail(value:string) {
  const line=stripVTControlCharacters(value.slice(0,1024)).split(/[\r\n\u2028\u2029]/,1)[0]!;
  return line.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ')
    .replace(/(?:authorization|bearer|cookie|sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-|api[-_ ]?key|password|passwd|secret|token|private[_ -]?key|credential|-----BEGIN|[A-Z_]\w*=|https?:\/\/|[^\s@]+@\S+).*/i,'[redacted]')
    .replace(/(?:[a-z]:)?[\\/][^\s]*/gi,'[path]')
    .replace(/[A-Za-z0-9_+.-]{32,}/g,'[redacted]')
    .replace(/\s+/g,' ').trim().slice(0,200);
}

// Treat logs as untrusted. Match diagnostics, not surrounding output or
// arbitrary test prose. XCTest values can contain an entire sensitive fixture.
function compilerMessage(text:string) {
  const missing=/^(no such module|cannot find (?:type )?|use of unresolved identifier)\s*['\x60"]?([A-Za-z_]\w{0,63})['\x60"]?( in scope)?$/i.exec(text);
  if (missing) return safeDetail(missing[1]!.trim()+' '+missing[2]+(missing[3] ?? ''));
  if (/^(?:link command failed|undefined reference|unresolved external symbol)/i.test(text)) return 'Linker failure';
  if (/^(?:cannot convert value|type mismatch|incompatible types)/i.test(text)) return 'Type mismatch';
  if (/^emit-module command failed/i.test(text)) return 'Module compilation failed';
  if (/^(?:permission denied|access is denied)/i.test(text)) return 'Permission denied';
  if (/^(?:no such file or directory|file not found)/i.test(text)) return 'File not found';
}
export function checkDiagnostic(raw:string):string | undefined {
  const line=stripVTControlCharacters(raw.slice(0,2048)).trim();
  const source=/(?:^|[\\/])([\w.-]+\.\w+:\d+(?::\d+)?):\s*(?:fatal )?error:\s*(.+)$/i.exec(line);
  if (source) {
    const test=/^([\w.]+)\s*:\s*(XCTAssert\w*|XCTFail)\s+failed\b/.exec(source[2]!);
    if (test) return safeDetail(source[1]+': '+test[1]+': '+test[2]+' failed');
    if (/\b(?:XCTAssert|XCTFail|threw error|failed -)/i.test(source[2]!)) return safeDetail(source[1]+': test failure');
    return safeDetail(source[1]+': '+(compilerMessage(source[2]!) ?? 'compiler error'));
  }
  if (/^error: could not find Package\.swift\b/i.test(line)) return 'Missing Package.swift';
  if (/^error: no tests found\b/i.test(line)) return 'No Swift tests found';
  if (/^error: .*invalid manifest\b/i.test(line)) return 'Invalid Swift package manifest';
  const test=/^(?:Test Case '([\w.]+)' failed|FAILED (?:\S*\/)?([\w.-]+(?:::\w+)+))/.exec(line);
  if (test) return 'Failed test: '+safeDetail(test[1] ?? test[2]!);
  const error=/^(?:xcodebuild: )?(?:fatal )?error(?: \w+\d+)?:\s+(.+)/i.exec(line);
  if (error) return compilerMessage(error[1]!);
}

// Preserve a split diagnostic across chunks, not a transcript. Discard the
// remainder of oversized lines, so a suffix cannot masquerade as a new error.
export function diagnosticReader() {
  let pending='';
  return (chunk:string,flush=false)=>{
    const lines=chunk.split('\n');
    for (const [i,line] of lines.entries()) {
      pending=(pending+line).slice(0,2048);
      if (!flush && i===lines.length-1) break;
      const diagnostic=checkDiagnostic(pending);
      pending='';
      if (diagnostic) return diagnostic;
    }
  };
}
