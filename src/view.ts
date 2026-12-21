import {stripVTControlCharacters} from 'node:util';
import type {RecordV2} from './store.ts';

export function clean(value:string) {
  return stripVTControlCharacters(value).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ');
}
export function status(record:RecordV2|null) {
  if (!record) return 'No saved run.';
  const s=record.state;
  return clean([record.phase,s.index+'/'+s.tasks.length,
    s.tasks[s.index]?s.stage+' '+s.tasks[s.index]!.id:'',
    'review sessions left: '+(s.cap-s.spent),record.reason,record.ws.path].filter(Boolean).join(' · '));
}
