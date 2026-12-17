import type { RouteContext } from "emdash";
import { slugSchema,type Submission } from "../core/model.js";
import { validateAnswers,formDataToInput } from "../core/validation.js";
import { digest,reserveRate,stores } from "./storage.js";
import { deliver } from "./delivery.js";
type InputEntry={name:string;kind:string;value?:string};
export interface SubmitResult {status:number;ok:boolean;message:string;errors?:Record<string,string>;successPath?:string}
const invalid=(message:string,status=400,errors?:Record<string,string>):SubmitResult=>({status,ok:false,message,errors});
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
async function captcha(ctx:RouteContext,token:unknown):Promise<boolean>{
  const secret=await ctx.settings.get<string>("turnstileSecret");
  const key=await ctx.settings.get<string>("turnstileSiteKey");
  if(!secret||!key||typeof token!=="string"||!token||token.length>2048||!ctx.http)return false;
  try{
    const response=await ctx.http.fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({secret,response:token}).toString()});
    if(!response.ok)return false;
    const data=await response.json() as {success?:boolean;hostname?:string;action?:string};
    return data.success===true&&data.hostname===new URL(ctx.url("/")).hostname&&data.action==="emdash_form";
  }catch{return false;}
}
export async function acceptSubmission(ctx:RouteContext,entries:readonly InputEntry[]):Promise<SubmitResult>{
  let data:Record<string,string|string[]>;
  try{data=formDataToInput(entries);}catch{return invalid("Files and invalid field values are not supported.");}
  const {_form:slug,_revision:revision,_submission:nonce,_website:honeypot,"cf-turnstile-response":token,...input}=data;
  if(!slugSchema.safeParse(slug).success||typeof nonce!=="string"||!UUID.test(nonce)||typeof revision!=="string"||revision.length>128)return invalid("The form is unavailable or outdated. Refresh the page and try again.");
  const {forms,submissions}=stores(ctx);
  const current=await forms.getVersioned(slug as string);
  if(!current||current.value.status!=="published")return invalid("This form is not available.",404);
  const form=current.value;
  const success=():SubmitResult=>({status:200,ok:true,message:form.successMessage,successPath:form.successPath});
  if(honeypot!==undefined&&honeypot!=="")return success(); // silent bot trap; no records or email
  // Same nonce and original fields are an idempotent retry. The result never discloses the saved submission.
  const id=`${form.slug}:${nonce.toLowerCase()}`;
  const fingerprint=await digest(JSON.stringify([revision,Object.keys(input).sort().map(k=>[k,input[k]])]));
  const prior=await submissions.get(id);
  if(prior)return prior.fingerprint===fingerprint?success():invalid("This form was already submitted. Refresh to send another response.",409);
  if(current.revision!==revision)return invalid("The form changed. Refresh the page and try again.",409);
  // Use the host-attested request IP only when available; the global form limit works without one.
  const ip=ctx.requestMeta.ip;
  if(ip&&!await reserveRate(ctx,"ip:"+form.slug,ip,6,600000))return invalid("Too many attempts. Please try again in a few minutes.",429);
  if(!await reserveRate(ctx,"form:"+form.slug,"all",120,600000))return invalid("This form is temporarily busy. Please try again later.",429);
  const checked=validateAnswers(form,input);
  if(!checked.ok)return invalid("Please review the highlighted fields.",422,checked.errors);
  if(form.requireTurnstile&&!await captcha(ctx,token))return invalid("Please complete the spam verification, then try again.",422);
  const now=new Date();
  const receiptAddress=form.receipt.emailField?checked.answers[form.receipt.emailField]:undefined;
  // Even after CAPTCHA, receipts are separately limited per destination to reduce abuse.
  const sendReceipt=form.receipt.enabled&&typeof receiptAddress==="string"&&await reserveRate(ctx,"receipt:"+form.slug,receiptAddress.toLowerCase(),1,3600000);
  const timestamp=now.toISOString();
  const record:Submission={
    id,formSlug:form.slug,formTitle:form.title,formRevision:revision,
    createdAt:timestamp,expiresAt:new Date(+now+form.retentionDays*86400000).toISOString(),status:"new",
    answers:checked.answers,fields:form.fields.map(({id,label,type})=>({id,label,type})),fingerprint,
    notification:{status:form.notification.enabled?"pending":"disabled",attempts:0,updatedAt:timestamp},
    receipt:{status:sendReceipt?"pending":"disabled",attempts:0,updatedAt:timestamp},
    deliveryConfig:{notification:form.notification,receipt:form.receipt},
  };
  const saved=await submissions.compareAndSet(id,null,record);
  if(!saved.applied){
    const existing=await submissions.get(id);
    return existing?.fingerprint===fingerprint?success():invalid("This form was already submitted. Refresh to try again.",409);
  }
  // Durable storage is the acceptance boundary; delivery errors never cause the visitor to resend.
  for(const kind of ["notification","receipt"] as const){
    if(record[kind].status==="pending"){
      try{await deliver(ctx,id,kind);}catch{ctx.log.warn("Stored submission requires delivery review",{submissionId:id,kind});}
    }
  }
  return success();
}
