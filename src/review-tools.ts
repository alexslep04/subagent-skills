import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

// Loaded only by isolated reviewers. No tool here can write files, execute a command or commit.
export default function reviewTools(pi: ExtensionAPI) {
  const recorded = () => ({content:[{type:'text' as const,text:'Decision recorded. Finish the review without further tool calls.'}],details:{}});
  pi.registerTool({
    name:'approve_task', label:'Approve reviewed changes',
    description:'Approve the reviewed snapshot only when all applicable requirements are met.',
    parameters:Type.Object({}, {additionalProperties:false}), execute:async()=>recorded(),
  });
  pi.registerTool({
    name:'request_changes', label:'Request changes',
    description:'Send actionable review findings to the implementer. Exclude credentials and secrets.',
    parameters:Type.Object({feedback:Type.String({minLength:1})},{additionalProperties:false}),
    execute:async()=>recorded(),
  });
  pi.registerTool({
    name:'report_blocker', label:'Report review blocker',
    description:'Signal that the review cannot be completed safely or needs clarification.',
    parameters:Type.Object({}, {additionalProperties:false}), execute:async()=>recorded(),
  });
}
