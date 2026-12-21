import {inspect} from './git.ts';
import type {RecordV2} from './store.ts';
import {protect} from './scope.ts';

export async function reconcile(record:RecordV2) {
  if (record.recovered || record.child) throw Error('Uncertain checkpoint or child process. Inspect manually.');
  const snapshot=await inspect(record.ws,record.head);
  if (snapshot.head!==record.head || snapshot.tree!==record.tree)
    throw Error('Workspace changed since the saved snapshot. Inspect manually.');
  await protect(record.ws,snapshot,record.planPath);
  return snapshot;
}
