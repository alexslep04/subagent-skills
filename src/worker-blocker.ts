import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

// Private to a single implementation child. The parent observes the tool event, not prose.
export default function blocker(pi: ExtensionAPI) {
  let blocked = false;
  pi.on('tool_call', () => {
    if (blocked) return { block:true, reason:'Assignment already blocked. Stop working.' };
  });
  pi.registerTool({
    name: 'report_blocker', label: 'Report blocker',
    description: 'Signal that this assignment cannot proceed safely or requires clarification. Stop work after calling this tool.',
    parameters: Type.Object({reason:Type.Optional(Type.String({maxLength:300,
      description:'One short sentence: what is missing and what decision or action is needed. No secrets, logs or prompts.'}))}),
    async execute() {
      blocked = true;
      return { content:[{ type:'text', text:'Blocker recorded. End this turn without further actions.' }], details:{} };
    },
  });
}
