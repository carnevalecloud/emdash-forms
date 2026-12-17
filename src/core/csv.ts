import { type Submission } from "./model.js";
import { asText } from "./validation.js";
/** Protect against spreadsheet formula execution; preserve commas, quotes and newlines. */
export function csvCell(value:string):string {
  if(/^\s*[=+@-]|^[\t\r\n]/.test(value)) value="'"+value;
  return '"'+value.replace(/"/g,'""')+'"';
}
export function submissionsCsv(rows:readonly Submission[]):string {
  const fields=new Map<string,string>();
  for(const row of rows)for(const f of row.fields)fields.set(f.id,f.label);
  const head=["Submission ID","Form","Received (UTC)","Status","Notification","Receipt",...fields.values()];
  return [head,...rows.map(row=>[row.id,row.formTitle,row.createdAt,row.status,row.notification.status,row.receipt.status,...Array.from(fields.keys(),id=>asText(row.answers[id]))])].map(r=>r.map(csvCell).join(",")).join("\r\n")+"\r\n";
}
