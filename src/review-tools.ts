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
    name:'request_evidence', label:'Request named test result',
    description:'Only when no edits are needed and a named test result is missing. Repeats approved checks once, not arbitrary commands.',
    parameters:Type.Object({testName:Type.String({pattern:'^[A-Za-z_]\\w{0,95}$',
      description:'Bare test identifier only, no class, arguments, paths or secrets.'})},{additionalProperties:false}),
    execute:async()=>recorded(),
  });
  pi.registerTool({
    name:'request_changes', label:'Request changes',
    description:'Use for concrete defects, missing tests or unmet criteria the implementer can fix. Give actionable feedback without secrets.',
    parameters:Type.Object({feedback:Type.String({minLength:1})},{additionalProperties:false}),
    execute:async()=>recorded(),
  });
  pi.registerTool({
    name:'report_blocker', label:'Report review blocker',
    description:'Only when safe review is impossible due to missing access, context or a human decision. Use request_changes for fixable findings.',
    parameters:Type.Object({reason:Type.String({minLength:1,maxLength:300,pattern:'\\S',
      description:'State what prevents review and what would unblock it in one sentence. No secrets, prompts or logs.'})},
      {additionalProperties:false}), execute:async()=>recorded(),
  });
}
