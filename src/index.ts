import { definePlugin,definePluginRoute,pluginResponse,type PluginDescriptor,type PluginContext } from "emdash";
import { z } from "zod";
import { formSchema,slugSchema,publicForm,submissionStatuses,submissionsCsv } from "./core/index.js";
import { stores,pruneExpired } from "./server/storage.js";
import { acceptSubmission } from "./server/submit.js";
import { deliver } from "./server/delivery.js";

export const VERSION="0.1.0";
export const PLUGIN_ID="emdash-forms";
const entrypoint="@carnevalecloud/emdash-forms";
const idSchema=z.string().min(1).max(128).regex(/^[a-z0-9:-]+$/);
const revisionSchema=z.string().min(1).max(128);
const pagination=z.object({limit:z.coerce.number().int().min(1).max(100).default(25),cursor:z.string().max(2000).optional()});
const formsList=pagination.extend({status:z.enum(["draft","published","closed"]).optional()});
const submissionsList=pagination.extend({formSlug:slugSchema.optional(),status:z.enum(submissionStatuses).optional()});
const permission="plugins:manage" as const;
const error=(message:string)=>({ok:false as const,message});
function rawJson(status:number,body:unknown){return pluginResponse({status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"},body:{kind:"text",value:JSON.stringify(body)}});}
async function maintenance(ctx:PluginContext){await ctx.cron?.schedule("forms-retention",{schedule:"0 3 * * *"});}
export function formsPlugin():PluginDescriptor {
  return { id:PLUGIN_ID,version:VERSION,format:"native",entrypoint,adminEntry:entrypoint+"/admin" };
}
export default formsPlugin;
export function createPlugin(){
  return definePlugin({
    id:PLUGIN_ID,displayName:"Forms for EmDash",description:"Private form submissions and native form builder",version:VERSION,
    capabilities:["email:send","network:request"],allowedHosts:["challenges.cloudflare.com"],
    storage:{
      forms:{indexes:["status","updatedAt"]},
      submissions:{indexes:["formSlug","status","createdAt","expiresAt"]},
      rate_limits:{indexes:["expiresAt"]},
    },
    hooks:{
      "plugin:install":async (_event,ctx)=>{await maintenance(ctx);},
      "plugin:activate":async (_event,ctx)=>{await maintenance(ctx);},
      "cron":async (_event,ctx)=>{await pruneExpired(ctx);},
    },
    admin:{
      entry:entrypoint+"/admin",
      pages:[{path:"/forms",label:"Form builder",icon:"clipboard-list",group:"Forms"},{path:"/inbox",label:"Submissions",icon:"inbox",group:"Forms"}],
      settingsSchema:{
        turnstileSiteKey:{type:"string",label:"Turnstile site key",description:"Optional public site key. Only required for protected forms."},
        turnstileSecret:{type:"secret",label:"Turnstile secret key",description:"Optional. Encrypted by EmDash; requires its encryption key."},
      }
    },
    routes:{
      form:definePluginRoute({public:true,methods:["GET"],request:{body:"none"},response:"raw",handler:async ctx=>{
        const parsed=slugSchema.safeParse(ctx.input.slug);
        if(!parsed.success)return rawJson(400,error("Invalid form."));
        const current=await stores(ctx).forms.getVersioned(parsed.data);
        if(!current||current.value.status!=="published")return rawJson(404,error("Form not available."));
        const siteKey=current.value.requireTurnstile?await ctx.settings.get<string>("turnstileSiteKey"):null;
        return rawJson(200,{ok:true,form:publicForm(current.value,current.revision,siteKey??undefined)});
      }}),
      submit:definePluginRoute({public:true,methods:["POST"],request:{body:"form-data",maxBytes:65536,headers:["accept"]},response:"raw",handler:async ctx=>{
        let result;
        try{result=await acceptSubmission(ctx,ctx.input.entries);}
        catch{ctx.log.warn("Form submission storage or validation unavailable");result={status:503,ok:false,message:"The form is temporarily unavailable. Please try again later."};}
        const accept=ctx.request.headers.get("accept")??"";
        if(accept.includes("application/json"))return rawJson(result.status,result);
        if(result.ok&&"successPath" in result&&result.successPath)return pluginResponse({status:303,headers:{location:result.successPath,"cache-control":"no-store"},body:{kind:"text",value:result.message}});
        return pluginResponse({status:result.status,headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store"},body:{kind:"text",value:result.message}});
      }}),
      "forms-list":definePluginRoute({permission,methods:["GET"],request:{body:"none"},handler:async ctx=>{
        const parsed=formsList.safeParse(ctx.input);if(!parsed.success)return error("Invalid list query.");
        const {limit,cursor,status}=parsed.data;
        return {ok:true,...await stores(ctx).forms.query({limit,cursor,where:status?{status}:undefined,orderBy:{updatedAt:"desc"}}),emailAvailable:!!ctx.email};
      }}),
      "form-get":definePluginRoute({permission,methods:["GET"],request:{body:"none"},handler:async ctx=>{
        const slug=slugSchema.safeParse(ctx.input.slug);if(!slug.success)return error("Invalid form.");
        const form=await stores(ctx).forms.getVersioned(slug.data);return form?{ok:true,form}:error("Form not found.");
      }}),
      "form-save":definePluginRoute({permission,methods:["POST"],request:{body:"json",maxBytes:131072},handler:async ctx=>{
        const parsed=z.object({form:formSchema,revision:revisionSchema.nullable()}).strict().safeParse(ctx.input);
        if(!parsed.success)return error(parsed.error.issues.map(x=>x.path.join(".")+": "+x.message).join("; ").slice(0,1500));
        const {form,revision}=parsed.data;const db=stores(ctx).forms;
        if(form.status==="published"&&form.requireTurnstile&&(!await ctx.settings.get("turnstileSiteKey")||!await ctx.settings.get("turnstileSecret")))return error("Configure both Turnstile keys before publishing a protected form.");
        const old=await db.getVersioned(form.slug);
        if(revision!==null&&old?.revision!==revision)return error("Form changed; reload before saving.");
        const timestamp=new Date().toISOString();
        const record={...form,createdAt:old?.value.createdAt??timestamp,updatedAt:timestamp};
        const saved=await db.compareAndSet(form.slug,revision,record);
        return saved.applied?{ok:true,form:{value:record,revision:saved.revision}}:error("A form with that slug already exists or changed.");
      }}),
      "submissions-list":definePluginRoute({permission,methods:["GET"],request:{body:"none"},handler:async ctx=>{
        const query=submissionsList.safeParse(ctx.input);if(!query.success)return error("Invalid list query.");
        const {limit,cursor,formSlug,status}=query.data;
        const where={...(formSlug?{formSlug}:{}),...(status?{status}:{})};
        // No expired submissions in normal inbox; use retention maintenance to physically remove them.
        return {ok:true,...await stores(ctx).submissions.query({limit,cursor,where:{...where,expiresAt:{gt:new Date().toISOString()}},orderBy:{createdAt:"desc"}}),emailAvailable:!!ctx.email};
      }}),
      "submission-get":definePluginRoute({permission,methods:["GET"],request:{body:"none"},handler:async ctx=>{
        const parsed=idSchema.safeParse(ctx.input.id);if(!parsed.success)return error("Invalid submission.");
        const submission=await stores(ctx).submissions.getVersioned(parsed.data);return submission&&submission.value.expiresAt>new Date().toISOString()?{ok:true,submission}:error("Submission not found.");
      }}),
      "submission-status":definePluginRoute({permission,methods:["POST"],request:{body:"json",maxBytes:4096},handler:async ctx=>{
        const parsed=z.object({id:idSchema,revision:revisionSchema,status:z.enum(submissionStatuses)}).strict().safeParse(ctx.input);
        if(!parsed.success)return error("Invalid status update.");
        const db=stores(ctx).submissions;const old=await db.getVersioned(parsed.data.id);
        if(!old||old.revision!==parsed.data.revision)return error("Submission changed; reload before editing.");
        const result=await db.compareAndSet(parsed.data.id,old.revision,{...old.value,status:parsed.data.status});
        return result.applied?{ok:true}:error("Submission changed; reload before editing.");
      }}),
      "submission-delete":definePluginRoute({permission,methods:["POST"],request:{body:"json",maxBytes:4096},handler:async ctx=>{
        const parsed=z.object({id:idSchema,revision:revisionSchema}).strict().safeParse(ctx.input);if(!parsed.success)return error("Invalid submission.");
        const result=await stores(ctx).submissions.compareAndDelete(parsed.data.id,parsed.data.revision);return result.applied?{ok:true}:error("Submission changed; reload before deleting.");
      }}),
      "submission-retry":definePluginRoute({permission,methods:["POST"],request:{body:"json",maxBytes:4096},handler:async ctx=>{
        const parsed=z.object({id:idSchema,kind:z.enum(["notification","receipt"])}).strict().safeParse(ctx.input);if(!parsed.success)return error("Invalid retry.");
        const current=await stores(ctx).submissions.get(parsed.data.id);
        if(!current||current.expiresAt<=new Date().toISOString()||current.status==="spam")return error("Submission not available for retry.");
        if(!["pending","failed","not_configured"].includes(current[parsed.data.kind].status)||current[parsed.data.kind].attempts>=5)return error("This notification cannot be retried automatically.");
        await deliver(ctx,parsed.data.id,parsed.data.kind);
        const latest=await stores(ctx).submissions.get(parsed.data.id);
        return {ok:true,status:latest?.[parsed.data.kind].status??"unavailable"};
      }}),
      export:definePluginRoute({permission,methods:["GET"],request:{body:"none"},response:"raw",handler:async ctx=>{
        // Require a specific form so columns cannot collide across unrelated forms.
        const slug=slugSchema.safeParse(ctx.input.formSlug);if(!slug.success)return rawJson(400,error("Choose a form to export."));
        const db=stores(ctx).submissions;const where={formSlug:slug.data,expiresAt:{gt:new Date().toISOString()}};
        if(await db.count(where)>1000)return rawJson(413,error("Export is limited to 1,000 active submissions."));
        const rows=[];let cursor:string|undefined;
        for(let page=0;page<10;page++){
          const result=await db.query({where,limit:100,cursor,orderBy:{createdAt:"desc"}});
          rows.push(...result.items.map(x=>x.data));
          if(!result.hasMore)return pluginResponse({status:200,headers:{"content-type":"text/csv; charset=utf-8","cache-control":"no-store","content-disposition":`attachment; filename="${slug.data}-submissions.csv"`},body:{kind:"text",value:submissionsCsv(rows)}});
          if(!result.cursor||result.cursor===cursor)break;cursor=result.cursor;
        }
        return rawJson(413,error("Export limit exceeded."));
      }}),
      cleanup:definePluginRoute({permission,methods:["POST"],request:{body:"json",maxBytes:1024},handler:async ctx=>({ok:true,...await pruneExpired(ctx)})})
    }
  });
}
