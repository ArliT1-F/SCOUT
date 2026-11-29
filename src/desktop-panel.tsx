import React, {useEffect, useState} from 'react';
import {Keyboard, MonitorUp, Power, RefreshCw, ScreenShare, ScreenShareOff} from 'lucide-react';
import {apiFetch} from './session';
import type {ShellSettings, ShellView, HotkeyName} from '../server/shell';
import type {UpdateView} from '../server/updates';
import {Download} from 'lucide-react';

// The desktop app's switches (server/shell.ts). The Windows app checks in with the host once a second
// and follows what is set here: the overlay on/off, its global shortcuts, and one-shot commands. The
// shortcuts are a convenience on top — when one cannot be registered (another program owns the key)
// the app says so here, and the switch keeps working regardless.

type Notice=(message:string)=>void;
export function useShellActions(onNotice:Notice){
 const [busy,setBusy]=useState(false);
 async function save(patch:Partial<ShellSettings>,done?:string){
  setBusy(true);
  try{
   const res=await apiFetch('/api/shell',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});
   const body=await res.json().catch(()=>({}));
   if(!res.ok) throw Error(body.error||'The desktop settings could not be saved.');
   if(done) onNotice(done);
   return body as ShellView;
  }catch(reason:any){onNotice(reason.message||'The desktop settings could not be saved.');return undefined}
  finally{setBusy(false)}
 }
 async function command(name:'quit'|'show-app'|'reload-overlay',done:string){
  setBusy(true);
  try{
   const res=await apiFetch('/api/shell/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command:name})});
   const body=await res.json().catch(()=>({}));
   if(!res.ok) throw Error(body.error||'The desktop app did not take that.');
   onNotice(done);
  }catch(reason:any){onNotice(reason.message||'The desktop app did not take that.')}
  finally{setBusy(false)}
 }
 return {busy,save,command};
}

const GAME_LABEL:Record<string,string>={foreground:'CS2 in front',background:'CS2 behind another window',minimized:'CS2 minimised',none:'CS2 not running',always:'Test mode (always shown)'};
/** Why the overlay is or is not on screen, in the words an operator would use. */
export function overlayExplanation(shell:ShellView|undefined):string{
 if(!shell) return 'Waiting for the host…';
 if(!shell.settings.overlay) return 'Switched off. Nothing is drawn over CS2 until you switch it back on.';
 if(!shell.connected) return 'On — the overlay will show over CS2 as soon as the SCOUT desktop app runs.';
 const report=shell.report;
 if(report?.licenceBlocked) return 'On, but held back: this installation is not linked to an account that may run it.';
 if(report?.overlayVisible) return 'On and showing over CS2.';
 if(report?.game==='none') return 'On — CS2 is not running. It appears when CS2 (Fullscreen Windowed) is in front.';
 if(report?.game==='minimized'||report?.game==='background') return 'On — hidden while CS2 is not the window in front.';
 return 'On.';
}

/** The compact switch for the header and Quick controls: the one place the overlay is turned on and off. */
export function DesktopOverlaySwitch({shell,canControl,onNotice,variant='pill'}:{shell?:ShellView;canControl:boolean;onNotice:Notice;variant?:'pill'|'row'}){
 const {busy,save}=useShellActions(onNotice);
 const on=shell?.settings.overlay??true;
 const visible=!!shell?.connected&&!!shell.report?.overlayVisible;
 const toggle=()=>void save({overlay:!on},on?'Desktop overlay switched off':'Desktop overlay switched on');
 if(variant==='row') return <div className={'toggle-row'+(!canControl?' disabled':'')}>
  <div><b>Desktop overlay</b><small>{overlayExplanation(shell)}</small></div>
  <button disabled={!canControl||busy||!shell} aria-label="Toggle the desktop overlay" aria-pressed={on} className={'toggle '+(on?'enabled':'')} onClick={toggle}><i/></button>
 </div>;
 return <button type="button" className={'overlay-switch '+(on?'on':'off')+(visible?' visible':'')} disabled={!canControl||busy||!shell} aria-pressed={on} onClick={toggle} title={overlayExplanation(shell)}>
  {on?<ScreenShare size={14}/>:<ScreenShareOff size={14}/>}
  <span>Overlay {on?'ON':'OFF'}</span>
  {shell?.connected&&<i className="overlay-switch-dot" aria-hidden="true"/>}
 </button>;
}

