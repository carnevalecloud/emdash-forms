import { z } from "zod";
import { fieldSchema,slugSchema,type PublicForm } from "./core/model.js";
const output=z.object({slug:slugSchema,title:z.string(),description:z.string(),fields:z.array(fieldSchema).max(30),submitLabel:z.string(),successMessage:z.string(),requireTurnstile:z.boolean(),revision:z.string().max(128),turnstileSiteKey:z.string().optional()});
/** Fetch only the public projection. Supply a trusted deployment origin, never a visitor-controlled URL. */
export async function getForm(slug:string,options:{origin:string|URL;fetcher?:typeof fetch}):Promise<PublicForm|null>{
  const parsed=slugSchema.parse(slug);
  const origin=new URL(options.origin);
  if(!["http:","https:"].includes(origin.protocol)||origin.username||origin.password)throw Error("Expected a trusted HTTP(S) site origin.");
  const url=new URL("/_emdash/api/plugins/emdash-forms/form",origin.origin);url.searchParams.set("slug",parsed);
  const result=await (options.fetcher??fetch)(url,{headers:{Accept:"application/json"},cache:"no-store",redirect:"error"});
  if(result.status===404)return null;
  if(!result.ok)throw Error("Unable to load form.");
  const body=z.object({ok:z.literal(true),form:output}).parse(await result.json());
  if(body.form.slug!==slug)throw Error("Unexpected form response.");
  return body.form;
}
