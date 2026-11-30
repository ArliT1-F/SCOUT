// Opt-in error reports. Off until the owner of a venue host switches them on (Desktop app → Error
// reports). Then the host sends what went wrong — host errors, and script errors from its panel and
// overlay pages — to the SCOUT website, so problems at events are seen without anyone mailing a log.
//
// What a report carries: the SCOUT version, the platform (win32/linux…), where it happened (host,
// panel, output), the error message and stack, a count and when. What it never carries: tokens and
// keys (redacted with the host's secret list), home-folder user names (paths become C:\Users\~),
// e-mail addresses, IP addresses, match data, team names. Duplicates within ten minutes are counted
// instead of resent, and at most 30 distinct reports leave a host per hour.
import {mkdir,readFile,appendFile,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

export const REPORT_SOURCES=['host','panel','output','shell'] as const;
export type ReportSource=typeof REPORT_SOURCES[number];
export interface ErrorReport {source:ReportSource;message:string;stack:string;version:string;platform:string;count:number;firstAt:number;lastAt:number}

/** Removes what a report must never carry. */
export function scrub(text:string,secrets:string[]=[]):string {
 let out=String(text||'');
 for(const secret of secrets) if(secret&&secret.length>=6) out=out.split(secret).join('[redacted]');
 // A Windows user folder may contain spaces ("Ada Lovelace"): up to the next separator.
 out=out.replace(/([A-Za-z]:\\(?:Users|Documents and Settings)\\)[^\\/'"\r\n]+/gi,'$1~')
  .replace(/(\/(?:home|Users)\/)[^/\s'"]+/g,'$1~')
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,'[email]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,'[ip]')
  .replace(/([?&](?:token|key|password|secret|invite|reset)=)[^&\s"']+/gi,'$1[redacted]');
 return out;
}
const fingerprint=(report:Pick<ErrorReport,'source'|'message'|'stack'>)=>`${report.source}|${report.message}|${report.stack.split('\n').slice(0,2).join('|')}`;

export const reportSchema=z.object({
 source:z.enum(REPORT_SOURCES),
 message:z.string().max(500),
 stack:z.string().max(4000).optional().default(''),
 version:z.string().max(40).optional().default('unknown'),
 platform:z.string().max(40).optional().default('unknown'),
 count:z.number().int().min(1).max(100000).optional().default(1),
 firstAt:z.number().int().nonnegative().optional(),
 lastAt:z.number().int().nonnegative().optional(),
}).strip();

/** The venue host's side: collects errors and, only while switched on, sends them to the website. */
export class ErrorReporter {
 private enabled=false;
 private pending=new Map<string,ErrorReport>();
 private recent=new Map<string,number>();
 private sentThisHour:number[]=[];
 private timer?:ReturnType<typeof setInterval>;
 private lastSentAt:number|null=null;
 private lastError:string|null=null;
 constructor(private readonly options:{endpoint:string;version:string;platform:string;settingsFile:string;secrets:()=>string[];fetch?:typeof fetch;now?:()=>number;flushMs?:number}){}
 private now(){return (this.options.now||Date.now)()}
 async load(){
  try{this.enabled=JSON.parse(await readFile(this.options.settingsFile,'utf8'))?.enabled===true}
  catch(error:any){if(error?.code!=='ENOENT') console.warn(`[reports] ${this.options.settingsFile} unreadable: ${error?.message}`)}
  if(this.enabled) this.start();
  return this;
 }
 view(){return {enabled:this.enabled,endpoint:this.options.endpoint,pending:this.pending.size,lastSentAt:this.lastSentAt,lastError:this.lastError}}
 async setEnabled(on:boolean){
  this.enabled=on;
  if(!on){this.pending.clear();this.stop()}else this.start();
  await mkdir(path.dirname(this.options.settingsFile),{recursive:true});
  await writeFile(this.options.settingsFile,JSON.stringify({enabled:on},null,1)+'\n');
 }
 private start(){this.stop();this.timer=setInterval(()=>void this.flush(),this.options.flushMs??30_000);this.timer.unref?.()}
 stop(){if(this.timer) clearInterval(this.timer);this.timer=undefined}
 /** Notes an error. Does nothing at all while reports are off. */
 capture(source:ReportSource,error:unknown){
  if(!this.enabled) return;
  const raw=error instanceof Error?error:new Error(typeof error==='string'?error:JSON.stringify(error));
  const secrets=this.options.secrets();
  const message=scrub(raw.message||String(raw),secrets).slice(0,500);
  const stack=scrub(raw.stack||'',secrets).split('\n').slice(0,12).join('\n').slice(0,4000);
  const now=this.now();
  const key=fingerprint({source,message,stack});
  const pending=this.pending.get(key);
  if(pending){pending.count++;pending.lastAt=now;return}
  // Sent in the last ten minutes: counted with the next one instead of sent again.
  if((this.recent.get(key)??0)>now-10*60_000) return;
  this.pending.set(key,{source,message,stack,version:this.options.version,platform:this.options.platform,count:1,firstAt:now,lastAt:now});
  if(this.pending.size>50) this.pending.delete(this.pending.keys().next().value!);
 }
 /** Sends what is pending. Returns how many were sent. */
 async flush():Promise<number> {
  if(!this.enabled||!this.pending.size) return 0;
  const now=this.now();
  this.sentThisHour=this.sentThisHour.filter(at=>at>now-60*60_000);
  const room=Math.max(0,30-this.sentThisHour.length);
  const batch=[...this.pending.entries()].slice(0,Math.min(10,room));
  if(!batch.length) return 0;
  try{
   const response=await (this.options.fetch||fetch)(this.options.endpoint,{method:'POST',headers:{'Content-Type':'application/json','User-Agent':`SCOUT/${this.options.version}`},body:JSON.stringify({reports:batch.map(([,report])=>report)}),signal:AbortSignal.timeout(10_000)});
   if(!response.ok) throw new Error(`the report server answered ${response.status}`);
   for(const [key] of batch){this.pending.delete(key);this.recent.set(key,now);this.sentThisHour.push(now)}
   this.lastSentAt=now;this.lastError=null;
   return batch.length;
  }catch(error:any){
   this.lastError=String(error?.message||error);
   return 0;
  }
 }
}

/** The website's side: a bounded inbox the owner reads. */
export class ReportInbox {
 constructor(private readonly file:string,private readonly limit=2000){}
 async add(reports:ErrorReport[],receivedAt=Date.now()){
  if(!reports.length) return;
  await mkdir(path.dirname(this.file),{recursive:true});
  await appendFile(this.file,reports.map(report=>JSON.stringify({...report,receivedAt})).join('\n')+'\n');
  const lines=(await readFile(this.file,'utf8')).split('\n').filter(Boolean);
  if(lines.length>this.limit){await writeFile(this.file+'.tmp',lines.slice(-this.limit).join('\n')+'\n');await rename(this.file+'.tmp',this.file)}
 }
 async list(max=200):Promise<(ErrorReport&{receivedAt:number})[]> {
  try{
   return (await readFile(this.file,'utf8')).split('\n').filter(Boolean).slice(-max).reverse()
    .map(line=>{try{return JSON.parse(line)}catch{return null}}).filter(Boolean);
  }catch(error:any){if(error?.code==='ENOENT') return [];throw error}
 }
}
