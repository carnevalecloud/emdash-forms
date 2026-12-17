import { z } from "zod";
export const SLUG = /^[a-z0-9][a-z0-9-]{0,59}$/;
export const FIELD_ID = /^f_[a-z0-9_]{1,38}$/;
export const submissionStatuses = ["new","read","replied","archived","spam"] as const;
export const fieldTypes = ["text","textarea","email","tel","number","date","select","radio","checkbox","checkboxes"] as const;
export const slugSchema = z.string().regex(SLUG, "Use lowercase letters, digits and hyphens");
const label = z.string().trim().min(1).max(120);
const email = z.string().trim().max(254).email().refine(x=>!/[\r\n]/.test(x));
const safePath = z.string().max(200).regex(/^\/(?!\/)[a-zA-Z0-9/_-]*$/, "Use a same-site path such as /thank-you");
const choice = z.object({value:z.string().trim().min(1).max(120),label}).strict();
export const fieldSchema = z.object({
  id:z.string().regex(FIELD_ID), type:z.enum(fieldTypes), label,
  help:z.string().max(300).default(""), placeholder:z.string().max(120).default(""),
  required:z.boolean().default(false), width:z.enum(["full","half"]).default("full"),
  options:z.array(choice).max(25).default([]),
  min:z.number().finite().optional(), max:z.number().finite().optional(),
  showWhen:z.object({fieldId:z.string().regex(FIELD_ID),equals:z.string().max(120)}).strict().optional(),
}).strict().superRefine((f,ctx)=>{
  const optionsType=["select","radio","checkboxes"].includes(f.type);
  if(optionsType&&!f.options.length)ctx.addIssue({code:"custom",path:["options"],message:"Add at least one choice"});
  if(new Set(f.options.map(x=>x.value)).size!==f.options.length)ctx.addIssue({code:"custom",path:["options"],message:"Choice values must be unique"});
  if(["text","textarea"].includes(f.type)){
    const cap=f.type==="text"?1000:10000;
    if([f.min,f.max].some(x=>x!==undefined&&(!Number.isInteger(x)||x<0||x>cap)))ctx.addIssue({code:"custom",message:"Text length must be a nonnegative whole number within the field limit"});
  }
  if(f.min!==undefined&&f.max!==undefined&&f.min>f.max)ctx.addIssue({code:"custom",message:"Minimum cannot exceed maximum"});
});
export const formSchema = z.object({
  slug:slugSchema, title:label, description:z.string().max(1000).default(""),
  status:z.enum(["draft","published","closed"]).default("draft"),
  fields:z.array(fieldSchema).min(1).max(30),
  submitLabel:label.default("Send message"), successMessage:z.string().trim().min(1).max(500).default("Thank you. Your message has been received."),
  successPath:safePath.optional(), retentionDays:z.number().int().min(1).max(365).default(90),
  notification:z.object({
    enabled:z.boolean().default(false), recipients:z.array(email).max(5).default([]),
    subject:z.string().trim().min(1).max(180).refine(x=>!/[\r\n]/.test(x)).default("New form submission"),
    replyToField:z.string().regex(FIELD_ID).optional(),
  }).strict().default({enabled:false,recipients:[],subject:"New form submission"}),
  receipt:z.object({
    enabled:z.boolean().default(false),
    emailField:z.string().regex(FIELD_ID).optional(),
    subject:z.string().trim().min(1).max(180).refine(x=>!/[\r\n]/.test(x)).default("Thank you for contacting us"),
    message:z.string().trim().min(1).max(1000).default("We received your message and will be in touch soon."),
  }).strict().default({enabled:false,subject:"Thank you for contacting us",message:"We received your message and will be in touch soon."}),
  requireTurnstile:z.boolean().default(false),
}).strict().superRefine((form,ctx)=>{
  const ids=new Set<string>();
  form.fields.forEach((field,index)=>{
    if(ids.has(field.id))ctx.addIssue({code:"custom",path:["fields",index,"id"],message:"Field IDs must be unique"});
    if(field.showWhen&&!ids.has(field.showWhen.fieldId))ctx.addIssue({code:"custom",path:["fields",index,"showWhen"],message:"A condition must refer to an earlier field"});
    ids.add(field.id);
  });
  const isEmail=(id:string|undefined)=>!!id&&form.fields.some(f=>f.id===id&&f.type==="email");
  if(form.notification.enabled&&!form.notification.recipients.length)ctx.addIssue({code:"custom",path:["notification","recipients"],message:"Add a notification recipient"});
  if(form.notification.replyToField&&!isEmail(form.notification.replyToField))ctx.addIssue({code:"custom",path:["notification","replyToField"],message:"Choose an email field"});
  if(form.receipt.enabled&&(!isEmail(form.receipt.emailField)||!form.requireTurnstile))ctx.addIssue({code:"custom",path:["receipt"],message:"Receipts require an email field and Turnstile protection"});
});
export type Field = z.infer<typeof fieldSchema>;
export type FormDefinition = z.infer<typeof formSchema>;
export type FormRecord = FormDefinition & {createdAt:string;updatedAt:string};
export type PublicForm = Pick<FormDefinition,"slug"|"title"|"description"|"fields"|"submitLabel"|"successMessage"|"requireTurnstile"> & {revision:string;turnstileSiteKey?:string};
export type Answer = string | string[];
export type Answers = Record<string,Answer>;
export type DeliveryStatus = "pending"|"sending"|"sent"|"failed"|"disabled"|"not_configured";
export interface Delivery {
  status:DeliveryStatus; attempts:number; updatedAt:string;
}
export interface Submission {
  id:string; formSlug:string; formTitle:string; formRevision:string; createdAt:string; expiresAt:string;
  status:typeof submissionStatuses[number]; answers:Answers;
  fields:{id:string;label:string;type:Field["type"]}[];
  fingerprint:string; notification:Delivery; receipt:Delivery;
  // Snapshot private destination/config at acceptance; retry does not route to a changed recipient.
  deliveryConfig:{notification:FormDefinition["notification"];receipt:FormDefinition["receipt"]};
}
export function publicForm(form:FormRecord,revision:string,turnstileSiteKey?:string):PublicForm {
  return {slug:form.slug,title:form.title,description:form.description,fields:form.fields,submitLabel:form.submitLabel,successMessage:form.successMessage,requireTurnstile:form.requireTurnstile,revision,...(form.requireTurnstile&&turnstileSiteKey?{turnstileSiteKey}:{})};
}
export function newForm(slug="contact"):FormDefinition {
  return formSchema.parse({slug,title:"Contact form",fields:[
    {id:"f_name",type:"text",label:"Name",required:true,width:"half"},
    {id:"f_email",type:"email",label:"Email",required:true,width:"half"},
    {id:"f_message",type:"textarea",label:"Message",required:true}
  ]});
}
