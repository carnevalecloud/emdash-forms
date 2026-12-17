import type { PluginContext } from "emdash";
import { asText } from "../core/validation.js";
import type {Submission,DeliveryStatus} from "../core/model.js";
import { stores } from "./storage.js";
type Kind="notification"|"receipt";
async function changeDelivery(ctx:PluginContext,id:string,kind:Kind,allowed:DeliveryStatus[],status:DeliveryStatus,attempt=false):Promise<Submission|null>{
  const store=stores(ctx).submissions;
  for(let tries=0;tries<6;tries++){
    const current=await store.getVersioned(id);
    if(!current||!allowed.includes(current.value[kind].status)||(attempt&&current.value[kind].attempts>=5))return null;
    const next={...current.value,[kind]:{...current.value[kind],status,attempts:current.value[kind].attempts+(attempt?1:0),updatedAt:new Date().toISOString()}};
    const res=await store.compareAndSet(id,current.revision,next);
    if(res.applied)return next;
  }
  return null;
}
/** Save before sending; atomic claim prevents simultaneous retries. Never resend an ambiguous "sending" record automatically. */
export async function deliver(ctx:PluginContext,id:string,kind:Kind){
  const store=stores(ctx).submissions;
  const available=await store.get(id);
  if(!available||available.status==="spam"||available.expiresAt<=new Date().toISOString())return;
  if(!ctx.email){
    await changeDelivery(ctx,id,kind,["pending","failed","not_configured"],"not_configured");
    return;
  }
  const submission=await changeDelivery(ctx,id,kind,["pending","failed","not_configured"],"sending",true);
  if(!submission)return;
  let status:DeliveryStatus="failed";
  try {
    if(kind==="notification"){
      const config=submission.deliveryConfig.notification;
      const [to,...cc]=config.recipients;
      if(!to)throw Error("Missing recipient");
      const replyTo=config.replyToField?submission.answers[config.replyToField]:undefined;
      const text=[`New submission: ${submission.formTitle}`,`Received: ${submission.createdAt}`,"",...submission.fields.flatMap(field=>[field.label+":",asText(submission.answers[field.id]),""])].join("\n");
      await ctx.email.send({to,cc,subject:config.subject,text,...(typeof replyTo==="string"?{replyTo}:{})});
    }else{
      const config=submission.deliveryConfig.receipt;
      const to=config.emailField?submission.answers[config.emailField]:undefined;
      if(typeof to!=="string")throw Error("Missing receipt email");
      // Fixed administrator-written text only; no attacker-controlled subject/body interpolation.
      await ctx.email.send({to,subject:config.subject,text:config.message});
    }
    status="sent";
  }catch{
    // Do not log submitted answers, recipients or transport errors containing personal data.
    ctx.log.warn("Form email delivery did not complete",{submissionId:id,kind});
  }
  await changeDelivery(ctx,id,kind,["sending"],status);
}
