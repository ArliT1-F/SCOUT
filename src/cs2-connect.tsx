import React,{useEffect,useState} from 'react';
import {apiFetch} from './session';
// Connect CS2, in one place for the control panel's CS2 feed card and the app dashboard. One button
// writes CS2's connection file with this host's token (server/cs2.ts); when CS2 is not found on its own
// (a Steam library on another drive, an internet café image) the operator pastes CS2's folder once and
// SCOUT remembers it. Nothing here shows or handles the token itself.

export interface Cs2View {folders:{dir:string;installed:boolean;current:boolean}[];tokenSet:boolean;port:number}
interface ConnectResult extends Cs2View {written:string[];disabled:string[]}

export function Cs2Connect({receiving,canConnect,compact=false}:{receiving:boolean;canConnect:boolean;compact?:boolean}){
 const [view,setView]=useState<Cs2View|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const [askFolder,setAskFolder]=useState(false);
 const [folder,setFolder]=useState('');
 useEffect(()=>{apiFetch('/api/cs2').then(res=>res.ok?res.json():null).then(body=>{if(body)setView(body)}).catch(()=>{})},[]);
 const connected=!!view?.folders.some(entry=>entry.current);
 async function connect(options:{newToken?:boolean;dir?:string}={}){
  setBusy(true);setError('');setNotice('');
  try{
   const res=await apiFetch('/api/cs2/connect',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options)});
   const body=await res.json().catch(()=>({}));
   if(!res.ok){setError(body.error||'CS2 could not be connected.');if(body.code==='not-cs2')setAskFolder(true);return}
   const result=body as ConnectResult;setView(result);
   if(!result.written.length){setAskFolder(true);setError('SCOUT could not find CS2 on this PC. Paste CS2’s folder below and SCOUT will remember it.');return}
   setAskFolder(false);setFolder('');
   const old=result.disabled.length?` ${result.disabled.length} old connection file${result.disabled.length===1?' was':'s were'} sending an outdated token and ${result.disabled.length===1?'has':'have'} been switched off.`:'';
   setNotice(`CS2 is connected${options.newToken?' with a new token':''}.${old} Now fully quit CS2 and start it again.`);
  }catch{setError('The SCOUT host could not be reached.')}
  finally{setBusy(false)}
 }
 if(receiving&&!notice) return null;
 return <div className={'cs2-connect'+(compact?' compact':'')}>
  <div className="cs2-connect-row">
   <div className="cs2-connect-text">
    <b>{receiving?'CS2 is sending match data':connected?'CS2 is set up on this PC':view&&!view.folders.length?'CS2 wasn’t found automatically':'Connect CS2 to SCOUT'}</b>
    <small>{connected?'If packets are still rejected, press Reconnect CS2, then fully restart CS2.':'One click writes SCOUT’s connection file into CS2 with this PC’s private token. No folders or files to edit.'}</small>
   </div>
   {canConnect?<div className="cs2-connect-actions">
    <button type="button" className="button primary" disabled={busy} onClick={()=>void connect()}>{busy?'Connecting…':connected?'Reconnect CS2':'Connect CS2'}</button>
    {view?.tokenSet&&<button type="button" className="button" disabled={busy} title="Make a new private token and update CS2, for example if the old one was shared" onClick={()=>void connect({newToken:true})}>New token</button>}
   </div>:<small className="cs2-connect-note">Ask the owner to press Connect CS2.</small>}
  </div>
  {canConnect&&(askFolder?<form className="cs2-connect-folder" onSubmit={event=>{event.preventDefault();if(folder.trim())void connect({dir:folder})}}>
   <label className="field"><span>CS2 FOLDER</span><input value={folder} maxLength={500} placeholder="D:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive" onChange={event=>setFolder(event.target.value)}/></label>
   <button type="submit" className="button" disabled={busy||!folder.trim()}>Use this folder</button>
   <small>In Steam, right-click Counter-Strike 2 → Manage → Browse local files, then copy the address from the top of that window.</small>
  </form>:!connected&&view&&<button type="button" className="cs2-connect-link" onClick={()=>setAskFolder(true)}>CS2 is installed somewhere else?</button>)}
  {error&&<p className="cs2-connect-error" role="alert">{error}</p>}
  {notice&&<p className="cs2-connect-notice" role="status">{notice}</p>}
 </div>;
}
