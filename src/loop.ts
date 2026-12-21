import type {Binding} from './pi.ts';
import type {WorkItem} from './tasks.ts';

export type Roles = {worker:Binding; reviewer:Binding};
export type Limits = {worker:number; reviewer:number};

export function initial(tasks:WorkItem[], roles:Roles, cap:number, limits:Limits={worker:4,reviewer:2}) {
  if (!tasks.length || [limits.worker,limits.reviewer,cap].some(n=>!Number.isSafeInteger(n)||n<1))
    throw Error('Provide tasks and positive session limits.');
  return {tasks,roles,cap,limits,index:0,stage:'implement' as 'implement'|'review',
    workers:0,reviews:0,spent:0,feedback:[] as string[],report:[] as string[]};
}
export type State = ReturnType<typeof initial>;

// Reserve before launching, not after success. Never pay for work we cannot review.
export function reserve(s:State) {
  if (s.spent>=s.cap || s.reviews>=s.limits.reviewer) throw Error('Reviewer session limit reached.');
  if (s.stage==='implement') {
    if (s.workers>=s.limits.worker) throw Error('Worker session limit reached.');
    s.workers++;
  } else {
    s.reviews++;
    s.spent++;
  }
}
