import {format} from 'node:util';
// The host's own log, kept in memory so the app can show it: an operator chasing "why is nothing
// showing?" can open the Host log panel instead of hunting for a console window. The last few hundred
// lines are kept; nothing is written to disk here.
//
// Every line is redacted before it is stored: the current values of the secrets the host knows about
// (panel token, GSI token, service keys, the saved start.gg token) are masked down to their last four
// characters, as are ?token= query values, so the panel can show the log to a signed-in operator
// without handing out a credential.

export type LogLevel='info'|'warn'|'error';
export interface LogEntry {seq:number;at:number;level:LogLevel;text:string}

export const mask=(secret:string)=>secret.length>8?`•••${secret.slice(-4)}`:'•••';

export class Logbook {
 private entries:LogEntry[]=[];
 private seq=0;
 constructor(private readonly secrets:()=>string[]=()=>[],private readonly limit=500,private readonly now:()=>number=Date.now){}
 redact(text:string):string {
  let out=text;
  for(const secret of this.secrets()) if(secret&&secret.length>=6) out=out.split(secret).join(mask(secret));
  // Unlock links and anything else that carries a token in a query string.
  out=out.replace(/([?&](?:token|invite|reset|link)=)([^&\s"']+)/gi,(_m,key:string,value:string)=>key+(value.startsWith('•••')?value:mask(decodeURIComponent(value))));
  return out;
 }
 add(level:LogLevel,text:string){
  const line=this.redact(text).replace(/\u001b\[[0-9;]*m/g,'').slice(0,2000);
  this.entries.push({seq:++this.seq,at:this.now(),level,text:line});
  if(this.entries.length>this.limit) this.entries.splice(0,this.entries.length-this.limit);
 }
 /** Entries after `after` (a seq the reader already has), oldest first. */
 since(after=0):LogEntry[] {return this.entries.filter(entry=>entry.seq>after)}
 /** Mirror console.log/info/warn/error into the logbook; the console keeps printing as before. */
 capture(target:Pick<Console,'log'|'info'|'warn'|'error'>=console){
  const wrap=(name:'log'|'info'|'warn'|'error',level:LogLevel)=>{
   const original=target[name].bind(target);
   target[name]=(...args:unknown[])=>{original(...args);try{this.add(level,format(...args))}catch{}};
  };
  wrap('log','info');wrap('info','info');wrap('warn','warn');wrap('error','error');
  return this;
 }
}
