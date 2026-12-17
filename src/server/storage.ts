import type { PluginContext, StorageCollection } from "emdash";
import type {FormRecord,Submission} from "../core/model.js";
interface RateRecord {count:number; expiresAt:string}
export function stores(ctx:PluginContext) {
  return {
    forms:ctx.storage.forms as StorageCollection<FormRecord>,
    submissions:ctx.storage.submissions as StorageCollection<Submission>,
    limits:ctx.storage.rate_limits as StorageCollection<RateRecord>
  };
}
export async function digest(value:string):Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,"0")).join("");
}
async function salt(ctx:PluginContext) {
  const key="state:rateSalt";
  const found=await ctx.kv.get<string>(key);
  if(found)return found;
  const generated=crypto.randomUUID()+crypto.randomUUID();
  const result=await ctx.kv.compareAndSet(key,null,generated);
  if(result.applied)return generated;
  const winning=await ctx.kv.get<string>(key);
  if(!winning)throw Error("Rate limiter unavailable");
  return winning;
}
/** Fixed-window persistent, atomic limit. No raw visitor IP or email stored in limiter. */
export async function reserveRate(ctx:PluginContext,scope:string,identity:string,limit:number,windowMs:number,now=Date.now()):Promise<boolean>{
  const bucket=Math.floor(now/windowMs);
  const key=await digest(await salt(ctx)+"|"+scope+"|"+identity+"|"+bucket);
  const store=stores(ctx).limits;
  const expiresAt=new Date((bucket+2)*windowMs).toISOString();
  for(let attempt=0;attempt<6;attempt++){
    const current=await store.getVersioned(key);
    if((current?.value.count??0)>=limit)return false;
    const result=await store.compareAndSet(key,current?.revision??null,{count:(current?.value.count??0)+1,expiresAt});
    if(result.applied)return true;
  }
  return false; // fail closed on contention
}
export async function pruneExpired(ctx:PluginContext,now=new Date().toISOString()):Promise<{submissions:number;rateLimits:number;more:boolean}>{
  const {submissions,limits}=stores(ctx);
  let removed=0, rateLimits=0;
  for(let page=0;page<5;page++){
    const rows=await submissions.query({where:{expiresAt:{lte:now}},limit:100});
    if(!rows.items.length)break;
    for(const row of rows.items){
      const latest=await submissions.getVersioned(row.id);
      if(latest&&latest.value.expiresAt<=now&&(await submissions.compareAndDelete(row.id,latest.revision)).applied)removed++;
    }
    if(!rows.hasMore)break;
  }
  for(let page=0;page<5;page++){
    const rows=await limits.query({where:{expiresAt:{lte:now}},limit:100});
    if(!rows.items.length)break;
    rateLimits+=await limits.deleteMany(rows.items.map(x=>x.id));
    if(!rows.hasMore)break;
  }
  const more=(await submissions.count({expiresAt:{lte:now}}))>0||(await limits.count({expiresAt:{lte:now}}))>0;
  return {submissions:removed,rateLimits,more};
}
