import {stripVTControlCharacters} from 'node:util';
import {ownerStatus,type RecordV2,type Store} from './store.ts';

export function clean(value:string) {
  return stripVTControlCharacters(value).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ');
}
export function status(record:RecordV2|null,details=true) {
  if (!record) return 'No saved run.';
  const s=record.state;
  return clean([record.phase,s.index+'/'+s.tasks.length,
    s.tasks[s.index]?s.stage+' '+s.tasks[s.index]!.id:'',
    'review sessions left: '+(s.cap-s.spent),
    details && s.tasks[s.index]?'task worker '+s.workers+'/'+s.limits.worker+', reviewer '+s.reviews+'/'+s.limits.reviewer:'',
    details?s.feedback.join(' ').slice(0,500):'',record.reason,record.ws.path].filter(Boolean).join(' · '));
}

export async function liveStatus(store:Store) {
  const record=await store.read();
  if (record && (record.phase==='running'||record.phase==='ready') && await ownerStatus(store.dir)!=='alive')
    return status({...record,phase:'interrupted'});
  return status(record);
}
