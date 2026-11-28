import React,{useEffect,useRef,useState} from 'react';
import {apiFetch} from './session';
// The Host log: the SCOUT host's own recent output (server/logbook.ts), in the app, so an operator can
// see why something isn't working without a console window. Closed it costs nothing but a light poll
// for the problem count; open it follows the log live. Secrets are masked by the host before a line
// is ever stored, so what is shown (and copied) is safe to send to support.

interface LogEntry {seq:number;at:number;level:'info'|'warn'|'error';text:string}
const time=(at:number)=>new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});

export function HostLog({defaultOpen=false}:{defaultOpen?:boolean}){
 const [open,setOpen]=useState(defaultOpen);
 const [entries,setEntries]=useState<LogEntry[]>([]);
 const [problemsOnly,setProblemsOnly]=useState(false);
 const [error,setError]=useState('');
 const [copied,setCopied]=useState(false);
 // Opens by itself when the caller learns something is wrong (e.g. CS2 packets rejected), once.
 useEffect(()=>{if(defaultOpen)setOpen(true)},[defaultOpen]);
 const last=useRef(0);
 const box=useRef<HTMLDivElement>(null);
 const stick=useRef(true);
 useEffect(()=>{
  let stop=false;
  const tick=async()=>{
   try{
    const res=await apiFetch(`/api/logs?after=${last.current}`);
    if(!res.ok){const body=await res.json().catch(()=>({}));setError(res.status===403?'Only an owner or an operator with audit access can read the host log.':body.error||'The host log could not be read.');return}
    const body=await res.json();setError('');
    const fresh:LogEntry[]=body.entries||[];
    if(fresh.length){last.current=fresh[fresh.length-1].seq;setEntries(current=>[...current,...fresh].slice(-500))}
   }catch{setError('The SCOUT host could not be reached.')}
  };
  void tick();
  const timer=setInterval(()=>{if(!stop)void tick()},open?2000:10000);
  return()=>{stop=true;clearInterval(timer)};
 },[open]);
 useEffect(()=>{if(open&&stick.current&&box.current)box.current.scrollTop=box.current.scrollHeight},[entries,open,problemsOnly]);
 const shown=problemsOnly?entries.filter(entry=>entry.level!=='info'):entries;
 const problems=entries.filter(entry=>entry.level!=='info').length;
 async function copy(){
  const text=shown.map(entry=>`${new Date(entry.at).toISOString()} ${entry.level.toUpperCase().padEnd(5)} ${entry.text}`).join('\n');
  try{await navigator.clipboard.writeText(text);setCopied(true);setTimeout(()=>setCopied(false),1500)}catch{}
 }
 return <section className={'host-log'+(open?' open':'')}>
  <button type="button" className="host-log-head" aria-expanded={open} onClick={()=>setOpen(!open)}>
   <span className="host-log-caret" aria-hidden="true">{open?'▾':'▸'}</span>
   <b>Host log</b>
   <span className="host-log-sub">What SCOUT is doing, and why something isn’t working</span>
   {problems>0&&<span className="host-log-badge">{problems} problem{problems===1?'':'s'}</span>}
  </button>
  {open&&<div className="host-log-body">
   <div className="host-log-tools">
    <div className="host-log-filter" role="group" aria-label="Which lines to show">
     <button type="button" aria-pressed={!problemsOnly} onClick={()=>setProblemsOnly(false)}>All</button>
     <button type="button" aria-pressed={problemsOnly} onClick={()=>setProblemsOnly(true)}>Problems</button>
    </div>
    <button type="button" className="host-log-copy" disabled={!shown.length} onClick={()=>void copy()}>{copied?'Copied':'Copy'}</button>
   </div>
   {error&&<p className="host-log-error" role="alert">{error}</p>}
   <div className="host-log-lines" ref={box} onScroll={event=>{const el=event.currentTarget;stick.current=el.scrollHeight-el.scrollTop-el.clientHeight<24}} role="log" aria-live="polite">
    {shown.length?shown.map(entry=><div className={'host-log-line '+entry.level} key={entry.seq}><time>{time(entry.at)}</time><span>{entry.text}</span></div>)
     :<div className="host-log-empty">{problemsOnly?'No problems logged.':'Nothing logged yet.'}</div>}
   </div>
   <small className="host-log-note">Tokens and keys are masked to their last 4 characters, so you can copy this to SCOUT support.</small>
  </div>}
 </section>;
}
