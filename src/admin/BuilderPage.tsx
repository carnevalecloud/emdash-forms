import { useEffect,useState,type DragEvent } from "react";
import { Button } from "@cloudflare/kumo";
import {fieldTypes,newForm,type Field,type FormDefinition,type FormRecord} from "../core/model.js";
import {request} from "./api.js";
import "./forms.css";
type Row={id:string;data:FormRecord};
type FormVersion={value:FormRecord;revision:string};
const typeNames:Record<Field["type"],string>={text:"Single line",textarea:"Paragraph",email:"Email",tel:"Phone",number:"Number",date:"Date",select:"Dropdown",radio:"Radio buttons",checkbox:"Checkbox",checkboxes:"Multiple checkboxes"};
const choiceTypes=["select","radio","checkboxes"];
function createField(type:Field["type"]):Field{
  return {id:"f_"+crypto.randomUUID().replaceAll("-","").slice(0,16),type,label:typeNames[type],help:"",placeholder:"",required:false,width:"full",options:choiceTypes.includes(type)?[{label:"Option 1",value:"Option 1"},{label:"Option 2",value:"Option 2"}]:[]};
}
function preview(field:Field){
  const attrs={disabled:true,placeholder:field.placeholder||field.label};
  if(field.type==="textarea")return <textarea {...attrs} rows={3}/>;
  if(field.type==="select")return <select disabled><option>Choose an option</option>{field.options.map((o,i)=><option key={i}>{o.label}</option>)}</select>;
  if(field.type==="radio"||field.type==="checkboxes")return <div className="cf-options">{field.options.map((o,i)=><label key={i}><input disabled type={field.type==="radio"?"radio":"checkbox"}/>{o.label}</label>)}</div>;
  if(field.type==="checkbox")return <label><input disabled type="checkbox"/> {field.label}</label>;
  return <input {...attrs} type={field.type==="text"?"text":field.type}/>;
}
export function BuilderPage(){
  const [forms,setForms]=useState<Row[]>([]);
  const [cursor,setCursor]=useState<string|undefined>();
  const [emailAvailable,setEmailAvailable]=useState(false);
  const [form,setForm]=useState<FormDefinition|null>(null);
  const [revision,setRevision]=useState<string|null>(null);
  const [selected,setSelected]=useState<string|null>(null);
  const [recipientText,setRecipients]=useState("");
  const [newSlug,setNewSlug]=useState("");
  const [addType,setAddType]=useState<Field["type"]>("text");
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [dirty,setDirty]=useState(false);
  const [loading,setLoading]=useState(true);
  const [drag,setDrag]=useState<string|null>(null);
  function load(next?:string){
    setLoading(true);
    return request<{items:Row[];cursor?:string;hasMore:boolean;emailAvailable:boolean}>("forms-list?limit=50"+(next?"&cursor="+encodeURIComponent(next):""))
      .then(r=>{setForms(old=>next?[...old,...r.items]:r.items);setCursor(r.hasMore?r.cursor:undefined);setEmailAvailable(r.emailAvailable);})
      .catch(e=>setError(String(e.message??e))).finally(()=>setLoading(false));
  }
  useEffect(()=>{void load()},[]);
  function patch(p:Partial<FormDefinition>){setDirty(true);setForm(old=>old?{...old,...p}:old);}
  function patchField(id:string,p:Partial<Field>){if(form)patch({fields:form.fields.map(f=>f.id===id?{...f,...p}:f)});}
  function discard(){return !dirty||window.confirm("Discard unsaved form changes?");}
  async function openForm(slug:string){
    if(!discard())return;setError("");setNotice("");setBusy(true);
    try{const r=await request<{form:FormVersion}>("form-get?slug="+encodeURIComponent(slug));
      const {createdAt,updatedAt,...definition}=r.form.value;setForm(definition);setRevision(r.form.revision);setRecipients(definition.notification.recipients.join("\n"));setSelected(null);setDirty(false);
    }catch(e){setError(e instanceof Error?e.message:"Unable to load form");}finally{setBusy(false);}
  }
  function create(){
    if(!discard())return;const slug=newSlug.trim();if(!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)){setError("Enter a unique lowercase slug, such as contact-us.");return}
    setForm(newForm(slug));setNewSlug("");setRevision(null);setSelected(null);setRecipients("");setDirty(true);setError("");setNotice("");
  }
  function move(id:string,delta:number){
    if(!form)return;const fields=[...form.fields];const index=fields.findIndex(f=>f.id===id);const target=index+delta;
    if(index<0||target<0||target>=fields.length)return;[fields[index],fields[target]]=[fields[target],fields[index]];patch({fields});
  }
  function onDrop(event:DragEvent,target:string){
    event.preventDefault();if(!form||!drag||drag===target)return;const fields=[...form.fields],i=fields.findIndex(f=>f.id===drag),j=fields.findIndex(f=>f.id===target);
    if(i<0||j<0)return;const [field]=fields.splice(i,1);fields.splice(j,0,field!);patch({fields});setDrag(null);
  }
  function remove(id:string){if(!form)return;patch({fields:form.fields.filter(f=>f.id!==id).map(f=>f.showWhen?.fieldId===id?{...f,showWhen:undefined}:f),notification:{...form.notification,replyToField:form.notification.replyToField===id?undefined:form.notification.replyToField},receipt:{...form.receipt,emailField:form.receipt.emailField===id?undefined:form.receipt.emailField}});setSelected(null);}
  async function save(status:FormDefinition["status"]){
    if(!form)return;setError("");setNotice("");setBusy(true);
    try{
      const payload={...form,status,notification:{...form.notification,recipients:recipientText.split(/[,\n]/).map(x=>x.trim()).filter(Boolean)}};
      const r=await request<{form:FormVersion}>("form-save","POST",{form:payload,revision});
      const {createdAt,updatedAt,...definition}=r.form.value;setForm(definition);setRevision(r.form.revision);setDirty(false);setNotice(status==="published"?"Form published.":status==="closed"?"Form closed.":"Draft saved.");await load();
    }catch(e){setError(e instanceof Error?e.message:"Unable to save form");}finally{setBusy(false);}
  }
  const field=form?.fields.find(f=>f.id===selected);
  const previousFields=form?.fields.slice(0,form.fields.findIndex(f=>f.id===selected))??[];
  return <section className="cf-app">
    <header className="cf-header"><div><h1>Forms</h1><p>Build forms and manage notifications.</p></div><a className="cf-link" href="/_emdash/admin/plugins/emdash-forms/inbox">Open submissions →</a></header>
    {error&&<p className="cf-error" role="alert">{error}</p>}{notice&&<p className="cf-notice" role="status">{notice}</p>}
    {!emailAvailable&&!loading&&<p className="cf-callout">No email provider is configured. Submissions are still saved. Configure EmDash Settings → Email before enabling notifications.</p>}
    <div className="cf-builder">
      <aside className="cf-sidebar"><h2>Your forms</h2><div className="cf-row"><input aria-label="New form slug" placeholder="contact-us" value={newSlug} onChange={e=>setNewSlug(e.target.value)}/><Button disabled={busy} onClick={create}>New</Button></div>
        {loading&&!forms.length?<p>Loading…</p>:!forms.length?<p>Create your first form.</p>:forms.map(row=><button type="button" key={row.id} className="cf-record" data-active={row.id===form?.slug} onClick={()=>void openForm(row.id)}><strong>{row.data.title}</strong><small>{row.id} · {row.data.status}</small></button>)}
        {cursor&&<Button onClick={()=>void load(cursor)}>Load more</Button>}
      </aside>
      {!form?<div className="cf-empty"><h2>Build your first form</h2><p>Choose a slug, add fields, then publish to your website.</p></div>:<div className="cf-main">
        <div className="cf-toolbar"><div><span className="cf-pill">{form.status}</span> <small>{form.slug}{dirty?" · Unsaved changes":""}</small></div><div className="cf-row"><Button disabled={busy} onClick={()=>void save("draft")}>Save draft</Button>{form.status==="published"&&<Button disabled={busy} onClick={()=>void save("closed")}>Close</Button>}<button className="cf-primary" disabled={busy} onClick={()=>void save("published")}>Publish</button></div></div>
        <div className="cf-panel"><label>Form title<input value={form.title} onChange={e=>patch({title:e.target.value})}/></label><label>Description<textarea rows={2} value={form.description} onChange={e=>patch({description:e.target.value})}/></label></div>
        <div className="cf-editor">
          <div className="cf-panel cf-canvas"><div className="cf-toolbar"><h2>Fields</h2><div className="cf-row"><select aria-label="Field type" value={addType} onChange={e=>setAddType(e.target.value as Field["type"])}>{fieldTypes.map(t=><option key={t} value={t}>{typeNames[t]}</option>)}</select><Button disabled={form.fields.length>=30} onClick={()=>{const f=createField(addType);patch({fields:[...form.fields,f]});setSelected(f.id)}}>Add</Button></div></div>
          <div className="cf-field-grid">{form.fields.map((f,i)=><div key={f.id} className="cf-field-card" data-selected={selected===f.id} data-width={f.width} draggable onDragStart={()=>setDrag(f.id)} onDragOver={e=>e.preventDefault()} onDrop={e=>onDrop(e,f.id)} onDragEnd={()=>setDrag(null)}>
            <div className="cf-toolbar"><button className="cf-field-title" type="button" onClick={()=>setSelected(f.id)}>{f.label||"Untitled"} {f.required&&"*"}</button><div className="cf-row"><button title="Move up" aria-label={"Move "+f.label+" up"} disabled={i===0} onClick={()=>move(f.id,-1)}>↑</button><button title="Move down" aria-label={"Move "+f.label+" down"} disabled={i===form.fields.length-1} onClick={()=>move(f.id,1)}>↓</button></div></div>
            {preview(f)}{f.help&&<small>{f.help}</small>}{f.showWhen&&<small>Conditional field</small>}
            </div>)}</div>
          <button type="button" className="cf-preview-submit" disabled>{form.submitLabel}</button></div>
          {field?<div className="cf-panel cf-inspector"><div className="cf-toolbar"><h2>Edit field</h2><button className="cf-danger" type="button" onClick={()=>remove(field.id)}>Remove</button></div><small>{typeNames[field.type]} · {field.id}</small>
            <label>Label<input value={field.label} onChange={e=>patchField(field.id,{label:e.target.value})}/></label>
            <label>Help text<input value={field.help} onChange={e=>patchField(field.id,{help:e.target.value})}/></label>
            <label>Placeholder<input value={field.placeholder} onChange={e=>patchField(field.id,{placeholder:e.target.value})}/></label>
            <label>Width<select value={field.width} onChange={e=>patchField(field.id,{width:e.target.value as Field["width"]})}><option value="full">Full width</option><option value="half">Half width</option></select></label>
            <label className="cf-check"><input type="checkbox" checked={field.required} onChange={e=>patchField(field.id,{required:e.target.checked})}/> Required</label>
            {choiceTypes.includes(field.type)&&<label>Choices (one per line)<textarea rows={5} value={field.options.map(x=>x.label).join("\n")} onChange={e=>patchField(field.id,{options:e.target.value.split("\n").map(x=>({label:x,value:x}))})}/></label>}
            {["number","text","textarea"].includes(field.type)&&<><label>Minimum {field.type==="number"?"value":"length"}<input type="number" value={field.min??""} onChange={e=>patchField(field.id,{min:e.target.value===""?undefined:Number(e.target.value)})}/></label><label>Maximum {field.type==="number"?"value":"length"}<input type="number" value={field.max??""} onChange={e=>patchField(field.id,{max:e.target.value===""?undefined:Number(e.target.value)})}/></label></>}
            <label>Show when<select value={field.showWhen?.fieldId??""} onChange={e=>patchField(field.id,{showWhen:e.target.value?{fieldId:e.target.value,equals:"yes"}:undefined})}><option value="">Always show</option>{previousFields.map(f=><option value={f.id} key={f.id}>{f.label}</option>)}</select></label>
            {field.showWhen&&<label>Equals<input value={field.showWhen.equals} onChange={e=>patchField(field.id,{showWhen:{fieldId:field.showWhen!.fieldId,equals:e.target.value}})}/></label>}
          </div>:<div className="cf-panel cf-inspector"><h2>Field settings</h2><p>Select a field to customize it. Drag fields or use the move buttons to reorder.</p></div>}
        </div>
        <div className="cf-panel"><h2>After submission</h2><label>Button label<input value={form.submitLabel} onChange={e=>patch({submitLabel:e.target.value})}/></label><label>Success message<textarea rows={2} value={form.successMessage} onChange={e=>patch({successMessage:e.target.value})}/></label><label>Optional same-site thank-you page<input placeholder="/thank-you" value={form.successPath??""} onChange={e=>patch({successPath:e.target.value||undefined})}/></label><label>Keep submissions for (days)<input type="number" min={1} max={365} value={form.retentionDays} onChange={e=>patch({retentionDays:Number(e.target.value)})}/></label><small>Retention is applied to new submissions. Email copies and backups are not removed by this setting.</small></div>
        <div className="cf-panel"><h2>Email notifications</h2><label className="cf-check"><input type="checkbox" checked={form.notification.enabled} onChange={e=>patch({notification:{...form.notification,enabled:e.target.checked}})}/> Notify site staff</label>
          {form.notification.enabled&&<><label>Recipients (one email per line)<textarea rows={3} value={recipientText} onChange={e=>{setRecipients(e.target.value);setDirty(true)}}/></label><label>Subject<input value={form.notification.subject} onChange={e=>patch({notification:{...form.notification,subject:e.target.value}})}/></label><label>Reply-to field<select value={form.notification.replyToField??""} onChange={e=>patch({notification:{...form.notification,replyToField:e.target.value||undefined}})}><option value="">Provider default</option>{form.fields.filter(f=>f.type==="email").map(f=><option key={f.id} value={f.id}>{f.label}</option>)}</select></label></>}
          <label className="cf-check"><input type="checkbox" checked={form.requireTurnstile} onChange={e=>patch({requireTurnstile:e.target.checked,receipt:{...form.receipt,enabled:e.target.checked?form.receipt.enabled:false}})}/> Require Cloudflare Turnstile (optional, configure in plugin settings)</label>
          <label className="cf-check"><input type="checkbox" disabled={!form.requireTurnstile} checked={form.receipt.enabled} onChange={e=>patch({receipt:{...form.receipt,enabled:e.target.checked}})}/> Send a fixed confirmation email to the visitor</label>
          {form.receipt.enabled&&<><label>Visitor email field<select value={form.receipt.emailField??""} onChange={e=>patch({receipt:{...form.receipt,emailField:e.target.value||undefined}})}><option value="">Choose email field</option>{form.fields.filter(f=>f.type==="email").map(f=><option key={f.id} value={f.id}>{f.label}</option>)}</select></label><label>Confirmation subject<input value={form.receipt.subject} onChange={e=>patch({receipt:{...form.receipt,subject:e.target.value}})}/></label><label>Confirmation message<textarea rows={3} value={form.receipt.message} onChange={e=>patch({receipt:{...form.receipt,message:e.target.value}})}/></label></>}
        </div>
        {revision&&<div className="cf-panel"><h2>Embed this form</h2><code>{'<Form slug="'+form.slug+'" />'}</code><Button onClick={()=>void navigator.clipboard.writeText('<Form slug="'+form.slug+'" />').then(()=>setNotice("Embed snippet copied.")).catch(()=>setError("Copy unavailable; select the snippet manually."))}>Copy snippet</Button></div>}
      </div>}
    </div>
  </section>
}