const CODE_KEYS:Record<string,string>={Space:'Space',Tab:'Tab',Enter:'Enter',Backspace:'Backspace',Insert:'Insert',Delete:'Delete',Home:'Home',End:'End',PageUp:'PageUp',PageDown:'PageDown',ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',Pause:'Pause',ScrollLock:'ScrollLock',NumLock:'NumLock',PrintScreen:'PrintScreen',Backquote:'Backquote',Minus:'Minus',Equal:'Equal',BracketLeft:'BracketLeft',BracketRight:'BracketRight',Backslash:'Backslash',Semicolon:'Semicolon',Quote:'Quote',Comma:'Comma',Period:'Period',Slash:'Slash'};
/** A keydown as the shortcut string the host stores, or null while only modifiers are held. */
export function hotkeyFromEvent(event:Pick<KeyboardEvent,'code'|'ctrlKey'|'altKey'|'shiftKey'|'metaKey'>):string|null{
 const code=event.code;
 let key:string|undefined;
 if(/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key=code;
 else if(/^Key[A-Z]$/.test(code)) key=code.slice(3);
 else if(/^Digit[0-9]$/.test(code)) key=code.slice(5);
 else if(/^Numpad[0-9]$/.test(code)) key=code;
 else key=CODE_KEYS[code];
 if(!key) return null;
 return [event.ctrlKey&&'Ctrl',event.altKey&&'Alt',event.shiftKey&&'Shift',event.metaKey&&'Super',key].filter(Boolean).join('+');
}
const prettyKey=(key:string)=>key?key.replace('Super','Win').split('+').join(' + '):'None';

function HotkeyField({label,hint,value,report,disabled,onChange}:{label:string;hint:string;value:string;report?:{key:string;ok:boolean;error?:string};disabled:boolean;onChange:(value:string)=>void}){
 const [listening,setListening]=useState(false);
 useEffect(()=>{
  if(!listening) return;
  const onKey=(event:KeyboardEvent)=>{
   event.preventDefault();event.stopPropagation();
   if(event.code==='Escape'&&!event.ctrlKey&&!event.altKey&&!event.shiftKey){setListening(false);return}
   const hotkey=hotkeyFromEvent(event);
   if(!hotkey) return; // only a modifier so far
   setListening(false);onChange(hotkey);
  };
  window.addEventListener('keydown',onKey,true);
  return ()=>window.removeEventListener('keydown',onKey,true);
 },[listening,onChange]);
 // What the desktop app made of this key: registered, refused, or not reported yet.
 const status=!value?null:report&&report.key===value?(report.ok?<span className="hotkey-status ok">Working</span>:<span className="hotkey-status bad" title={report.error}>Not available — another program uses it</span>):null;
 return <div className="hotkey-field">
  <div><b>{label}</b><small>{hint}</small></div>
  <div className="hotkey-controls">
   <kbd className={listening?'listening':''}>{listening?'Press the keys…':prettyKey(value)}</kbd>
   {status}
   <button className="mini-button" disabled={disabled} onClick={()=>setListening(!listening)}>{listening?'Cancel':'Change'}</button>
   <button className="mini-button" disabled={disabled||!value} onClick={()=>onChange('')}>Clear</button>
  </div>
 </div>;
}

export function DesktopPanel({shell,updates,canControl,isOwner,onNotice}:{shell?:ShellView;updates?:UpdateView;canControl:boolean;isOwner:boolean;onNotice:Notice}){
 const {busy,save,command}=useShellActions(onNotice);
 const settings=shell?.settings;
 const report=shell?.report;
 const connected=!!shell?.connected;
 const hotkeyReport=(name:HotkeyName)=>report?.hotkeys?.[name];
 const setHotkey=(field:'overlayHotkey'|'appHotkey'|'quitHotkey'|'radarHotkey'|'autozoomHotkey')=>(value:string)=>void save({[field]:value},value?`Shortcut set to ${prettyKey(value)}`:'Shortcut removed');
 const failing=(['overlay','app','quit','radar','autozoom'] as HotkeyName[]).filter(name=>settings?.hotkeysEnabled&&report?.hotkeys?.[name]&&!report.hotkeys[name]!.ok);
 return <section className="panel desktop-panel">
  <div className="panel-heading">
   <h2>Desktop app <span className={'feed-state '+(connected?'receiving':'waiting')}>{connected?'RUNNING':'NOT RUNNING'}</span></h2>
   {report&&<span className="feed-uri">v{report.version}</span>}
  </div>
  <div className="desktop-body">
   <div className="desktop-overlay">
    <div className="desktop-overlay-text">
     <small>CS2 OVERLAY</small>
     <b>{settings?.overlay?'On':'Off'}</b>
     <p>{overlayExplanation(shell)}</p>
     {connected&&report&&<p className="desktop-facts"><span>{GAME_LABEL[report.game]||report.game}</span><span>{report.overlayVisible?'Drawn on screen':'Not on screen'}</span></p>}
    </div>
    <button className={'button '+(settings?.overlay?'':'primary')} disabled={!canControl||busy||!settings} onClick={()=>void save({overlay:!settings?.overlay},settings?.overlay?'Desktop overlay switched off':'Desktop overlay switched on')}>
     {settings?.overlay?<><ScreenShareOff size={15}/>Switch overlay off</>:<><ScreenShare size={15}/>Switch overlay on</>}
    </button>
   </div>
   {!connected&&<p className="info-note">The SCOUT desktop app is not connected to this host. Start it from the <b>SCOUT</b> icon — it opens this app in its own window and draws the overlay over CS2. Settings here are saved and apply as soon as it starts. The OBS browser source (<code>{location.origin}/obs</code>) does not need the desktop app.</p>}
   {failing.length>0&&<p className="info-note warn">{failing.length===1?'One shortcut':'Some shortcuts'} could not be registered because another program already uses {failing.length===1?'it':'them'} (or an older copy of SCOUT is still running). The switches on this page work regardless — or pick a different key below.</p>}

   <div className="section-label">KEYBOARD SHORTCUTS</div>
   <div className="toggle-row">
    <div><b>Global shortcuts</b><small>Work while CS2 is in front. Switch off if they clash with your other tools.</small></div>
    <button disabled={!canControl||busy||!settings} aria-label="Toggle the global shortcuts" aria-pressed={!!settings?.hotkeysEnabled} className={'toggle '+(settings?.hotkeysEnabled?'enabled':'')} onClick={()=>void save({hotkeysEnabled:!settings?.hotkeysEnabled},settings?.hotkeysEnabled?'Global shortcuts switched off':'Global shortcuts switched on')}><i/></button>
   </div>
   {settings&&<div className={'hotkey-list'+(settings.hotkeysEnabled?'':' disabled')}>
    <HotkeyField label="Overlay on / off" hint="The same switch as above." value={settings.overlayHotkey} report={hotkeyReport('overlay')} disabled={!canControl||busy||!settings.hotkeysEnabled} onChange={setHotkey('overlayHotkey')}/>
    <HotkeyField label="Show / hide this window" hint="Bring SCOUT up over the game, and put it away again." value={settings.appHotkey} report={hotkeyReport('app')} disabled={!canControl||busy||!settings.hotkeysEnabled} onChange={setHotkey('appHotkey')}/>
    <HotkeyField label="Quit SCOUT" hint="Closes the app, the overlay and the host it started." value={settings.quitHotkey} report={hotkeyReport('quit')} disabled={!canControl||busy||!settings.hotkeysEnabled} onChange={setHotkey('quitHotkey')}/>
    <HotkeyField label="Radar window on / off" hint="Opens and closes the observer radar window (below)." value={settings.radarHotkey} report={hotkeyReport('radar')} disabled={!canControl||busy||!settings.hotkeysEnabled} onChange={setHotkey('radarHotkey')}/>
    <HotkeyField label="Radar autozoom on / off" hint="Follow the action, or show the whole map — on every radar output." value={settings.autozoomHotkey} report={hotkeyReport('autozoom')} disabled={!canControl||busy||!settings.hotkeysEnabled} onChange={setHotkey('autozoomHotkey')}/>
   </div>}
   <p className="desktop-hint"><Keyboard size={13}/><span>Press <b>Change</b>, then the keys. Letters and digits need Ctrl, Alt or Shift so they do not block typing. Esc cancels.</span></p>

   <div className="section-label">OBSERVER RADAR WINDOW</div>
   <div className="toggle-row">
    <div><b>Radar window</b><small>{settings?.radarWindow?(connected?(report?.radarVisible?'Open. Move and resize it anywhere — it reopens in the same place.':'Opening…'):'On — opens when the desktop app runs.'):'The observer radar in its own window, any size, on any screen. Close it with its ✕ or here.'}</small></div>
    <button disabled={!canControl||busy||!settings} aria-label="Toggle the radar window" aria-pressed={!!settings?.radarWindow} className={'toggle '+(settings?.radarWindow?'enabled':'')} onClick={()=>void save({radarWindow:!settings?.radarWindow},settings?.radarWindow?'Radar window closed':'Radar window opening')}><i/></button>
   </div>
   <div className="toggle-row">
    <div><b>Keep the radar window on top</b><small>Stays above CS2 (Fullscreen Windowed) and other windows.</small></div>
    <button disabled={!canControl||busy||!settings} aria-label="Keep the radar window on top" aria-pressed={!!settings?.radarOnTop} className={'toggle '+(settings?.radarOnTop?'enabled':'')} onClick={()=>void save({radarOnTop:!settings?.radarOnTop})}><i/></button>
   </div>
   <p className="desktop-hint">The same radar in OBS or a browser: <a href="/radar" target="_blank" rel="noreferrer"><code>{location.origin}/radar</code></a> (add <code>?bg=transparent</code> for OBS). Its look — autozoom, advisories, slot numbers, floors — is set under <b>Map radars</b>.</p>

   <UpdatesSection updates={updates} isOwner={isOwner} shellRunning={connected} onNotice={onNotice}/>
   <ReportsSection isOwner={isOwner} onNotice={onNotice}/>

   <div className="section-label">APP</div>
   <div className="toggle-row">
    <div><b>Keep running in the system tray when the window is closed</b><small>{settings?.closeToTray===false?'Closing the window quits SCOUT, the overlay and the host it started.':'Closing the window hides it; the overlay keeps running. Click the SCOUT tray icon to open it again, or right-click it → Quit SCOUT.'}</small></div>
    <button disabled={!canControl||busy||!settings} aria-label="Keep SCOUT in the system tray when the window is closed" aria-pressed={settings?.closeToTray!==false} className={'toggle '+(settings?.closeToTray!==false?'enabled':'')} onClick={()=>void save({closeToTray:settings?.closeToTray===false},settings?.closeToTray===false?'Closing the window now hides SCOUT to the tray':'Closing the window now quits SCOUT')}><i/></button>
   </div>
   <div className="desktop-actions">
    <button className="button" disabled={!connected||!canControl||busy} onClick={()=>void command('reload-overlay','Overlay page reloaded')}><RefreshCw size={15}/>Reload overlay</button>
    <button className="button" disabled={!connected||!canControl||busy} onClick={()=>void command('show-app','SCOUT window brought to the front')}><MonitorUp size={15}/>Bring window to front</button>
    <button className="button danger-button" disabled={!connected||!isOwner||busy} onClick={()=>{if(window.confirm('Quit SCOUT? The overlay disappears and the host this app started stops — OBS browser sources pointing at it go blank.')) void command('quit','Quitting SCOUT…')}}><Power size={15}/>Quit SCOUT</button>
   </div>
   <p className="desktop-hint">Quitting SCOUT also stops the host it started, so OBS browser sources pointing at it go blank. The tray icon's menu has Open SCOUT, the overlay switch and Quit SCOUT.</p>
  </div>
 </section>;
}

const megabytes=(bytes:number)=>(bytes/1048576).toFixed(1)+' MB';
/** Updates from the SCOUT website's release channel (server/updates.ts). */
function UpdatesSection({updates,isOwner,shellRunning,onNotice}:{updates?:UpdateView;isOwner:boolean;shellRunning:boolean;onNotice:Notice}){
 const [busy,setBusy]=useState('');
 if(!updates) return null;
 async function post(path:string,done:string,method='POST',body?:unknown){
  setBusy(path);
  try{
   const res=await apiFetch(path,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
   const payload=await res.json().catch(()=>({}));
   if(!res.ok) throw Error(payload.error||payload.download?.error||'That did not work.');
   onNotice(done);
  }catch(reason:any){onNotice(reason.message||'That did not work.')}
  finally{setBusy('')}
 }
 const latest=updates.latest, download=updates.download;
 const ready=download.state==='ready'&&download.version===latest?.version;
 const checked=updates.lastCheckedAt?new Date(updates.lastCheckedAt).toLocaleString():'not yet';
 return <>
  <div className="section-label">UPDATES</div>
  <div className={'update-card'+(updates.available?' available':'')}>
   <div>
    <b>{updates.available?`SCOUT ${latest!.version} is available`:'SCOUT is up to date'}</b>
    <small>This is version {updates.current}. Last checked {checked}.{updates.error?` ${updates.error}`:''}</small>
    {updates.available&&latest?.notes&&<p className="update-notes">{latest.notes}</p>}
    {download.state==='downloading'&&<div className="update-progress"><i style={{width:download.total?`${Math.min(100,download.received/download.total*100)}%`:'40%'}}/><span>{megabytes(download.received)}{download.total?` of ${megabytes(download.total)}`:''}</span></div>}
    {download.state==='failed'&&<p className="update-error">{download.error}</p>}
    {updates.available&&!latest?.sha256&&<p className="update-error">This release has no checksum, so SCOUT will not install it by itself. <a href={latest!.url} target="_blank" rel="noreferrer">Download it from the website</a>.</p>}
   </div>
   <div className="update-actions">
    <button className="button" disabled={!isOwner||updates.checking||!!busy} onClick={()=>void post('/api/updates/check','Checked for updates')}>{updates.checking?'Checking…':'Check now'}</button>
    {updates.available&&latest?.sha256&&!ready&&<button className="button primary" disabled={!isOwner||download.state==='downloading'||!!busy} onClick={()=>void post('/api/updates/download','Update downloaded and verified')}><Download size={15}/>{download.state==='downloading'?'Downloading…':'Download & verify'}</button>}
    {ready&&<button className="button primary" disabled={!isOwner||!shellRunning||!!busy} title={shellRunning?'SCOUT closes, installs the update and starts again':'The desktop app installs updates; it is not running'} onClick={()=>{if(window.confirm(`Install SCOUT ${latest!.version} now? SCOUT closes for about a minute — the overlay and OBS sources go blank until it is back.`)) void post('/api/updates/install','Installing — SCOUT restarts in a moment')}}>Install &amp; restart</button>}
   </div>
  </div>
  <div className="toggle-row">
   <div><b>Check for updates automatically</b><small>Every 6 hours, from {new URL(updates.source).host}. Nothing about this venue is sent; installing always waits for you.</small></div>
   <button disabled={!isOwner||!!busy} aria-label="Check for updates automatically" aria-pressed={updates.autoCheck} className={'toggle '+(updates.autoCheck?'enabled':'')} onClick={()=>void post('/api/updates/settings',updates.autoCheck?'Automatic update checks off':'Automatic update checks on','PUT',{autoCheck:!updates.autoCheck})}><i/></button>
  </div>
 </>;
}

/** Opt-in error reports (server/reports.ts). */
function ReportsSection({isOwner,onNotice}:{isOwner:boolean;onNotice:Notice}){
 const [view,setView]=useState<{enabled:boolean;endpoint:string;pending:number;lastSentAt:number|null;lastError:string|null}|null>(null);
 const [busy,setBusy]=useState(false);
 useEffect(()=>{let stop=false;const load=()=>apiFetch('/api/reports/settings').then(res=>res.ok?res.json():null).then(body=>{if(!stop&&body) setView(body)}).catch(()=>{});load();const timer=setInterval(load,15000);return()=>{stop=true;clearInterval(timer)}},[]);
 if(!view) return null;
 async function toggle(){
  setBusy(true);
  try{
   const res=await apiFetch('/api/reports/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled:!view!.enabled})});
   const body=await res.json().catch(()=>({}));
   if(!res.ok) throw Error(body.error||'Could not change error reports');
   setView(body);onNotice(body.enabled?'Error reports on':'Error reports off');
  }catch(reason:any){onNotice(reason.message)}finally{setBusy(false)}
 }
 return <>
  <div className="section-label">ERROR REPORTS</div>
  <div className="toggle-row">
   <div><b>Send error reports to SCOUT</b><small>{view.enabled?`On. Errors from the host, the panel and the overlay pages go to ${new URL(view.endpoint).host}${view.lastSentAt?` — last sent ${new Date(view.lastSentAt).toLocaleString()}`:''}.${view.lastError?` Last attempt failed: ${view.lastError}`:''}`:'Off. When on, the SCOUT version, the error and where it happened are sent so problems get fixed. Never tokens, user names, e-mail or IP addresses, or match data.'}</small></div>
   <button disabled={!isOwner||busy} aria-label="Send error reports to SCOUT" aria-pressed={view.enabled} className={'toggle '+(view.enabled?'enabled':'')} onClick={()=>void toggle()}><i/></button>
  </div>
 </>;
}
