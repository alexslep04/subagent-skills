import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export default function ask(pi:ExtensionAPI) {
  pi.registerTool({
    name:'ask_architect',label:'Ask architect',
    description:'Escalate an engineering decision, not an authorization. End the assignment after this call.',
    parameters:Type.Object({message:Type.String({minLength:1,maxLength:600,description:'One concise question without secrets or logs.'})},{additionalProperties:false}),
    execute:async()=>({content:[{type:'text',text:'Question recorded. Stop without further calls.'}],details:{}}),
  });
}
