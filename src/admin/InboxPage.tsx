import { useEffect,useState } from "react";
import { Button } from "@cloudflare/kumo";
import { apiFetch } from "emdash/plugin-utils";
import {submissionStatuses,type Submission,type FormRecord} from "../core/model.js";
import {asText} from "../core/validation.js";
import {BASE,request} from "./api.js";
import "./forms.css";
type Row={id:string;data:Submission};
type Version={value:Submission;revision:string};
const format=(iso:string)=>new Date(iso).toLocaleString();
export function InboxPage(){
  const [rows,setRows]=useState<Row[]>([]);
  const [cursor,setCursor]=useState<string|undefined>();
  const [forms,setForms]=useState<{id:string;data:FormRecord}[]>([]);
  const [filter,setFilter]=useState("");
  const [status,setStatus]=useState("");
  const [search,setSearch]=useState("");
  const [selected,setSelected]=useState<Version|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const [loading,setLoading]=useState(false);
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{request<{items:typeof forms}>("forms-list?limit=100").then(r=>setForms(r.items)).catch(e=>setError(e.message));},[]);
  useEffect(()=>{
    let alive=true;setLoading(true);setError("");setSelected(null);
    const q=new URLSearchParams({limit:"50",...(filter?{formSlug:filter}:{}),...(status?{status}:{})});
    request<{items:Row[];hasMore:boolean;cursor?:string}>("submissions-list?"+q).then(r=>{if(alive){setRows(r.items);setCursor(r.hasMore?r.cursor:undefined)}}).catch(e=>{if(alive)setError(e.message)}).finally(()=>{if(alive)setLoading(false)});
    return()=>{alive=false};
  },[filter,status,refresh]);
  async function details(id:string){setError("");try{const r=await request<{submission:Version}>("submission-get?id="+encodeURIComponent(id));setSelected(r.submission);}catch(e){setError(e instanceof Error?e.message:"Could not open submission");}}
  async function more(){if(!cursor)return;setLoading(true);try{
    const q=new URLSearchParams({limit:"50",cursor,...(filter?{formSlug:filter}:{}),...(status?{status}:{})});
    const r=await request<{items:Row[];hasMore:boolean;cursor?:string}>("submissions-list?"+q);setRows(old=>[...old,...r.items]);setCursor(r.hasMore?r.cursor:undefined);
  }catch(e){setError(e instanceof Error?e.message:"Unable to load more");}finally{setLoading(false)}}
  async function mutate(route:string,payload:unknown,success:string,reloadDetails=true){setBusy(true);setError("");setNotice("");const id=selected?.value.id;try{await request(route,"POST",payload);setNotice(success);if(id&&reloadDetails){const r=await request<{submission:Version}>("submission-get?id="+encodeURIComponent(id));setSelected(r.submission);setRows(old=>old.map(row=>row.id===id?{id,data:r.submission.value}:row).filter(row=>!status||row.data.status===status));}else{setSelected(null);setRefresh(i=>i+1);}}
    catch(e){setError(e instanceof Error?e.message:"Request failed");}finally{setBusy(false)}}
  async function exportCsv(){if(!filter)return;setError("");setBusy(true);try{
    const res=await apiFetch(BASE+"export?formSlug="+encodeURIComponent(filter));if(!res.ok)throw Error("Export failed. The limit is 1,000 submissions.");
    const url=URL.createObjectURL(await res.blob());const a=document.createElement("a");a.href=url;a.download=filter+"-submissions.csv";a.click();URL.revokeObjectURL(url);setNotice("CSV export generated.");
  }catch(e){setError(e instanceof Error?e.message:"Export failed");}finally{setBusy(false)}}
  const visible=rows.filter(row=>!search||[row.data.formTitle,...Object.values(row.data.answers).map(asText)].join(" ").toLowerCase().includes(search.toLowerCase()));
  const row=selected?.value;
  return <section className="cf-app"><header className="cf-header"><div><h1>Submissions</h1><p>Private form inbox and notification delivery status.</p></div><a className="cf-link" href="/_emdash/admin/plugins/emdash-forms/forms">Manage forms →</a></header>
    {error&&<p className="cf-error" role="alert">{error}</p>}{notice&&<p className="cf-notice" role="status">{notice}</p>}
    <div className="cf-toolbar"><div className="cf-row"><select aria-label="Filter form" value={filter} onChange={e=>setFilter(e.target.value)}><option value="">All forms</option>{forms.map(f=><option value={f.id} key={f.id}>{f.data.title}</option>)}</select><select aria-label="Filter status" value={status} onChange={e=>setStatus(e.target.value)}><option value="">All statuses</option>{submissionStatuses.map(s=><option value={s} key={s}>{s}</option>)}</select><input aria-label="Search loaded submissions" placeholder="Search loaded results" value={search} onChange={e=>setSearch(e.target.value)}/></div><div className="cf-row"><Button disabled={!filter||busy} onClick={()=>void exportCsv()}>Export CSV</Button><Button disabled={busy} onClick={()=>{if(window.confirm("Permanently remove expired submissions and expired rate-limit records?"))void mutate("cleanup",{},"Expired records cleaned up.",false)}}>Clean up expired</Button></div></div>
    <div className="cf-inbox"><div className="cf-panel cf-inbox-list">{loading&&!rows.length?<p>Loading…</p>:!visible.length?<p>No matching submissions.</p>:visible.map(item=><button key={item.id} type="button" className="cf-record" data-active={row?.id===item.id} onClick={()=>void details(item.id)}><strong>{item.data.formTitle}</strong><span>{Object.values(item.data.answers).map(asText).join(" · ").slice(0,100)}</span><small>{format(item.data.createdAt)} · {item.data.status} · Email: {item.data.notification.status}</small></button>)}{cursor&&<Button disabled={loading} onClick={()=>void more()}>Load more</Button>}<small>Search filters the loaded page(s); use Load more for older entries.</small></div>
    {row&&selected?<div className="cf-panel"><div className="cf-toolbar"><h2>{row.formTitle}</h2><span className="cf-pill">{row.status}</span></div><small>Received {format(row.createdAt)} · Expires {format(row.expiresAt)}</small>
      <dl className="cf-answers">{row.fields.filter(f=>Object.hasOwn(row.answers,f.id)).map(f=><div key={f.id}><dt>{f.label}</dt><dd>{asText(row.answers[f.id])}</dd></div>)}</dl>
      <label>Inbox status<select disabled={busy} value={row.status} onChange={e=>void mutate("submission-status",{id:row.id,revision:selected.revision,status:e.target.value},"Status updated.")}>{submissionStatuses.map(s=><option key={s}>{s}</option>)}</select></label>
      <h3>Delivery</h3>{(["notification","receipt"] as const).map(kind=><div key={kind} className="cf-toolbar"><span>{kind==="notification"?"Staff email":"Confirmation"}: <strong>{row[kind].status}</strong> ({row[kind].attempts} attempts)</span>{["pending","failed","not_configured"].includes(row[kind].status)&&row[kind].attempts<5&&row.status!=="spam"&&<Button disabled={busy} onClick={()=>{if(window.confirm("Retry email delivery? A previous uncertain delivery may have reached the recipient."))void mutate("submission-retry",{id:row.id,kind},"Delivery attempt completed; check status.")}}>Retry</Button>}</div>)}
      {row.notification.status==="sending"||row.receipt.status==="sending"?<p className="cf-callout">A delivery may have been interrupted. Verify the provider before taking further action; automatic retry is disabled for uncertain sends.</p>:null}
      <button className="cf-danger" type="button" disabled={busy} onClick={()=>{if(window.confirm("Permanently delete this submission? This cannot remove emailed copies."))void mutate("submission-delete",{id:row.id,revision:selected.revision},"Submission deleted.",false)}}>Delete permanently</button>
    </div>:<div className="cf-panel cf-empty"><h2>Select a submission</h2><p>Review details, change status or retry notification delivery.</p></div>}</div>
  </section>
}
