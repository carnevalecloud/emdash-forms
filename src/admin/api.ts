import { apiFetch,parseApiResponse } from "emdash/plugin-utils";
export const BASE="/_emdash/api/plugins/emdash-forms/";
export async function request<T>(route:string,method="GET",data?:unknown):Promise<T>{
  const response=await apiFetch(BASE+route,{method,...(data!==undefined?{headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}:{})});
  const result=await parseApiResponse<T&{ok?:boolean;message?:string}>(response,"Forms request failed.");
  if(result.ok===false)throw Error(result.message??"Request failed.");
  return result;
}
