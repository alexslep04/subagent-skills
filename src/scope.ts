import {ordinaryPath} from './paths.ts';
import {git,type Snapshot,type Workspace} from './git.ts';

// Protect workspace controls and sensitive content, not a list of planned files.
export async function protect(ws:Workspace,snapshot:Snapshot,planPath?:string) {
  if (!snapshot.paths.length) return;
  const raw=await git(ws.path,['diff','--raw','-z','--no-renames','--no-ext-diff','--no-textconv',snapshot.base,snapshot.tree,'--']);
  const entries=raw.split('\0');
  for (let i=0;i+1<entries.length;i+=2) {
    const path=entries[i+1]!;
    if (!ordinaryPath(path) || path.toLowerCase()===planPath?.toLowerCase() ||
        /(?:^|\/)(?:agents\.md|claude\.md|gemini\.md|hooks|workflows|deploy|infra|id_.+|[^/]*(?:credentials?|secrets?)(?:\..+)?)(?:\/|$)/i.test(path) ||
        /\.(env|pem|p12|pfx|key|jks|keystore|kdbx|crt)$/i.test(path) ||
        !/^:(?:000000|100644) (?:000000|100644) /.test(entries[i]!))
      throw Error('Protected path or unsafe file mode. Inspect the worktree.');
  }
  if (/\x00|\ufffd|-----BEGIN [^-\n]*PRIVATE KEY-----|(?:github_pat_|gh[pousr]_|AKIA|sk-)[\w-]{16,}|^GIT binary patch$/m.test(snapshot.diff))
    throw Error('Sensitive or binary changes require manual inspection.');
}
