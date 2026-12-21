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
