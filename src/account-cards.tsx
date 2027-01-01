import React,{useCallback,useEffect,useState} from 'react';
import {AlertCircle,ArrowDownToLine,Check,Copy,Link2,Loader2,Plus,RefreshCw,ShieldCheck,Trash2,Trophy} from 'lucide-react';
import {apiFetch,platformApi as api} from './api';
import {Notice,statusLabel,statusTone} from './account-ui';
import type {AccountView,InstallationView} from '../server/beta';
import type {LicenceView} from '../server/licensing';
import type {PlatformSyncView,SyncState} from '../server/platform-sync';
// The account cards that only exist in the app: the launcher link, the tournaments and the owner's
// application review. The website never renders them and must not import this file.
const SYNC_LABELS:Record<SyncState,string>={synced:'SYNCED', 'update-available':'UPDATE AVAILABLE',revoked:'REVOKED','offline-grace':'OFFLINE · GRACE',offline:'OFFLINE',unlinked:'NOT LINKED',unsupported:'SYNC UNAVAILABLE'};
export function LauncherSyncStatus({sync,busy,onApply}:{sync?:PlatformSyncView;busy:boolean;onApply:()=>void}){
 if(!sync)return null;
 return <div className={'launcher-sync '+sync.state} aria-live="polite">
  <span className="launcher-link-head">{sync.state==='synced'?<Check size={11}/>:<AlertCircle size={11}/>}PLATFORM {SYNC_LABELS[sync.state]}</span>
  {sync.tournament&&<small>{sync.tournament.name} · config v{sync.tournament.configVersion}</small>}
  <small>{sync.message}</small>
  {!!sync.outboxCount&&<small>{sync.outboxCount.toLocaleString()} event(s) queued for delivery</small>}
  {sync.state==='offline-grace'&&sync.graceExpiresAt!==null&&<small>Grace until {new Date(sync.graceExpiresAt).toLocaleString()}</small>}
  {sync.state==='update-available'&&sync.update&&<><small>{sync.update.name} · platform v{sync.update.configVersion}</small><button className="mini-button" disabled={busy} onClick={onApply}><ArrowDownToLine size={11}/>Apply platform config</button></>}
 </div>;
}
// ------------------------------------------------------------------ the panel's own card
// The launcher side of the link, where the operator actually sees the code: a small card in the
// panel sidebar. It polls, so the moment the code is approved in the app (or on /login) the card
// turns into the linked account without anyone refreshing anything.
export function LauncherLinkCard(){
 const [state,setState]=useState<{mode:string;link:InstallationView;sync?:PlatformSyncView}|null>(null);
 const [licence,setLicence]=useState<LicenceView|null>(null);
 const [busy,setBusy]=useState(false);const [error,setError]=useState('');
 const load=React.useCallback(async()=>{
  try{
   const res=await apiFetch('/api/beta/link');if(res.ok)setState(await res.json());
   // The licence answer rides along: this card is where an operator looks when a launcher will not
   // start, so "not entitled" has to be visible here and not only in the Operations tab.
   const licenceRes=await apiFetch('/api/beta/license');if(licenceRes.ok)setLicence(await licenceRes.json());
  }catch{}
 },[]);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),8000);return()=>clearInterval(timer)},[load]);
 async function start(){
  setBusy(true);setError('');
  const res=await apiFetch('/api/beta/link/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})});
  const body=await res.json().catch(()=>({}) as any);
  setBusy(false);
  if(!res.ok){setError(body?.error||'Could not start a link.');return}
  void load();
 }
 async function unlink(){
  setBusy(true);setError('');
  const res=await apiFetch('/api/beta/link/unlink',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})});
  setBusy(false);
  if(!res.ok){setError('Could not unlink this installation.');return}
  void load();
 }
 async function applyPlatformConfig(){
  if(!window.confirm('Replace the live match config with the latest platform version? Local roster/map/bracket edits will be replaced. Radar, layout and overlay are unchanged.'))return;
  setBusy(true);setError('');
  try{
   const res=await apiFetch('/api/beta/link/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
   const body=await res.json().catch(()=>({}));
   if(!res.ok)setError(body.error||'Could not apply the platform config.');
   await load();
  }catch{setError('The host could not be reached. Your local config is unchanged.')}
  finally{setBusy(false)}
 }
 const link=state?.link;
 if(!link) return null;
 if(link.linked) return <div className="launcher-link linked">
  <span className="launcher-link-head"><Link2 size={13}/>LAUNCHER LINKED</span>
  <b>{link.email}</b>
  <small>{link.displayName||'SCOUT account'} · {"device "}{link.deviceId?.slice(0,6)||'—'}</small>
  <button className="mini-button" onClick={()=>void unlink()} disabled={busy}>Unlink</button>
  <LicenceLine licence={licence}/>
  <LauncherSyncStatus sync={state?.sync} busy={busy} onApply={()=>void applyPlatformConfig()}/>
  {error&&<span className="launcher-link-error">{error}</span>}
 </div>;
 if(link.pending) return <div className="launcher-link pending">
  <span className="launcher-link-head"><Loader2 className="spin" size={13}/>WAITING FOR APPROVAL</span>
  <b className="launcher-code">{link.pending.userCode}</b>
  <small>Sign in to the SCOUT app (or at <b>/login</b>) and approve this code. It expires {new Date(link.pending.expiresAt).toLocaleTimeString()}.</small>
  <button className="mini-button" onClick={()=>navigator.clipboard?.writeText(link.pending!.userCode).catch(()=>{})}><Copy size={11}/>Copy code</button>
  <LicenceLine licence={licence}/>
  {error&&<span className="launcher-link-error">{error}</span>}
 </div>;
 return <div className="launcher-link">
  <span className="launcher-link-head"><Link2 size={13}/>LAUNCHER NOT LINKED</span>
  <small>Link this installation to your SCOUT account so the platform knows which launcher is yours.</small>
  <button className="mini-button" onClick={()=>void start()} disabled={busy}>{busy?<Loader2 className="spin" size={11}/>:<Link2 size={11}/>}Link this installation</button>
  <LicenceLine licence={licence}/>
  {error&&<span className="launcher-link-error">{error}</span>}
 </div>;
}
// One line about entitlement, in the card an operator already looks at. `active`/`unknown`/`offline`
// may run, so they are stated quietly; anything else is a refusal to start the launcher and is
// coloured like one.
function LicenceLine({licence}:{licence:LicenceView|null}){
 if(!licence) return null;
 const runnable=['active','unknown','offline'].includes(licence.state);
 return <span className={'launcher-licence '+(runnable?'ok':'bad')} title={licence.message}>
  {runnable?<Check size={11}/>:<ShieldCheck size={11}/>}LICENCE {licence.state.toUpperCase()}{licence.enforced?' · ENFORCED':' · REPORTED'}
 </span>;
}
// ------------------------------------------------------------------ the review desk
// Authorized beta reviewers decide applications; invitation links are delivered to applicants by
// email and are never displayed or copied into the reviewer browser.
export function BetaApplicationsPanel(){
 const [state,setState]=useState<{mode:string;applications:AccountView[];invitations:Record<string,any>;link:InstallationView}|null>(null);
 const [busy,setBusy]=useState('');const [error,setError]=useState('');const [notice,setNotice]=useState('');
 const load=React.useCallback(async()=>{
  const res=await apiFetch('/api/beta/applications');
  if(!res.ok){setError('Sign in with an authorized SCOUT beta reviewer account to review applications.');return}
  setState(await res.json());setError('');
 },[]);
 useEffect(()=>{void load()},[load]);
 async function action(id:string,path:string,body:unknown){
  setBusy(id);setError('');setNotice('');
  const res=await apiFetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response=await res.json().catch(()=>({}) as any);setBusy('');
  if(!res.ok){setError(response?.error||'That action could not be saved.');return}
  if(path.endsWith('/resend-invitation'))setNotice(response.invitationDelivery?.status==='pending'?'Invitation is queued for delivery; the service will retry automatically.':'A replacement invitation was sent by email.');
  else if(body&&typeof body==='object'&&(body as any).decision==='approve')setNotice(response.invitationDelivery?.status==='pending'?'Application approved. Invitation queued; delivery will retry automatically.':'Application approved. A single-use invitation was emailed to the applicant.');
  else if(body&&typeof body==='object'&&(body as any).decision==='revoke')setNotice(`Access revoked for ${response.application?.email||'the account'}.`);
  else setNotice(`${response.application?.email||'Application'} was rejected.`);
  await load();
 }
 const applications=state?.applications??[],invitations=state?.invitations??{};
 const pending=applications.filter(entry=>entry.status==='pending').length;
 return <section className="panel detail-panel beta-applications">
  <div className="panel-heading"><h2>Beta applications <span className="subtle-pill">{pending} WAITING</span></h2><button className="text-button" onClick={()=>void load()}>Refresh<RefreshCw size={13}/></button></div>
  <p className="info-note">Approving an application sends a single-use invitation to its email address. If delivery is temporarily unavailable, the encrypted outbox retries automatically. Never ask applicants to send you their password.</p>
  {error&&<Notice>{error}</Notice>}{notice&&<Notice tone="ok">{notice}</Notice>}
  {applications.length?<div className="beta-list">{applications.map(entry=>{
   const invitation=invitations[entry.id];
   const delivery=entry.status==='revoked'?'Access revoked':invitation?.activated?'Account activated':invitation?.status==='sent'?'Invitation emailed':invitation?.status==='pending'?'Email queued for retry':null;
   const revoke=()=>{
    if(!window.confirm(`Revoke access for ${entry.displayName} (${entry.email})? They will be signed out everywhere, their launchers will lose entitlement, and they will not be able to sign in again.`))return;
    const answer=window.prompt('Why is this account being revoked? (optional — recorded with the decision)','');
    if(answer===null)return;
    void action(entry.id,`/api/beta/applications/${entry.id}`,{decision:'revoke',...(answer.trim()?{reason:answer.trim()}:{})});
   };
   return <article key={entry.id} className={'beta-row '+entry.status}>
    <div className="beta-who"><b>{entry.displayName}</b><small>{entry.email}{entry.organisation?` · ${entry.organisation}`:''}{entry.country?` · ${entry.country}`:''}</small></div>
    <p className="beta-use">{entry.useCase||'No note supplied.'}{delivery&&<small className="beta-delivery">{delivery}{invitation?.expiresAt&&!invitation.activated?` · expires ${new Date(invitation.expiresAt).toLocaleString()}`:''}</small>}{entry.status==='revoked'&&entry.revokedReason&&<small className="beta-delivery">Reason: {entry.revokedReason}</small>}{invitation?.guidance&&<small className="beta-delivery">{invitation.guidance}</small>}</p>
    <span className={`site-status ${statusTone(entry.status)}`}><span className="status-dot"/>{statusLabel(entry.status)}</span>
    <div className="beta-actions">
     {entry.status==='pending'&&<><button className="button primary" disabled={busy===entry.id} onClick={()=>void action(entry.id,`/api/beta/applications/${entry.id}`,{decision:'approve'})}>{busy===entry.id?<Loader2 className="spin" size={13}/>:<Check size={13}/>}Approve</button><button className="button danger-button" disabled={busy===entry.id} onClick={()=>void action(entry.id,`/api/beta/applications/${entry.id}`,{decision:'reject'})}>Reject</button></>}
     {entry.status==='approved'&&!invitation?.activated&&<button className="button" disabled={busy===entry.id} onClick={()=>void action(entry.id,`/api/beta/applications/${entry.id}/resend-invitation`,{})}>{busy===entry.id?<Loader2 className="spin" size={13}/>:<RefreshCw size={13}/>}Resend invitation</button>}
     {entry.status==='approved'&&<button className="button danger-button" disabled={busy===entry.id} onClick={revoke}>Revoke access</button>}
    </div>
   </article>;
  })}</div>:<p className="beta-empty">No applications yet. They appear here the moment somebody applies at <code>/apply</code>.</p>}
 </section>;
}
// ------------------------------------------------------------------ tournaments
// The whitelisted user's own desk, shown in the app dashboard (/app). The website does not
// render it any more; the panel and the download page are the only other places it is reachable.
export function TournamentsCard(){
 const [list,setList]=useState<any[]>([]);const [limit,setLimit]=useState(3);const [active,setActive]=useState<string|null>(null);const [name,setName]=useState('');const [error,setError]=useState('');const [notice,setNotice]=useState('');const [visible,setVisible]=useState(true);
 const load=useCallback(async()=>{const {res,body}=await api('/api/platform/tournaments');if(!res.ok){setVisible(false);return}setList(body.tournaments||[]);setLimit(body.limit||3);setActive(body.activeTournamentId||null)},[]);
 useEffect(()=>{void load();const t=setInterval(()=>void load(),15000);return()=>clearInterval(t)},[load]);
 async function create(){setError('');const {res,body}=await api('/api/platform/tournaments',{method:'POST',body:JSON.stringify({name:name||'My tournament'})});if(!res.ok){setError(body?.error||'Could not create it.');return}setName('');setNotice('Tournament created — it is yours alone; no other user can see or edit it.');void load()}
 async function act(id:string,action:'activate'|'delete'){setError('');const {res,body}=await api(`/api/platform/tournaments/${id}${action==='activate'?'/activate':''}`,{method:action==='activate'?'POST':'DELETE'});if(!res.ok){setError(body?.error||'That did not work.');return}setNotice(action==='activate'?'Tournament is live: its teams, bracket and scenes now drive your overlay.':'Tournament deleted.');void load()}
 if(!visible) return null;
 return <section className="site-card site-devices"><span className="site-card-icon"><Trophy size={17}/></span>
  <h3>My tournaments <span className="site-count">{list.length}/{limit}</span></h3>
  <p className="site-card-lead">Host your own tournament independently: your teams, bracket, scenes and match stats are separate from every other whitelisted user. Activating one loads it into the live overlay.</p>
  {error&&<p className="unlock-error">{error}</p>}{notice&&<p className="site-fineprint">{notice}</p>}
  {list.length?<ul className="site-device-list">{list.map(t=><li key={t.id}><div><b>{t.name}{active===t.id?' · LIVE':''}</b><small>{t.hasConfig?'configured':'no config yet'} · {t.totals?.kills||0} kills · {t.totals?.headshots||0} HS · {t.totals?.grenades||0} grenades · updated {new Date(t.updatedAt).toLocaleString()}</small></div><span><button className="mini-button" disabled={active===t.id} onClick={()=>void act(t.id,'activate')}>Activate</button>{' '}<button className="mini-button danger" onClick={()=>void act(t.id,'delete')}><Trash2 size={11}/>Delete</button></span></li>)}</ul>:<p className="site-card-lead">None yet — create your first below.</p>}
  <label className="field"><span>NEW TOURNAMENT NAME</span><input value={name} onChange={e=>setName(e.target.value)} placeholder="Spring Cup"/></label>
  <button className="button primary" disabled={list.length>=limit} onClick={()=>void create()}><Plus size={13}/>Create tournament{list.length>=limit?` (limit ${limit} reached)`:''}</button>
 </section>;
}
