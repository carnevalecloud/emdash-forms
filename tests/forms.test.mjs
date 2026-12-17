import assert from "node:assert/strict";
import {test} from "node:test";
import {formSchema,newForm,publicForm,validateAnswers,formDataToInput,csvCell,submissionsCsv} from "../dist/core/index.js";
import {acceptSubmission} from "../dist/server/submit.js";
import {deliver} from "../dist/server/delivery.js";
import {reserveRate,pruneExpired} from "../dist/server/storage.js";

class Store {
  rows=new Map(); version=0;
  async get(id){return structuredClone(this.rows.get(id)?.value ?? null);}
  async getVersioned(id){return structuredClone(this.rows.get(id) ?? null);}
  async compareAndSet(id,revision,value){
    if((this.rows.get(id)?.revision??null)!==revision)return {applied:false};
    const next=String(++this.version);this.rows.set(id,{revision:next,value:structuredClone(value)});
    return {applied:true,revision:next};
  }
  async compareAndDelete(id,revision){
    if(this.rows.get(id)?.revision!==revision)return {applied:false};
    this.rows.delete(id);return {applied:true};
  }
  async query({where={},limit=100}={}){
    const items=[...this.rows].filter(([,r])=>Object.entries(where).every(([k,v])=>typeof v==="object"?(v.lte===undefined||r.value[k]<=v.lte)&&(v.gt===undefined||r.value[k]>v.gt):r.value[k]===v)).map(([id,row])=>({id,data:structuredClone(row.value)}));
    return {items:items.slice(0,limit),hasMore:items.length>limit};
  }
  async count(where){return (await this.query({where,limit:Infinity})).items.length;}
  async deleteMany(ids){return ids.filter(id=>this.rows.delete(id)).length;}
}
const form=()=>formSchema.parse({...newForm(),status:"published",notification:{enabled:true,recipients:["staff@example.com"],subject:"Contact received",replyToField:"f_email"}});
const record=f=>({...f,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
async function context(f=form(),email=null){
  const ctx={storage:{forms:new Store(),submissions:new Store(),rate_limits:new Store()},kv:new Store(),email,settings:{get:async()=>null},requestMeta:{ip:"192.0.2.42"},log:{warn(){}},url:path=>"https://site.example"+path};
  const rev=(await ctx.storage.forms.compareAndSet(f.slug,null,record(f))).revision;
  return {ctx,rev};
}
const fields={f_name:"Paul",f_email:"visitor@example.com",f_message:"Hello"};
const entries=(rev,nonce=crypto.randomUUID(),extra={})=>Object.entries({_form:"contact",_revision:rev,_submission:nonce,...fields,...extra}).flatMap(([name,value])=>(Array.isArray(value)?value:[value]).map(x=>({name,kind:"text",value:x})));
test("private config stays out of the public projection",()=>{
  const view=publicForm(record(form()),"1","key");
  assert.equal(view.revision,"1");assert.equal(view.fields.length,3);
  assert.equal(JSON.stringify(view).includes("staff@example.com"),false);
  assert.equal(view.notification,undefined);assert.equal(view.receipt,undefined);
});
test("form definition rejects unsafe redirect, invalid conditions and unprotected receipts",()=>{
  const f=form();
  assert.equal(formSchema.safeParse({...f,successPath:"//evil.example"}).success,false);
  assert.equal(formSchema.safeParse({...f,fields:f.fields.map((x,i)=>i===0?{...x,showWhen:{fieldId:"f_email",equals:"x"}}:x)}).success,false);
  assert.equal(formSchema.safeParse({...f,receipt:{enabled:true,emailField:"f_email"}}).success,false);
  assert.equal(formSchema.safeParse({...f,notification:{enabled:true,recipients:["staff@example.com\r\nBCC: spam@example.com"]}}).success,false);
});
test("server validation rejects unknown, duplicate, missing and invalid email answers",()=>{
  for(const input of [{...fields,admin:"yes"},{...fields,f_name:["one","two"]},{...fields,f_message:" "},{...fields,f_email:"bad"},{...fields,f_email:"a,b@example.com"},{...fields,f_email:"hello@example.com\r\nBCC: a@example.com"}])assert.equal(validateAnswers(form(),input).ok,false);
  assert.deepEqual(validateAnswers(form(),fields),{ok:true,answers:fields});
  assert.throws(()=>formDataToInput([{name:"f_name",kind:"file"}]));
});
test("conditions, choices and date/number bounds are validated on the server",()=>{
  const f=formSchema.parse({slug:"test",title:"Test",fields:[
    {id:"f_kind",label:"Kind",type:"radio",options:[{value:"a",label:"A"},{value:"b",label:"B"}]},
    {id:"f_detail",label:"Detail",type:"text",required:true,showWhen:{fieldId:"f_kind",equals:"a"}},
    {id:"f_options",label:"Options",type:"checkboxes",options:[{value:"yes",label:"Yes"},{value:"no",label:"No"}]},
    {id:"f_number",label:"Number",type:"number",min:1,max:10},
    {id:"f_date",label:"Date",type:"date"},
    {id:"f_agree",label:"Agree",type:"checkbox",required:true}
  ]});
  const valid={f_kind:"b",f_detail:"discard me",f_options:["yes","no"],f_number:"2.5",f_date:"2028-02-29",f_agree:"yes"};
  const good=validateAnswers(f,valid);assert.equal(good.ok,true);assert.equal(good.answers.f_detail,undefined);
  for(const change of [{f_kind:"x"},{f_kind:"a",f_detail:""},{f_options:["yes","yes"]},{f_number:"11"},{f_date:"2027-02-29"},{f_agree:"false"}])assert.equal(validateAnswers(f,{...valid,...change}).ok,false);
});
test("submission persists with no email transport and idempotent replay cannot duplicate it",async()=>{
  const {ctx,rev}=await context();const nonce=crypto.randomUUID();
  assert.equal((await acceptSubmission(ctx,entries(rev,nonce))).ok,true);
  assert.equal((await acceptSubmission(ctx,entries(rev,nonce))).ok,true);
  assert.equal((await acceptSubmission(ctx,entries(rev,nonce,{f_message:"different"}))).status,409);
  assert.equal(await ctx.storage.submissions.count({}),1);
  const row=await ctx.storage.submissions.get("contact:"+nonce);
  assert.equal(row.notification.status,"not_configured");assert.deepEqual(row.answers,fields);
});
test("closed and stale forms are rejected; honeypot does not persist",async()=>{
  const {ctx,rev}=await context();
  assert.equal((await acceptSubmission(ctx,entries("old"))).status,409);
  assert.equal((await acceptSubmission(ctx,entries(rev,undefined,{_website:"spam"}))).ok,true);
  assert.equal(await ctx.storage.submissions.count({}),0);
  await ctx.storage.forms.compareAndSet("contact",rev,record({...form(),status:"closed"}));
  assert.equal((await acceptSubmission(ctx,entries(rev))).status,404);
});
test("notification sends to configured recipient, safely fails and can be retried",async()=>{
  const messages=[];const {ctx,rev}=await context(form(),{send:async()=>{throw Error("transport failed");}});const nonce=crypto.randomUUID(),id="contact:"+nonce;
  assert.equal((await acceptSubmission(ctx,entries(rev,nonce))).ok,true);
  assert.equal((await ctx.storage.submissions.get(id)).notification.status,"failed");
  ctx.email={send:async m=>{messages.push(m);}};
  await Promise.all([deliver(ctx,id,"notification"),deliver(ctx,id,"notification")]);
  assert.equal(messages.length,1);assert.equal(messages[0].to,"staff@example.com");assert.equal(messages[0].replyTo,"visitor@example.com");
  assert.equal((await ctx.storage.submissions.get(id)).notification.status,"sent");
});
test("concurrent submits with the same nonce produce one submission and one email",async()=>{
  const messages=[];const {ctx,rev}=await context(form(),{send:async m=>{messages.push(m);}});const nonce=crypto.randomUUID();
  const results=await Promise.all([acceptSubmission(ctx,entries(rev,nonce)),acceptSubmission(ctx,entries(rev,nonce))]);
  assert.ok(results.every(x=>x.ok));assert.equal(messages.length,1);assert.equal(await ctx.storage.submissions.count({}),1);
});
test("per-IP rate limit also counts invalid attempts",async()=>{
  const {ctx,rev}=await context();
  for(let i=0;i<6;i++)assert.equal((await acceptSubmission(ctx,entries(rev,undefined,{f_email:"bad"}))).status,422);
  assert.equal((await acceptSubmission(ctx,entries(rev))).status,429);
  assert.equal(await ctx.storage.submissions.count({}),0);
});
test("persistent rate limiter obeys its bound with concurrent reservations",async()=>{
  const {ctx}=await context();
  const result=await Promise.all(Array.from({length:8},()=>reserveRate(ctx,"test","identity",4,600000,1e12)));
  assert.ok(result.filter(Boolean).length<=4);assert.ok(result.some(Boolean));
  assert.equal([...ctx.storage.rate_limits.rows.keys()].some(x=>x.includes("identity")),false);
});
test("Turnstile fails closed; valid verification allows fixed receipt",async()=>{
  const messages=[];const protectedForm=formSchema.parse({...form(),requireTurnstile:true,receipt:{enabled:true,emailField:"f_email",subject:"Receipt",message:"We received your request."}});
  const {ctx,rev}=await context(protectedForm,{send:async m=>messages.push(m)});
  assert.equal((await acceptSubmission(ctx,entries(rev,undefined,{"cf-turnstile-response":"invalid"}))).status,422);
  ctx.settings={get:async()=> "test"};ctx.http={fetch:async()=>new Response(JSON.stringify({success:true,hostname:"site.example",action:"emdash_form"}))};
  assert.equal((await acceptSubmission(ctx,entries(rev,undefined,{"cf-turnstile-response":"valid"}))).ok,true);
  assert.equal(messages.length,2);assert.equal(messages[1].to,"visitor@example.com");assert.equal(messages[1].text,"We received your request.");
  assert.equal((await acceptSubmission(ctx,entries(rev,undefined,{"cf-turnstile-response":"valid"}))).ok,true);
  assert.equal(messages.length,3);
});
test("retention removes expired values and rate-limit entries",async()=>{
  const {ctx,rev}=await context();const nonce=crypto.randomUUID(),id="contact:"+nonce;
  await acceptSubmission(ctx,entries(rev,nonce));
  const row=await ctx.storage.submissions.getVersioned(id);
  await ctx.storage.submissions.compareAndSet(id,row.revision,{...row.value,expiresAt:"2020-01-01T00:00:00.000Z"});
  await ctx.storage.rate_limits.compareAndSet("old",null,{count:1,expiresAt:"2020-01-01T00:00:00.000Z"});
  assert.deepEqual(await pruneExpired(ctx),{submissions:1,rateLimits:1,more:false});
});
test("CSV escapes delimiters and neutralizes spreadsheet formula injection",async()=>{
  assert.equal(csvCell('one,"two"'),'"one,""two"""');assert.equal(csvCell("=1+1"), "\"'=1+1\"");
  const {ctx,rev}=await context();const nonce=crypto.randomUUID();
  await acceptSubmission(ctx,entries(rev,nonce,{f_message:"=SUM(1,2)"}));
  const csv=submissionsCsv([await ctx.storage.submissions.get("contact:"+nonce)]);
  assert.ok(csv.includes("Notification"));assert.ok(csv.includes("visitor@example.com"));assert.ok(csv.includes("'=SUM(1,2)"));
});
