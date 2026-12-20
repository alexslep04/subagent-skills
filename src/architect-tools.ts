import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export default function advisor(pi:ExtensionAPI) {
  const done=()=>({content:[{type:'text' as const,text:'Recorded. Finish without further calls.'}],details:{}});
  pi.registerTool({
    name:'guide_task',label:'Advise the assigned agent',
    description:'One concise actionable recommendation. Cannot change requirements, permissions or approve work.',
    parameters:Type.Object({message:Type.String({minLength:1,maxLength:600})},{additionalProperties:false}),
    execute:async()=>done(),
  });
  pi.registerTool({
    name:'report_blocker',label:'Report blocker',description:'Only for missing authority, safety or genuinely unresolved requirements.',
    parameters:Type.Object({reason:Type.String({minLength:1,maxLength:300})},{additionalProperties:false}),
    execute:async()=>done(),
  });
}
