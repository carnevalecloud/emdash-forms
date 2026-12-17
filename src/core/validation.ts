import { z } from "zod";
import { type Answer,type Answers,type Field,type FormDefinition } from "./model.js";
export type ValidationResult = {ok:true;answers:Answers}|{ok:false;errors:Record<string,string>};
const emailPattern=z.email().max(254);
const trimmed=(s:string)=>s.trim();
const validDate=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
export function isVisible(field:Field,accepted:Answers):boolean {
  if(!field.showWhen)return true;
  const answer=accepted[field.showWhen.fieldId];
  return Array.isArray(answer)?answer.includes(field.showWhen.equals):answer===field.showWhen.equals;
}
/** Trust only definition fields; ignore hidden values and reject unknown fields or duplicate scalar input. */
export function validateAnswers(form:Pick<FormDefinition,"fields">,input:Record<string,unknown>):ValidationResult {
  const errors:Record<string,string>={};
  const answers:Answers={};
  const allowed=new Set(form.fields.map(f=>f.id));
  if(Object.keys(input).some(id=>!allowed.has(id)))return {ok:false,errors:{_form:"Unexpected form fields."}};
  for(const field of form.fields){
    if(!isVisible(field,answers))continue;
    const raw=input[field.id];
    const values=raw===undefined?[]:Array.isArray(raw)?raw:[raw];
    const fail=(message:string)=>{errors[field.id]=message;};
    if(values.some(x=>typeof x!=="string")){fail("Invalid field value.");continue;}
    const strings=(values as string[]).map(trimmed).filter(Boolean);
    if(!strings.length){if(field.required)fail("This field is required.");continue;}
    if(field.type!=="checkboxes"&&values.length>1){fail("Enter a single value.");continue;}
    if(strings.length>25||strings.some(s=>s.length>10000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s))){fail("Invalid or excessively long value.");continue;}
    const value=strings[0]!;
    if(field.type==="checkboxes"){
      const options=new Set(field.options.map(o=>o.value));
      if(strings.some(s=>!options.has(s))||new Set(strings).size!==strings.length){fail("Choose valid options.");continue;}
      answers[field.id]=strings;continue;
    }
    if(field.type==="select"||field.type==="radio"){
      if(!field.options.some(x=>x.value===value)){fail("Choose a valid option.");continue;}
    } else if(field.type==="checkbox"&&value!=="yes"){fail("Invalid checkbox value.");continue;}
    else if(field.type==="email"&&(!emailPattern.safeParse(value).success||value.length>254||/[\r\n]/.test(value))){fail("Enter a valid email address.");continue;}
    else if(field.type==="tel"&&(!/^[+0-9(). xX#-]{3,40}$/.test(value)||!/[0-9]/.test(value))){fail("Enter a valid phone number.");continue;}
    else if(field.type==="date"&&!validDate(value)){fail("Enter a valid date.");continue;}
    else if(field.type==="number"){
      const n=Number(value);
      if(!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)||!Number.isFinite(n)||n<(field.min??-1e12)||n>(field.max??1e12)){fail("Enter a number within the allowed range.");continue;}
    } else if(field.type==="text"||field.type==="textarea"){
      const max=Math.min(field.max??(field.type==="textarea"?5000:500),field.type==="textarea"?10000:1000);
      if(value.length>max||value.length<(field.min??0)||(field.type==="text"&&/[\r\n]/.test(value))){fail("Text length or format is invalid.");continue;}
    }
    answers[field.id]=value;
  }
  return Object.keys(errors).length?{ok:false,errors}:{ok:true,answers};
}
export function asText(answer:Answer|undefined):string {
  return Array.isArray(answer)?answer.join(", "):answer??"";
}
export function formDataToInput(entries:readonly {name:string;kind:string;value?:string}[]){
  const data:Record<string,string|string[]>=Object.create(null);
  for(const entry of entries){
    if(entry.kind!=="text"||typeof entry.value!=="string"||entry.name.length>64)throw Error("Files and invalid field names are not supported");
    if(Object.hasOwn(data,entry.name))data[entry.name]=[...([data[entry.name]].flat()),entry.value];
    else data[entry.name]=entry.value;
  }
  return data;
}
