import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

export function file<T>(path: string) {
  return {
    async read(): Promise<T | undefined> {
      try { return JSON.parse(await readFile(path, 'utf8')); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw Error('Cannot read saved orchestration settings or approval');
      }
    },
    async save(value: T) {
      const tmp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx', flush: true });
        await rename(tmp, path);
      } finally { await rm(tmp, { force: true }); }
    },
  };
}
