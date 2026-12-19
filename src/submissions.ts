import { validateToolCall, type AssistantMessage, type Tool } from '@earendil-works/pi-ai';
import { Type } from 'typebox';
import { providerFailure } from './protocol.ts';

// The planning calls are single-turn and have no filesystem or execution tools.
const strings = Type.Array(Type.String());
const optionalText = Type.Optional(Type.String());
const binding = Type.Object({provider:Type.String(),id:Type.String(),thinking:optionalText},{additionalProperties:false});
const optionalRole = Type.Optional(Type.Union([binding,Type.Null()]));
const task = Type.Object({
  id:Type.String(), requirements:Type.String(), acceptance:strings, dependsOn:strings,
  scope:Type.Array(Type.String(),{description:'Repository-relative files or directories'}),
  checks:strings, implement:optionalText, review:optionalText, reReview:optionalText,
},{additionalProperties:false});
export const submissions = {
  plan: {
    name:'submit_plan', description:'Propose the tasks and checks for user approval, or flag unresolved blockers. Does not start work.',
    parameters:Type.Object({
      tasks:Type.Array(task),
      completion:Type.Array(Type.String(),{description:'Criteria to verify for the approved portion only, not evidence already obtained.'}),
      finalChecks:strings, finalReview:optionalText,
      blockers:Type.Optional(Type.Array(Type.String(),{description:'Missing entry prerequisites or unresolved requirements preventing safe preparation now. Not evidence this work will produce.'})),
      deferred:Type.Optional(Type.Array(Type.Object({id:Type.String(),reason:Type.String()},{additionalProperties:false}),
        {description:'Excluded steps and successor phases waiting for human decisions or exit evidence from earlier work. State the unmet gate.'})),
    },{additionalProperties:false}),
  },
  models: {
    name:'suggest_models', description:'Propose model assignments or partial changes for user approval. Omit unchanged roles. Clear an optional role with null.',
    parameters:Type.Object({roles:Type.Object({worker:Type.Optional(binding),reviewer:Type.Optional(binding),
      architect:optionalRole,fallback:optionalRole},{additionalProperties:false}),rationale:optionalText},{additionalProperties:false}),
  },
} satisfies Record<string,Tool>;

export function submission(response: AssistantMessage, tool:Tool) {
  if (response.stopReason === 'error') throw Error(providerFailure(response.errorMessage));
  if (response.stopReason !== 'toolUse' && response.stopReason !== 'stop') throw Error('Model submission interrupted.');
  const calls = response.content.filter(part=>part.type==='toolCall');
  const call = calls[0];
  if (calls.length !== 1 || !call || call.name !== tool.name) {
    throw Error(`Expected one ${tool.name} action. Choose a model with tool support.`);
  }
  try { return validateToolCall([tool],call); }
  catch { throw Error(`Invalid ${tool.name} action. Nothing was approved.`); }
}
