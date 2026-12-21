import type {ExtensionCommandContext as Context} from '@earendil-works/pi-coding-agent';
import type {Roles} from './loop.ts';

export const label=(m:Roles['worker'])=>m.provider+'/'+m.id;
export async function setup(ctx:Context,signal:AbortSignal):Promise<Roles|undefined> {
  const catalog=ctx.scopedModels.length?ctx.scopedModels.map(m=>m.model):ctx.modelRegistry.getAvailable();
  if (!catalog.length) throw Error('Configure models in Pi first.');
  async function choose(title:string) {
    const choice=await ctx.ui.select(title,catalog.map(label),{signal});
    const model=catalog.find(m=>label(m)===choice);
    if (model) return {provider:model.provider,id:model.id};
  }
  const worker=await choose('Implementation worker');
  if (!worker) return;
  const reviewer=await choose('Read-only reviewer');
  if (reviewer) return {worker,reviewer};
}
