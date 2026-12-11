import React,{useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {Activity,ArrowUpRight,Check,ChevronRight,Copy,Layers,Maximize2,Menu,Move,Radio,Save,Settings2,Shield,SlidersHorizontal,Swords,Users} from 'lucide-react';
import {motion} from 'framer-motion';
import {feedNextAction,type GsiDiagnostics} from '../server/state';
import {configSides,type ResolvedSides,type ResolvedSide} from '../server/sides';
import {seriesState,type SeriesState} from '../server/series';
import type {ScoutConfig} from '../server/config';
import {TeamEditor,MatchEditor,BracketEditor,BreakEditor,RadarsEditor,SponsorEditor,StartggImport} from './admin';
import {ObsPanel} from './obs-panel';
import {VmixPanel} from './vmix-panel';
import type {ObsConfig,ObsStatus} from '../server/obs-config';
import type {LayoutConfig,LayoutElement,LayoutKey} from '../server/layout';
import {defaultOverlay,type OverlayConfig} from '../server/overlay';
import {OverlayStudio} from './overlay-studio';
import {EventPackPanel,MatchArchivePanel,OperatorConsole,PreflightPanel,ReplayStudio,TouchRemote,type ReplayFrame} from './operator-tools';
import type {RadarsConfig} from '../server/radars';
import {calibrationFor} from './radar';
import {defaultControls,type Controls} from '../server/controls';
import {PANEL_SECTIONS,SCENE_LIST} from './panel-catalog';
import {demo,demoEvents} from './demo';
import {UnlockScreen,SessionPill,apiFetch,setDeniedHandler,forgetToken} from './session';
import {Hud,Mark} from './hud';
import {SiteRouter,LauncherLinkCard,BetaApplicationsPanel,LoginPage,MovedDashboardPage,isSiteRoute,type SiteRoute} from './site';
import {ReleasesRouter,releaseRouteFor} from './releases-page';
import {ScoutMark} from './logo';
import {OperationsPanel} from './ops-panel';
import {PlatformAdminPage} from './platform-admin';
import { AppHome } from './launcher-gui';
import {RadarPanel,ObserverCall} from './radar-view';
import {GoLiveChecklist} from './checklist';
import {DesktopPanel,DesktopOverlaySwitch} from './desktop-panel';
// The dashboard is a section of the panel now (one window), and it polls on its own: memoized so the
// panel's 10 Hz clock does not re-render it.
const DashboardHome=React.memo(AppHome);
import type {PanelSessionView} from '../server/auth';
import './style.css';
import {Cs2Connect} from './cs2-connect';
import {HostLog} from './host-log';
import './landing.css';
import './platform-admin.css';
// /radar is the observer radar on its own (src/radar-view.tsx): a browser source, a second screen, or
// the desktop app's radar window. Public like the other outputs.
const OUTPUT_ROUTES=['/obs','/game','/radar'];
// Trailing slashes are tolerated; Vite/express serve the same SPA document for either form.
const isOutputRoute=OUTPUT_ROUTES.includes(location.pathname.replace(/\/+$/,'')||'/');
// Three surfaces, deliberately separated:
//   * the website (src/site.tsx): landing, application, sign-in and the installer download, plus the
//     owner's admin desk at /admin — public pages, no broadcast controls;
//   * the app (src/launcher-gui.tsx and the panel below): /app is its dashboard, / and /panel are the
//     operator's overlay settings. The Tauri shell opens exactly these on the local host;
//   * the outputs: /obs and /game, public so an OBS browser source never needs a token.
const trimmedPath=location.pathname.replace(/\/+$/,'')||'/';
const siteRoute:SiteRoute|null=isSiteRoute(trimmedPath)?trimmedPath:null;
// Release notes (src/releases-page.tsx): /releases, /releases/<version>, /changelogs, and the update
// channel's own address when a browser opens it.
const releaseRoute=releaseRouteFor(location.pathname);
const isPlatformAdminRoute=trimmedPath==='/admin';
const isAppHomeRoute=trimmedPath==='/app';
// /app opens the same panel on its Dashboard section: the desktop app shows exactly one window.
const isPanelRoute=trimmedPath==='/'||trimmedPath==='/panel'||isAppHomeRoute;
// The open section lives in the address (#match-setup), so a reload or a bookmark comes back to it.
const tabSlug=(name:string)=>name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
function initialTab(){
 const wanted=decodeURIComponent(location.hash.replace(/^#/,''));
 const match=[...PANEL_SECTIONS.map(section=>section.name),'Setup guide'].find(name=>tabSlug(name)===wanted);
 return match||(isAppHomeRoute?'Dashboard':'Overview');
}
// Opt-in browser-only aid: /obs?checker=1 draws a checkerboard behind the canvas so an operator can
// prove the page is transparent in a normal browser. Never add it to the OBS source URL.
const showChecker=isOutputRoute&&new URLSearchParams(location.search).get('checker')==='1';
// Tag the document transparent *before* the first paint. OBS composites the browser source over the
// game capture, so any html/body background (or one applied only after mount) shows up as black bars
// covering the whole frame. Doing this at module scope guarantees frame one is already transparent.
if(isOutputRoute){document.documentElement.classList.add('output-root');document.body?.classList.add('output-body')}
const operatorInitials=(name?:string|null)=>(name||'Local operator').split(/\s+/).filter(Boolean).slice(0,2).map(word=>word.charAt(0).toUpperCase()).join('')||'OP';
// Script errors on this host's own pages go to the host, which forwards them only when the owner has
// switched error reports on (server/reports.ts). Website pages never report. At most ten per page load.
if(!siteRoute&&!isPlatformAdminRoute&&typeof window!=='undefined'){
 let sent=0;
 const report=(message:string,stack:string)=>{if(!message||sent++>=10) return;fetch('/api/errors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:isOutputRoute||trimmedPath==='/radar'?'output':'panel',message:message.slice(0,500),stack:stack.slice(0,4000)})}).catch(()=>{})};
 addEventListener('error',event=>report(String(event.message||'Script error'),String((event as ErrorEvent).error?.stack||'')));
 addEventListener('unhandledrejection',event=>{const reason:any=event.reason;report(String(reason?.message||reason||'Unhandled rejection'),String(reason?.stack||''))});
}
const initial:Controls=defaultControls;
function useFeed(){const [data,setData]=useState<any>(null),[connected,setConnected]=useState(false);useEffect(()=>{let ws:WebSocket;let retry:ReturnType<typeof setTimeout>;let stopped=false;function connect(){ws=new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws`);ws.onopen=()=>setConnected(true);ws.onmessage=e=>{try{const message=JSON.parse(e.data);
 // Host time minus this browser's time when the snapshot arrived. Scenes that count toward a host-clock
 // instant (the break timer) apply it, so a browser whose clock is off still agrees with the operator.
 if(message&&typeof message.serverTime==='number') message.clockSkew=message.serverTime-Date.now();setData(message)}catch{}};ws.onclose=()=>{setConnected(false);if(!stopped)retry=setTimeout(connect,1500)}}connect();return()=>{stopped=true;clearTimeout(retry);ws?.close()}},[]);return {data,connected}}
// The single panel that answers "why is nothing showing?": CS2 never sent, every packet 401'd,
// packets rejected on shape, or CS2 playing instead of spectating. Diagnostics never carry the token.
function FeedPanel({gsi,now,connected,canConnect=false}:{gsi?:GsiDiagnostics;now:number;connected:boolean;canConnect?:boolean}){
 const age=gsi?.lastPacketAt?now-gsi.lastPacketAt:null;
 const ageLabel=!gsi?.lastPacketAt?'never':age!<1500?'just now':age!<60000?`${Math.round(age!/1000)}s ago`:`${Math.round(age!/60000)}m ago`;
 const state_=!connected?'offline':gsi?.accepted&&age!==null&&age<5000?'receiving':gsi?.accepted?'stale':'waiting';
 return <section className="panel feed-panel">
  <div className="panel-heading"><h2>CS2 feed <span className={'feed-state '+state_}>{connected?state_.toUpperCase():'HOST OFFLINE'}</span></h2><span className="feed-uri">{gsi?.uri||'http://127.0.0.1:8080/gsi'}</span></div>
  <div className="feed-body">
   <div className="feed-counters">{[{v:gsi?.accepted??0,l:'ACCEPTED',cls:'ok'},{v:gsi?.rejectedAuth??0,l:'TOKEN-REJECTED',cls:(gsi?.rejectedAuth?'bad':'')},{v:gsi?.rejectedShape??0,l:'SHAPE-REJECTED',cls:(gsi?.rejectedShape?'warn':'')},{v:gsi?.rejectedLate??0,l:'STALE-IGNORED',cls:(gsi?.rejectedLate?'warn':'')},{v:ageLabel,l:'LAST PACKET',cls:''}].map(({v,l,cls})=><div className={'feed-counter '+cls} key={l}><b>{v}</b><small>{l}</small></div>)}</div>
   <div className="feed-blocks">{gsi&&Object.keys(gsi.blocks).length?Object.entries(gsi.blocks).map(([name,size])=><span className={'block-chip '+(name==='allplayers'?'hot':'')} key={name}>{name} ×{size}</span>):<span className="block-chip empty">no blocks yet</span>}</div>
   <div className="feed-meta"><span>PROVIDER <b>{gsi?.provider||'—'}</b></span><span>PORT <b>{gsi?.port??'—'}</b></span><span>TOKEN SOURCE <b>{gsi?.tokenSource??'—'}</b></span><span>SUBTREE ISSUES <b>{gsi?.subtreeIssues??0}</b></span></div>
   <p className={'feed-hint '+(state_==='receiving'?'good':'')}>{feedNextAction(gsi)}</p>
   {connected&&<Cs2Connect receiving={state_==='receiving'} canConnect={canConnect}/>}
  </div></section>;
}
const radarDesc=(calibration:any,map?:string)=>calibration?`Live positions · ${map?.replace('de_','').toUpperCase()}`:`No calibration for ${map||'the current map'}`;
const seriesFormat=(series?:SeriesState,config?:any)=>(series?.format||seriesState({},config).format).toUpperCase();
// A bracket slot shows its bound team's name, else the seed label the admin typed (e.g. "Winner SF1").
const demoKills=(now:number)=>({kills:demoEvents.kills.map((kill,index)=>({...kill,at:now-index*2400})),rounds:demoEvents.rounds});
// Overlay a draft team's name/colour/logo onto server-resolved sides, so the preview shows panel
// edits instantly without losing the GSI-derived CT/T binding.
const restyleSides=(sides:ResolvedSides|undefined,config?:any):ResolvedSides|undefined=>{
 if(!sides||!config?.teams) return sides;
 const restyle=(side:ResolvedSide):ResolvedSide=>{const team=(config.teams||[]).find((candidate:any)=>candidate.id===side.id);return team?{...side,name:team.name,tag:team.tag,color:team.color||side.color,logo:team.logo||undefined}:side};
 return {...sides,CT:restyle(sides.CT),T:restyle(sides.T)};
};
// The preview renders the real 1920×1080 HUD inside a card whose width changes with the window, the
// sidebar and the "expand" toggle, so the scale must follow the measured stage width. A hard-coded
// scale left the HUD as a small corner thumbnail whenever the stage was wider than one preset size.
const PreviewScale=React.createContext(0.353);
function PreviewStage({children}:{children:React.ReactNode}){
 const ref=React.useRef<HTMLDivElement>(null);
 const [scale,setScale]=useState(0.353);
 React.useLayoutEffect(()=>{
  const node=ref.current;if(!node) return;
  const measure=()=>{const width=node.clientWidth;if(width>0) setScale(width/1920)};
  measure();
  if(typeof ResizeObserver==='undefined'){addEventListener('resize',measure);return()=>removeEventListener('resize',measure)}
  const observer=new ResizeObserver(measure);observer.observe(node);
  return()=>observer.disconnect();
 },[]);
 return <PreviewScale.Provider value={scale}><div className="preview-stage" ref={ref}>{children}</div></PreviewScale.Provider>;
}
function PreviewHud({children}:{children:React.ReactNode}){
 const scale=React.useContext(PreviewScale);
 return <div className="preview-hud" style={{['--preview-scale' as any]:scale}}>{children}</div>;
}
function PermissionNotice({title,description}:{title:string;description:string}){return <section className="panel permission-notice"><Shield size={19}/><div><b>{title}</b><p>{description}</p></div></section>}
function App(){const {data,connected}=useFeed();const [tab,setTab]=useState(initialTab);const [demoMode,setDemoMode]=useState(true);const [controls,setControls]=useState<Controls>(initial);const [notice,setNotice]=useState('');const [now,setNow]=useState(Date.now());const [expanded,setExpanded]=useState(false);const [draft,setDraft]=useState<ScoutConfig|null>(null);const [arranging,setArranging]=useState(false);const [layoutDraft,setLayoutDraft]=useState<LayoutConfig|null>(null);const [overlayDraft,setOverlayDraft]=useState<OverlayConfig|null>(null);const [overlayBusy,setOverlayBusy]=useState(false);const [replayFrame,setReplayFrame]=useState<ReplayFrame|null>(null);const [radarsDraft,setRadarsDraft]=useState<RadarsConfig|null>(null);const [obsDraft,setObsDraft]=useState<ObsConfig|null>(null);const [obsBusy,setObsBusy]=useState(false);const [navOpen,setNavOpen]=useState(false);
// The host answers every WebSocket connection with the session that connection has, so the panel knows
// whether it is local, remote or locked without asking. A denial from any mutation refreshes it: the
// session may have expired or the token may have changed under this browser.
const [session,setSession]=useState<PanelSessionView|null>(null);const [denied,setDenied]=useState('');
useEffect(()=>{if(data?.session)setSession(data.session)},[data?.session]);
async function refreshSession(){try{const res=await apiFetch('/api/session');if(res.ok)setSession(await res.json())}catch{}}
useEffect(()=>{setDeniedHandler((message)=>{setDenied(message);setSession(current=>current&&{...current,authenticated:false,via:null});void refreshSession()});return()=>setDeniedHandler(null)},[]);
useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),100);return()=>clearInterval(id)},[]);useEffect(()=>{if(data?.controls)setControls(data.controls)},[data?.controls]);
// lastSeen, kill times and lastPacketAt are the host's clock. This browser may run on another machine
// (the OBS PC) whose clock is off by seconds, so every age is measured against the host's time:
// comparing with the local clock showed SIGNAL LOST for good on a machine running 5 s ahead.
const hostNow=now+(data?.clockSkew||0);const signal=connected&&!!data?.lastSeen&&(hostNow-data.lastSeen<5000);
// The panel edits a draft copy of config/teams.json; saving PUTs it to the host, which normalizes,
// persists and broadcasts it to every output view.
const config:any=draft||data?.config;
const dirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(data?.config??null);
// Arrange mode edits a local draft of config/layout.json; the outputs only move when the operator
// saves, so nothing jumps on air mid-tweak. Custom radars work the same way, except uploads are
// already on disk — the draft calibrations preview live and reach the outputs on save.
const layout:LayoutConfig=layoutDraft||data?.layout||{elements:{}};
const layoutDirty=JSON.stringify(layout)!==JSON.stringify(data?.layout||{elements:{}});
const overlay:OverlayConfig=overlayDraft||data?.overlay||defaultOverlay();
const overlayDirty=!!overlayDraft&&JSON.stringify(overlayDraft)!==JSON.stringify(data?.overlay??null);
const radars:RadarsConfig=radarsDraft||data?.radars||{maps:{}};
const radarsDirty=!!radarsDraft&&JSON.stringify(radarsDraft)!==JSON.stringify(data?.radars??null);
const canControl=session?.capabilities?.includes('control')||false;
const canEditMatch=session?.capabilities?.includes('match-edit')||false;
const canDesign=session?.capabilities?.includes('design')||false;
const isOwner=session?.role==='owner';
const [platformStatus,setPlatformStatus]=useState<any>(null);
useEffect(()=>{let stop=false;const load=()=>fetch('/api/platform/status').then(r=>r.ok?r.json():null).then(v=>{if(!stop&&v)setPlatformStatus(v)}).catch(()=>{});load();const t=setInterval(load,15000);return()=>{stop=true;clearInterval(t)}},[]);
// Owner-only panel tabs belong to the SCOUT platform owner (SCOUT_OWNER_EMAIL). Before that is
// configured they keep the legacy local-owner behaviour so an existing install is not locked out.
const showOwnerTabs=platformStatus?(platformStatus.ownerConfigured?Boolean(platformStatus.isOwner):isOwner):isOwner;
 // The section is kept in the address; an owner-only section opened from a link by someone else falls back.
 useEffect(()=>{
  if(!isPanelRoute) return;
  const section=PANEL_SECTIONS.find(item=>item.name===tab);
  if(section?.ownerOnly&&platformStatus&&!showOwnerTabs){setTab('Overview');return}
  const hash='#'+tabSlug(tab);
  if(location.hash!==hash) history.replaceState(history.state,'',location.pathname+location.search+hash);
  document.querySelector('main')?.scrollTo?.({top:0});window.scrollTo?.({top:0});
 },[tab,showOwnerTabs,platformStatus]);
 // A section link (#overlay-studio) or the browser's back/forward switches section without a reload.
 useEffect(()=>{const follow=()=>setTab(initialTab());addEventListener('hashchange',follow);return()=>removeEventListener('hashchange',follow)},[]);
 // The host's own version for the sidebar card (it used to say v0.1.0 whatever was running).
 const [hostVersion,setHostVersion]=useState('…');
 useEffect(()=>{fetch('/healthz',{cache:'no-store'}).then(r=>r.ok?r.json():null).then(v=>{if(v?.version)setHostVersion(String(v.version))}).catch(()=>{})},[connected]);

const currentLease=data?.lease?{...data.lease,mine:data.lease.principalId===session?.principalId}:null;
const canDrive=canControl&&(!currentLease?.holder||currentLease.mine);
const setPreviewReplay=React.useCallback((frame:ReplayFrame|null)=>{setReplayFrame(frame);if(frame)setDemoMode(false)},[]);
// One timer for the toast: each message gets its full 3.5 s, instead of an earlier message's timer
// clearing a newer one moments after it appeared.
const noticeTimer=React.useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
function flash(message:string){setNotice(message);clearTimeout(noticeTimer.current);noticeTimer.current=setTimeout(()=>setNotice(''),3500)}
// The optional OBS bridge. The host owns the connection; the panel edits a draft of the settings and asks for actions.
const obsSaved:ObsConfig|undefined=data?.obs?.config, obsStatus:ObsStatus|undefined=data?.obs?.status;
const obsView=obsDraft||obsSaved;
const obsDirty=!!obsDraft&&JSON.stringify(obsDraft)!==JSON.stringify(obsSaved??null);
 // Leaving the page (reload, closing the window, the website link) with unsaved edits asks first.
 const anyUnsaved=dirty||overlayDirty||(!!layoutDraft&&layoutDirty)||radarsDirty||obsDirty;
 useEffect(()=>{
  if(!anyUnsaved) return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''};
  addEventListener('beforeunload',warn);
  return ()=>removeEventListener('beforeunload',warn);
 },[anyUnsaved]);

async function obsCall(path:string,init:RequestInit,done:string){
 setObsBusy(true);
 try{const res=await apiFetch(path,init);const body=await res.json().catch(()=>({}));if(!res.ok) throw Error(body.error||'The OBS request failed');flash(done);return body}
 catch(reason:any){flash(reason.message||'The OBS request failed');return undefined}
 finally{setObsBusy(false)}
}
const jsonInit=(method:string,body?:unknown):RequestInit=>({method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
async function saveObs(){if(!obsDraft) return;if(await obsCall('/api/obs',jsonInit('PUT',obsDraft),'OBS settings saved')) setObsDraft(null)}
async function saveConfig(){
 try{
  const res=await apiFetch('/api/config',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(config)});
  const body=await res.json().catch(()=>({}));
  if(!res.ok) throw Error(body.error||'Save failed');
  setDraft(null);flash('Configuration saved to all outputs');
 }catch(reason:any){flash(reason.message||'Unable to save. Check the host connection.')}
}
async function logout(){try{await apiFetch('/api/session',{method:'DELETE'})}catch{}forgetToken();setDenied('');setSession(current=>current&&{...current,authenticated:false,via:null,local:false});flash('Signed out of the panel')}
function reposition(key:LayoutKey,pos:LayoutElement){setLayoutDraft(prev=>{const base=prev||data?.layout||{elements:{}};return {...base,elements:{...base.elements,[key]:pos}}})}
async function saveLayout(){
 if(!layoutDraft) return;
 try{
  const res=await apiFetch('/api/layout',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(layoutDraft)});
  const body=await res.json().catch(()=>({}));
  if(!res.ok) throw Error(body.error||'Save failed');
  setLayoutDraft(null);flash('Legacy position layout saved to all outputs');
 }catch(reason:any){flash(reason.message||'Unable to save the layout. Check the host connection.')}
}
function repositionLayer(id:string,x:number,y:number){setOverlayDraft(previous=>{const base:OverlayConfig=previous||data?.overlay||defaultOverlay();return {...base,widgets:base.widgets.map(widget=>widget.id===id?{...widget,x,y}:widget)}})}
async function saveOverlay(){if(!overlayDraft)return;setOverlayBusy(true);try{const res=await apiFetch('/api/overlay',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(overlayDraft)});const body=await res.json().catch(()=>({}));if(!res.ok)throw Error(body.error||'Overlay publish failed');setOverlayDraft(null);flash('Overlay design published to /obs and every connected output')}catch(reason:any){flash(reason.message||'Unable to publish overlay design. Check permissions and host connection.')}finally{setOverlayBusy(false)}}
async function saveRadars(){

 try{
  const res=await apiFetch('/api/radars',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(radars)});
  const body=await res.json().catch(()=>({}));
  if(!res.ok) throw Error(body.error||'Save failed');
  setRadarsDraft(null);flash('Radar configuration saved to all outputs');
 }catch(reason:any){flash(reason.message||'Unable to save the radar configuration. Check the host connection.')}
}
async function update(patch:Partial<Controls>){try{const res=await apiFetch('/api/controls',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...controls,...patch})});const body=await res.json().catch(()=>({}) as any);if(!res.ok)throw Error(body.error||'Unable to save. Check the host connection.');setControls(body);flash('Broadcast settings saved')}catch(reason:any){flash(reason.message||'Unable to save. Check the host connection.')}}
async function claimControl(force=false){try{const res=await apiFetch('/api/lease',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({force})});const body=await res.json().catch(()=>({}) as any);if(!res.ok){flash(body.error||'Could not claim broadcast control');return}flash(force?'Control handed over to you':'Broadcast control lease acquired')}catch(reason:any){flash(reason.message||'Could not reach the host to claim broadcast control')}}
async function releaseControl(){try{const res=await apiFetch('/api/lease',{method:'DELETE'});const body=await res.json().catch(()=>({}) as any);if(!res.ok){flash(body.error||'Could not release broadcast control');return}flash('Broadcast control released')}catch(reason:any){flash(reason.message||'Could not reach the host to release broadcast control')}}
async function setRecording(enabled:boolean){const res=await apiFetch('/api/recordings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})});const body=await res.json().catch(()=>({}) as any);if(!res.ok)throw Error(body.error||'Could not change recording state');flash(enabled?'GSI recording started':'GSI recording stopped')}
function packImported(){setDraft(null);setLayoutDraft(null);setOverlayDraft(null);setRadarsDraft(null);setObsDraft(null);setDemoMode(false);setReplayFrame(null);flash('Event package applied; live preview is using the imported event data')}
const previewReplay=!demoMode&&!!replayFrame;
const state=demoMode?demo:previewReplay?replayFrame!.state:(signal?data?.state||{}:{});
const events=demoMode?demoKills(now):previewReplay?replayFrame!.events:data?.events;const sides=configSides(config);
// The panel itself is behind the host's session. The output routes above are not: an OBS browser source
// on another machine has no token and must keep loading /obs and its feed.
if(siteRoute)return <SiteRouter route={siteRoute}/>;
if(releaseRoute)return <ReleasesRouter route={releaseRoute}/>;
if(isPlatformAdminRoute)return <PlatformAdminPage/>;
// /dashboard was the website's account desk. It is the app's now; old bookmarks (and any launcher
// that still prints the old verification link) get an explanation, or the code form they came for.
if(trimmedPath==='/dashboard'){
 const params=new URLSearchParams(location.search);
 const legacyCode=params.get('link')||params.get('device')||undefined;
 return legacyCode?<LoginPage linkCode={legacyCode} next="/download"/>:<MovedDashboardPage/>;
}
// The app's dashboard: account, tournaments, launcher link and the door to the panel. It is not a
// website page and is never linked from the site navigation.

if(trimmedPath==='/radar')return <RadarOutput state={signal?data?.state||{}:{}} radars={data?.radars} sides={data?.sides} config={data?.config} now={now} connected={connected} signal={signal}/>;
 if(isOutputRoute)return <Output state={data?.state||{}} controls={data?.controls||initial} config={data?.config} sides={data?.sides} resolvedSeries={data?.series} radars={data?.radars} layout={data?.layout} overlay={data?.overlay} lastSeen={data?.lastSeen} now={now} clockSkew={data?.clockSkew||0} signal={signal} events={{kills:data?.events?.kills||[],rounds:data?.events?.rounds||[]}} highlights={data?.highlights} skins={data?.skins}/>;
if(!isPanelRoute) return <MovedDashboardPage/>;
if(session&&!session.authenticated&&!session.local) return <UnlockScreen session={session} message={denied} onUnlocked={()=>{setDenied('');void refreshSession()}}/>;
if(new URLSearchParams(location.search).get('remote')==='1')return <TouchRemote controls={controls} hostConnected={connected} lease={currentLease} canControl={canControl} canTakeover={isOwner} onAction={patch=>void update(patch)} onClaim={claimControl} onRelease={releaseControl} onNotice={flash}/>;
return <div className="app"><div className="mobile-bar"><button className="mobile-bar-button" aria-label="Open the panel navigation" aria-expanded={navOpen} onClick={()=>setNavOpen(!navOpen)}><Menu size={20}/></button><a className="brand" href="/app"><ScoutMark className="brand-symbol" size={26}/> scout<span className="brand-dot">™</span></a><span className="mobile-bar-spacer"/></div><button className={"nav-backdrop"+(navOpen?" open":"")} aria-label="Close the panel navigation" onClick={()=>setNavOpen(false)}/><aside className={"sidebar"+(navOpen?" open":"")}><a className="brand" href="/app"><ScoutMark className="brand-symbol" size={40}/> scout<span className="brand-dot">™</span></a><button type="button" className="workspace" title="Event name, stage, format and maps" onClick={()=>{setTab('Match setup');setNavOpen(false)}}><span className="workspace-icon">{(config?.event?.name||'S').charAt(0).toUpperCase()}</span><div>{config?.event?.name||'Tournament workspace'}<small>Tournament workspace</small></div><ChevronRight size={15}/></button><div className="nav-label">WORKSPACE</div><nav>{PANEL_SECTIONS.filter(item=>!item.ownerOnly||showOwnerTabs).map(({name,icon:Icon})=><button key={name} className={tab===name?'active':''} onClick={()=>{setTab(name);setNavOpen(false)}}><Icon size={18}/>{name}{name==='Overview'&&<span className="nav-active-dot"/>}</button>)}</nav><div className="sidebar-bottom"><LauncherLinkCard/><div className="host-card"><span className={'status-dot '+(connected?'':'off')}/><b>{connected?'Overlay host online':'Host reconnecting'}</b><small>PORT {location.port||(location.protocol==='https:'?'443':'80')} <span>v{hostVersion}</span></small></div><button className="settings-link" onClick={()=>setTab('Setup guide')}><Settings2 size={18}/>Setup guide<ArrowUpRight size={15}/></button><div className="operator"><span>{operatorInitials(session?.operator)}</span><div>{session?.operator||'Local operator'}<small>{session?(session.role?session.role.charAt(0).toUpperCase()+session.role.slice(1):'Signed out')+(session.local?' · this PC':' · remote'):'Connecting…'}</small></div></div></div></aside>
 <main><header><div className="breadcrumb">Workspace <ChevronRight size={13}/> <span>{tab}</span></div><div className="header-right"><DesktopOverlaySwitch shell={data?.shell} canControl={canControl} onNotice={flash}/><span className="header-separator"/><SessionPill session={session} onLogout={logout}/><span className="header-separator"/><button type="button" className="help" aria-label="Setup guide" title="Setup guide" onClick={()=>setTab('Setup guide')}>?</button></div></header><div className="content"><div className="page-title"><div><div className="eyebrow">YOUR BROADCAST, UNDER CONTROL</div><h1>{tab==='Overview'?'Broadcast overview':tab}</h1><p>Every round. Every detail. Ready for the big stage.</p></div><div className="title-actions">{(dirty||overlayDirty)&&<span className="unsaved-pill">UNSAVED CHANGES</span>}<button className="button save-button" disabled={!dirty||!canEditMatch} onClick={saveConfig}><Save size={15}/>Save configuration</button><a className="button primary" href="/obs" target="_blank" rel="noreferrer">Open broadcast <ArrowUpRight size={16}/></a></div></div>
 <div className="status-cards"><div className="metric"><span className="metric-icon green"><Radio size={20}/></span><div><small>GSI CONNECTION</small><b>{signal?'Receiving live data':'Waiting for CS2'}<span className={'status-dot '+(signal?'':'amber')}/></b><p>{signal?'Observer feed connected':'Demo available in preview'}</p></div><Activity className="metric-end" size={23}/></div><div className="metric"><span className="metric-icon purple-bg"><Swords size={20}/></span><div><small>CURRENT MATCH</small><b>{sides.CT.name} <span className="muted">vs</span> {sides.T.name}</b><p>{config?.event?.stage||'Exhibition'} <span>·</span> {(config?.format||'bo3').toUpperCase().replace('BO','Best of ')}</p></div></div><div className="metric"><span className="metric-icon gold"><Layers size={20}/></span><div><small>ACTIVE SCENE</small><b>{SCENE_LIST.find(s=>s.id===controls.scene)?.title}</b><p>{controls.scene==='live'?'In-game spectator HUD':'Full-screen broadcast graphic'}</p></div><span className="on-air">OUTPUT</span></div></div>
 {tab==='Dashboard'&&<DashboardHome embedded onOpenTab={setTab}/>}
 {tab==='Go-live checklist'&&<GoLiveChecklist input={{hostConnected:connected,lastSeen:data?.lastSeen||0,now:hostNow,gsi:data?.gsi,state:data?.state,sides:data?.sides,radars,obs:obsStatus,vmixConnected:data?.vmix?.status?.state==='connected',config:data?.config,overlay,desktopConnected:!!data?.shell?.connected,scene:controls.scene,leaseMine:!!currentLease?.mine,canControl}} onOpen={setTab} onGoLive={()=>void update({scene:'live'})} canGoLive={canDrive}/>}
 {tab==='Overview'&&canControl&&<section className={'control-lease-card'+(currentLease?.mine?' mine':'')}><div className="lease-mark"><Shield size={16}/></div><div><small>LIVE CONTROL LEASE</small><b>{currentLease?.holder?currentLease.mine?`You are in control · ${session?.operator||'operator'}`:`${currentLease.holder} is in control`:'Available · no producer owns the lease'}</b><span>{currentLease?.expiresAt?`Automatic release at ${new Date(currentLease.expiresAt).toLocaleTimeString()} unless renewed by an action.`:'A renewable 45-second lease prevents conflicting scene changes.'}</span></div>{currentLease?.mine?<button className="button" onClick={()=>void releaseControl()}>Release control</button>:currentLease?.holder&&isOwner?<button className="button danger-button" onClick={()=>void claimControl(true)}>Owner takeover</button>:!currentLease?.holder?<button className="button primary" onClick={()=>void claimControl(false)}>Take control</button>:<span className="lease-held">CONTROL IN USE</span>}</section>}
 {(tab==='Overview'||tab==='Setup guide')&&<FeedPanel gsi={data?.gsi} now={hostNow} connected={connected} canConnect={isOwner}/>}
 {(tab==='Overview'||tab==='Setup guide'||tab==='Operations')&&connected&&<HostLog/>}
 {tab==='Overview'&&<PreflightPanel hostConnected={connected} lastSeen={data?.lastSeen||0} now={hostNow} gsi={data?.gsi} state={data?.state} sides={data?.sides} radars={radars} obs={obsStatus} config={data?.config} overlay={overlay}/>}
 {(tab==='Overview'||tab==='Map radars'||tab==='Overlay Studio'||tab==='Replay Studio')&&<div className={'middle-grid '+(expanded?'expanded':'')}><section className="panel preview-panel"><div className="panel-heading"><h2>Overlay preview <span className="preview-pill">{demoMode?'DEMO':previewReplay?'REPLAY':'LIVE'}</span></h2><div><button title="Switch preview source" className="text-button" onClick={()=>{if(demoMode){setDemoMode(false);setReplayFrame(null)}else if(previewReplay)setReplayFrame(null);else setDemoMode(true)}}><span className={'status-dot '+(demoMode?'amber':previewReplay?'':'')}/>{demoMode?'Demo feed':previewReplay?'Replay preview':'GSI feed'}</button><button className={'icon-button'+(arranging?' active':'')} title="Arrange overlay elements" aria-pressed={arranging} onClick={()=>canDesign&&setArranging(!arranging)} disabled={!canDesign} aria-label="Arrange all overlay layers"><Move size={15}/></button><button className="icon-button" title="Expand preview" onClick={()=>setExpanded(!expanded)}><Maximize2 size={15}/></button></div></div><div className="preview-wrap"><PreviewStage><div className="map-backdrop"><div className="building one"/><div className="building two"/><div className="archway"/><div className="pavement"/></div><PreviewHud><Hud state={state} controls={controls} config={config} sides={demoMode||previewReplay?configSides(config):restyleSides(data?.sides,config)} resolvedSeries={demoMode?undefined:seriesState(state,config||{})} radars={radars} lastSeen={previewReplay?replayFrame?.at:data?.lastSeen} now={previewReplay&&replayFrame?replayFrame.at:now} clockSkew={previewReplay?0:data?.clockSkew||0} signal={previewReplay?true:signal} events={events} highlights={demoMode||previewReplay?undefined:data?.highlights} skins={demoMode||previewReplay?undefined:data?.skins} demoMode={demoMode} layout={layout} overlay={overlay} arranging={arranging} onReposition={arranging?reposition:undefined} onLayerReposition={arranging?repositionLayer:undefined}/></PreviewHud><span className="preview-watermark">LAYOUT PREVIEW</span></PreviewStage></div>{(arranging||layoutDirty)&&<div className="arrange-bar"><span><b>{arranging?'ARRANGE MODE':'UNSAVED LAYOUT'}</b>{arranging?' Drag the outlined panels on the preview — positions live on the 1920 × 1080 canvas and reach every output on save.':' Layout changes have not been pushed to the outputs yet.'}</span><button className="mini-button" disabled={!canDesign} onClick={()=>setLayoutDraft({elements:{}})}>Reset positions</button><button className="mini-button" disabled={!layoutDirty||!canDesign} onClick={()=>setLayoutDraft(null)}>Discard</button><button className="button primary" disabled={!layoutDirty||!canDesign} onClick={saveLayout}><Save size={13}/>Save layout</button></div>}<div className="preview-bottom"><span><span className="status-dot"/> Shared overlay renderer</span><span>1920 × 1080 <i/> 16:9 <i/> Transparent output</span></div></section><section className="panel quick-controls"><div className="panel-heading"><h2>Quick controls</h2><SlidersHorizontal size={16}/></div><div className="controls-body"><div className="section-label">HUD ELEMENTS</div>{[{key:'radar',label:'Radar',desc:radarDesc(calibrationFor(radars,state.map?.name),state.map?.name),disabled:!calibrationFor(radars,state.map?.name)},{key:'killfeed',label:'Killfeed',desc:'Derived kills & round results'},{key:'lowerThird',label:'Player lower-third',desc:'Observed player details'},{key:'economy',label:'Economy panel',desc:'Money, buy type and next-round forecast'},{key:'winProbability',label:'Win probability',desc:'Live estimate from players, health, gear and the bomb'},{key:'roundHistory',label:'Round history',desc:'Every round of the map and how it was won'},{key:'callouts',label:'Highlight callouts',desc:'Triple kills, aces and clutches'}].map(item=><div className={'toggle-row '+(item.disabled?'disabled':'')} key={item.key}><div><b>{item.label}</b><small>{item.desc}</small></div><button disabled={item.disabled||!canDrive} aria-label={'Toggle '+item.label} aria-pressed={controls[item.key as keyof Controls] as boolean} className={'toggle '+(controls[item.key as keyof Controls]?'enabled':'')} onClick={()=>update({[item.key]:!controls[item.key as keyof Controls]})}><i/></button></div>)}<div className="control-divider"/><div className="section-label">OBSERVER CALL</div><ObserverCall state={state}/><div className="control-divider"/><div className="section-label">DESKTOP APP</div><DesktopOverlaySwitch variant="row" shell={data?.shell} canControl={canControl} onNotice={flash}/><div className="control-divider"/><div className="section-label">MATCH CONTROLS</div><button disabled={!canDrive} className={'control-button '+(controls.techPause?'selected':'')} onClick={()=>update({techPause:!controls.techPause})}><span><span className="pause-icon">Ⅱ</span>Technical pause</span><span>{controls.techPause?'ON':'OFF'}</span></button><button disabled={!canDrive} className="control-button" onClick={()=>update({swapped:!controls.swapped})}><span><span className="swap-icon">⇄</span>Swap team sides</span><ChevronRight size={14}/></button><div className="controls-note"><Shield size={13}/>{canDrive?'Changes sync to all output views':currentLease?.holder?'Another operator holds the control lease':'Claim the control lease to make on-air changes'}</div></div></section></div>}
 {(tab==='Overview'||tab==='Broadcast scenes')&&<section className="scene-section"><div className="section-heading"><h2>Broadcast scenes <span>One click. On air.</span></h2><button className="text-button" onClick={()=>setTab(tab==='Overview'?'Broadcast scenes':'Overview')}>{tab==='Overview'?'View all scenes':'Back to overview'}<ArrowUpRight size={14}/></button></div><div className="scene-grid">{SCENE_LIST.map(({id,title,desc,icon:Icon},i)=><button disabled={!canDrive} className={'scene-card '+(controls.scene===id?'chosen':'')} key={id} onClick={()=>update({scene:id})}><div className={'scene-art art-'+id}><span className="scene-number">0{i+1}</span>{id==='live'?<div className="mini-hud"><i/><i/><i/><i/><b>8 <em>1:24</em> 6</b></div>:id==='matchup'?<div className="mini-match"><Mark/><span>VS</span><Mark other/></div>:id==='veto'?<div className="mini-maps"><i/><i/><i/></div>:id==='bracket'?<div className="mini-bracket"><i/><i/><i/></div>:id==='lineups'?<div className="mini-players">{[1,2,3,4,5].map(n=><Users key={n} size={22}/>)}</div>:<Icon size={35} strokeWidth={1.2}/>}<span className="scene-art-label">{id==='winner'?'VICTORY':id==='break'?'STAY TUNED':''}</span>{controls.scene===id&&<span className="scene-live"><span/> ACTIVE</span>}</div><div className="scene-caption"><div><b>{title}</b><small>{desc}</small></div>{controls.scene===id?<span className="check-circle"><Check size={11}/></span>:<ChevronRight size={14}/>}</div></button>)}</div></section>}
 {tab==='Overview'&&<section className="panel series-panel"><div className="panel-heading"><h2>Current series <span className="subtle-pill">{seriesFormat(data?.series,config)}</span></h2><button className="text-button" onClick={()=>setTab('Match setup')}>Match details<ArrowUpRight size={14}/></button></div><div className="series-content"><div className="series-teams"><Mark logo={sides.CT.logo} color={sides.CT.color}/><div><b>{sides.CT.name} <span>vs</span> {sides.T.name}</b><small>{[config?.event?.stage,config?.event?.name].filter(Boolean).join(' · ')||'EXHIBITION'}</small></div><Mark other logo={sides.T.logo} color={sides.T.color}/></div><div className="map-results">{(config?.maps||[]).map((m:any,i:number)=><div className={'map-result '+m.status} key={(m.name||'map')+i}>{m.image&&<img className="map-thumb" src={'/'+String(m.image).replace(/^\//,'')} alt=""/>}<span className="map-index">0{i+1}</span><div><b>{String(m.name||'—').replace('de_','')}</b><small>{m.pick==='decider'?'Decider':`${m.pick==='A'?(config?.teams?.[0]?.name||'Team A'):(config?.teams?.[1]?.name||'Team B')} pick`}</small></div><div className="map-score"><b>{m.status==='upcoming'?'—':(m.score||[]).join(' : ')}</b><small>{m.status==='live'?'● CONFIGURED LIVE':m.status==='done'?'FINISHED':'UP NEXT'}</small></div></div>)}</div></div></section>}
 {tab==='Broadcast scenes'&&canEditMatch&&config&&<BreakEditor config={config} onChange={setDraft} breakEndsAt={controls.breakEndsAt??null} hostNow={now+(data?.clockSkew||0)} onTimer={endsAt=>update({breakEndsAt:endsAt})} onShow={()=>update({scene:'break'})} onAir={controls.scene==='break'}/>}
 {tab==='Broadcast scenes'&&isOwner&&obsView&&obsStatus&&<ObsPanel config={obsView} status={obsStatus} dirty={obsDirty} busy={obsBusy} onChange={setObsDraft} onSave={saveObs} onReconnect={()=>obsCall('/api/obs/reconnect',jsonInit('POST'),'Reconnecting to OBS…')} onTest={scene=>obsCall('/api/obs/switch',jsonInit('POST',{scene}),`OBS switched to “${scene}”`)} onRefresh={async()=>{const body=await obsCall('/api/obs/refresh-overlay',jsonInit('POST'),'Overlay refreshed in OBS');if(body?.refreshed) flash(`Refreshed ${body.refreshed.join(', ')} in OBS`)}}/>}
 {tab==='Broadcast scenes'&&isOwner&&data?.vmix&&<VmixPanel saved={data.vmix.config} status={data.vmix.status} canEdit={isOwner} canControl={canDrive} onNotice={flash}/>}
 {tab==='Match setup'&&canEditMatch&&config&&<StartggImport config={config} onChange={setDraft} canManageToken={isOwner}/>}
 {tab==='Match setup'&&(canEditMatch&&config?<MatchEditor mapRotation={data?.platform?.settings?.mapRotation} config={config} onChange={setDraft}/>:<PermissionNotice title="Match editing is restricted" description="A producer or owner can change teams, series details and the map order."/>)}
 {tab==='Map radars'&&(canDesign?<RadarsEditor radars={radars} seriesMaps={(config?.maps||[]).map((map:any)=>String(map.name||''))} onChange={setRadarsDraft} onSave={saveRadars} dirty={radarsDirty}/>:<PermissionNotice title="Radar design is restricted" description="An owner or designer can calibrate radar assets and publish them to the transparent output."/>)}
 {tab==='Teams & players'&&(canEditMatch&&config?<TeamEditor config={config} onChange={setDraft}/>:<PermissionNotice title="Roster editing is restricted" description="A producer or owner can update teams, players, aliases and portraits for this event."/>)}
 {tab==='Sponsors'&&(canEditMatch&&config?<SponsorEditor config={config} onChange={setDraft}/>:<PermissionNotice title="Sponsor editing is restricted" description="A producer or owner can add sponsors and choose where their logos appear."/>)}
 {tab==='Tournament tree'&&(canEditMatch&&config?<BracketEditor config={config} onChange={setDraft}/>:<PermissionNotice title="Bracket editing is restricted" description="A producer or owner can edit the tournament bracket."/>)}
 {tab==='Overlay Studio'&&(canDesign?<OverlayStudio value={overlay} onChange={setOverlayDraft} onSave={saveOverlay} onDiscard={()=>setOverlayDraft(null)} dirty={overlayDirty} busy={overlayBusy} onNotice={flash}/>:<PermissionNotice title="Overlay Studio is read-only" description="Request designer or owner access to add, remove, arrange, and theme broadcast layers."/>)}
 {tab==='Replay Studio'&&<ReplayStudio onFrame={setPreviewReplay} recording={data?.recording} onRecordingChange={setRecording} canControl={canDrive} onNotice={flash}/>}
 {tab==='Session archive'&&<MatchArchivePanel active={data?.archive} canControl={canDrive} onNotice={flash}/>}
 {tab==='Event packages'&&<EventPackPanel canDesign={canDesign} onImported={packImported} onNotice={flash}/>}
 {tab==='Operators & audit'&&showOwnerTabs&&<OperatorConsole session={session} onNotice={flash}/>}
 {tab==='Beta applications'&&showOwnerTabs&&<BetaApplicationsPanel/>}
 {tab==='Desktop app'&&<DesktopPanel shell={data?.shell} updates={data?.updates} canControl={canControl} isOwner={isOwner} onNotice={flash}/>}
 {tab==='Operations'&&showOwnerTabs&&<OperationsPanel/>}
 {tab==='Setup guide'&&<section className="panel detail-panel"><h2>Connect your observer station</h2><ol><li>Copy <code>config/gamestate_integration_overlay.cfg</code> into CS2’s <code>game/csgo/cfg</code> folder.</li><li>Set matching GSI_TOKEN and config auth token. Restart CS2 in Fullscreen Windowed and observe a match.</li><li>In OBS, add Game Capture for cs2.exe, then a Browser Source using <code>{location.origin}/obs</code> — the address you opened this panel on, so it is right whether OBS runs here or on another machine. The overlay needs no token.</li><li>Set the Browser Source to 1920 × 1080. Disable “Shutdown source when not visible”. Do not use chroma key or Window Capture for this overlay.</li><li>Optional: the <b>SCOUT Shell</b> (<code>src-tauri</code>, Windows) shows <code>/game</code> in its own click-through window exactly over CS2 while CS2 is in front — switch it on and off under <b>Desktop app</b> or with its shortcut (F8 by default). See the README; it is an alternative to the OBS Browser Source, not a second copy of it.</li><li>Optional: connect SCOUT to OBS from the <b>OBS Studio</b> card on the <b>Broadcast scenes</b> tab to switch OBS&apos;s scene along with yours.</li></ol><p className="info-note">Overlay covering the game with black bars? Point the Browser Source at <code>/obs</code> (never <code>/</code> or <code>/admin</code>), leave the source’s <b>Custom CSS</b> field empty, and keep the active scene on <b>Live game</b> — the other scenes are full-screen graphics by design. To prove the page is transparent, open <code>/obs?checker=1</code> in a normal browser: the HUD should sit on a grey checkerboard, and only the HUD panels themselves should be filled.</p><button className="button" onClick={()=>navigator.clipboard.writeText(location.origin+'/obs').then(()=>flash('OBS URL copied')).catch(()=>flash('Copy manually: '+location.origin+'/obs'))}><Copy size={15}/>Copy OBS source URL</button></section>}
 <footer><span><span className="footer-brand"><ScoutMark className="footer-mark" size={20}/> scout</span> Built for the moments that matter.</span><span>GSI only <i/> No injection <i/><span className="status-dot"/> External-process architecture</span></footer></div></main>{notice&&<motion.div initial={{opacity:0,y:10}} animate={{opacity:1,y:0}} className="toast"><Check size={16}/>{notice}</motion.div>}</div>}
// The standalone radar. `?bg=transparent` (or ?bg=rrggbb) overrides the saved background, `?zoom=0|1`
// the autozoom, and a wide window shows Nuke's and Vertigo's floors side by side.
function RadarOutput({state,radars,sides,config,now,connected,signal}:{state:any;radars?:any;sides?:any;config?:any;now:number;connected:boolean;signal:boolean}){
 const params=new URLSearchParams(location.search);
 const bg=params.get('bg'), zoom=params.get('zoom');
 const display={...(radars?.display||{})};
 if(bg==='transparent'||bg==='theme') display.background=bg;
 else if(bg&&/^[0-9a-fA-F]{6}$/.test(bg)){display.background='#'+bg;display.opacity=1}
 if(zoom==='0'||zoom==='1') display.autozoom=zoom==='1';
 const effective={...(radars||{}),display};
 const [wide,setWide]=useState(innerWidth>innerHeight*1.4);
 useEffect(()=>{const resize=()=>setWide(innerWidth>innerHeight*1.4);addEventListener('resize',resize);return()=>removeEventListener('resize',resize)},[]);
 useEffect(()=>{document.title='SCOUT radar'},[]);
 const map=state?.map?.name;
 const hasRadar=!!calibrationFor(effective,map);
 const message=!connected?'Connecting to the SCOUT host…':!signal?'Waiting for CS2 — the radar appears with the first spectator packet.':!hasRadar?`No radar calibration for ${map||'this map'}. Add it under Map radars.`:'';
 return <div className="radar-output">
  {message?<p className="radar-empty">{message}</p>:<RadarPanel state={state} radars={effective} sides={sides||configSides(config)} now={now} layout={wide?'side':'inset'}/>}
 </div>;
}
function Output(props:React.ComponentProps<typeof Hud>){const [scale,setScale]=useState(Math.min(innerWidth/1920,innerHeight/1080));useEffect(()=>{document.documentElement.classList.add('output-root');document.body.classList.add('output-body');const resize=()=>setScale(Math.min(innerWidth/1920,innerHeight/1080));addEventListener('resize',resize);return()=>removeEventListener('resize',resize)},[]);return <>{showChecker&&<div className="checker-backdrop" aria-hidden="true"/>}<div className="output-canvas" style={{transform:`translate(-50%,-50%) scale(${scale})`}}><Hud {...props}/></div></>}
// Public pages never mount the host's WebSocket/session hooks.
createRoot(document.getElementById('root')!).render(siteRoute?<SiteRouter route={siteRoute}/>:releaseRoute?<ReleasesRouter route={releaseRoute}/>:isPlatformAdminRoute?<PlatformAdminPage/>:<App/>);
