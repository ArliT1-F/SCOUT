import React, {useState} from 'react';
import {MonitorPlay, RefreshCw, Send} from 'lucide-react';
import {SCENE_IDS, SCENE_TITLES} from '../server/controls';
import type {VmixConfig, VmixStatus} from '../server/vmix';
import {apiFetch} from './session';

// The vMix bridge (server/vmix.ts), styled like the OBS card: status, on/off, address, transition,
// the SCOUT-scene → vMix-input map and two actions. Edits are a draft until saved. The Web
// Controller password lives on the host (VMIX_PASSWORD) and is never entered here.
const STATE_LABEL:Record<VmixStatus['state'],string>={disabled:'Off',connecting:'Connecting',connected:'Connected',error:'Needs attention'};
const TRANSITION_LABEL:Record<VmixConfig['transition'],string>={CutDirect:'Cut',Fade:'Fade',Merge:'Merge',Stinger1:'Stinger 1',Stinger2:'Stinger 2'};

export function VmixPanel({saved,status,canEdit,canControl,onNotice}:{saved:VmixConfig;status:VmixStatus;canEdit:boolean;canControl:boolean;onNotice:(message:string)=>void}){
 const [draft,setDraft]=useState<VmixConfig|null>(null);
 const [busy,setBusy]=useState(false);
 const config=draft||saved;
 const dirty=!!draft&&JSON.stringify(draft)!==JSON.stringify(saved);
 const connected=status.state==='connected';
 const change=(patch:Partial<VmixConfig>)=>setDraft({...config,...patch});
 async function call(path:string,init:RequestInit,done:string){
  setBusy(true);
  try{
   const res=await apiFetch(path,init);
   const body=await res.json().catch(()=>({}));
   if(!res.ok) throw Error(body.error||'vMix did not take that');
   onNotice(done);return body;
  }catch(reason:any){onNotice(reason.message||'vMix did not take that');return undefined}
  finally{setBusy(false)}
 }
 const json=(method:string,body?:unknown):RequestInit=>({method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 async function save(){if(await call('/api/vmix',json('PUT',config),'vMix settings saved')) setDraft(null)}
 const last=status.lastSwitch;
 return <section className="panel detail-panel obs-panel vmix-panel">
  <div className="editor-head"><h2><MonitorPlay size={15}/> vMix <span className={'obs-pill '+status.state}><i/>{STATE_LABEL[status.state]}</span></h2>
   <p>Optional, and independent of the OBS card. Turn on vMix's Web Controller (Settings &gt; Web Controller, port 8088). SCOUT then cuts or fades vMix to the input you map to each SCOUT scene, and reloads the overlay's browser input. If the Web Controller has a password, set <code>VMIX_USER</code> and <code>VMIX_PASSWORD</code> on the host.</p></div>
  <p className={'obs-message '+(status.state==='error'?'bad':'')}>{status.message}{status.state!=='disabled'&&<span className="obs-password">{status.passwordSet?' · password: set on the host':' · no password set on the host'}</span>}</p>
  {connected&&<div className="obs-facts">
   {status.version&&<span>vMix <b>{status.version}{status.edition?` ${status.edition}`:''}</b></span>}
   <span>Program <b>{status.inputs.find(input=>input.number===status.program)?.title||status.program||'—'}</b></span>
   <span>Preview <b>{status.inputs.find(input=>input.number===status.preview)?.title||status.preview||'—'}</b></span>
   <span>Inputs <b>{status.inputs.length}</b></span>
  </div>}
  {last&&<p className={'obs-last '+(last.ok?'ok':'bad')}>{last.ok?`Switched vMix to “${last.input}”`:`Could not switch vMix to “${last.input}”: ${last.error}`}</p>}
  <div className="toggle-row obs-toggle"><div><b>Connect to vMix</b><small>Off by default; SCOUT only calls vMix once this is on</small></div><button type="button" disabled={!canEdit} aria-label="Connect to vMix" aria-pressed={config.enabled} className={'toggle '+(config.enabled?'enabled':'')} onClick={()=>change({enabled:!config.enabled})}><i/></button></div>
  <div className="form-grid">
   <label className="field field-wide"><span>VMIX WEB CONTROLLER ADDRESS</span><input disabled={!canEdit} value={config.url} maxLength={200} placeholder="http://127.0.0.1:8088" spellCheck={false} onChange={event=>change({url:event.target.value})}/></label>
   <label className="field"><span>SCENE SYNC</span><select disabled={!canEdit} value={config.sync} onChange={event=>change({sync:event.target.value as VmixConfig['sync']})}><option value="off">Status only</option><option value="scout">SCOUT to vMix</option></select></label>
   <label className="field"><span>TRANSITION</span><select disabled={!canEdit} value={config.transition} onChange={event=>change({transition:event.target.value as VmixConfig['transition']})}>{Object.entries(TRANSITION_LABEL).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
   {config.transition!=='CutDirect'&&<label className="field"><span>DURATION (MS)</span><input disabled={!canEdit} type="number" min={0} max={10000} value={config.duration} onChange={event=>change({duration:Math.max(0,Math.min(10000,Math.round(Number(event.target.value)||0)))})}/></label>}
  </div>
  <div className="section-label map-series-label">VMIX INPUT FOR EACH SCOUT SCENE</div>
  <div className="obs-map">{SCENE_IDS.map(id=><div className="obs-map-row" key={id}>
   <span>{SCENE_TITLES[id]}</span>
   <input disabled={!canEdit} list="vmix-input-names" value={config.sceneMap[id]} maxLength={200} placeholder="leave vMix alone" aria-label={`vMix input for ${SCENE_TITLES[id]}`} onChange={event=>change({sceneMap:{...config.sceneMap,[id]:event.target.value}})}/>
   <button type="button" className="mini-button" disabled={!connected||!config.sceneMap[id]||busy||!canControl} title="Put this input on program now" onClick={()=>void call('/api/vmix/switch',json('POST',{input:config.sceneMap[id]}),`vMix switched to “${config.sceneMap[id]}”`)}><Send size={11}/>Test</button>
  </div>)}</div>
  <datalist id="vmix-input-names">{status.inputs.map(input=><option value={input.title||input.number} key={input.key||input.number}>{`#${input.number} · ${input.type}`}</option>)}</datalist>
  <div className="form-grid"><label className="field field-wide"><span>OVERLAY BROWSER INPUT (OPTIONAL)</span><input disabled={!canEdit} list="vmix-input-names" value={config.browserInput} maxLength={200} placeholder="found automatically by its /obs or /game address" onChange={event=>change({browserInput:event.target.value})}/></label></div>
  <div className="obs-actions">
   <button type="button" className="button save-button" disabled={!dirty||busy||!canEdit} onClick={()=>void save()}>{dirty?'Save vMix settings':'vMix settings saved'}</button>
   <button type="button" className="button" disabled={!connected||busy||!canControl} title="Reload the overlay browser input inside vMix" onClick={()=>void call('/api/vmix/refresh-overlay',json('POST'),'Overlay reloaded in vMix')}><RefreshCw size={12}/>Refresh overlay in vMix</button>
  </div>
 </section>;
}
