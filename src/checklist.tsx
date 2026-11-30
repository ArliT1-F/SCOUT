import React, {useEffect, useState} from 'react';
import {ArrowRight, Check, Circle, ListChecks, RotateCcw, TriangleAlert} from 'lucide-react';
import {buildChecklist, checklistProgress, type ChecklistInput, type ChecklistStep} from './checklist-model';

// The go-live checklist (src/checklist-model.ts) as a guided walk. Ticks the operator makes are kept
// in this browser, per match (event + both team names), so the next match starts clean and a reload
// does not lose them.
const storageKey=(config:any)=>`scout-checklist:${config?.event?.name||''}:${(config?.teams||[]).slice(0,2).map((team:any)=>team?.name||'').join('-')}`;
function loadTicks(key:string):Record<string,boolean>{try{return JSON.parse(localStorage.getItem(key)||'{}')||{}}catch{return {}}}
function saveTicks(key:string,ticks:Record<string,boolean>){try{localStorage.setItem(key,JSON.stringify(ticks))}catch{}}

export function GoLiveChecklist({input,onOpen,onGoLive,canGoLive}:{input:Omit<ChecklistInput,'ticks'>;onOpen:(section:string)=>void;onGoLive:()=>void;canGoLive:boolean}){
 const key=storageKey(input.config);
 const [ticks,setTicks]=useState<Record<string,boolean>>(()=>loadTicks(key));
 useEffect(()=>setTicks(loadTicks(key)),[key]);
 const steps=buildChecklist({...input,ticks});
 const progress=checklistProgress(steps);
 const next=steps.find(step=>!step.optional&&step.status!=='done');
 const tick=(id:string,value:boolean)=>{const updated={...ticks,[id]:value};setTicks(updated);saveTicks(key,updated)};
 const phases=['Before the event','Connect','Going live'] as const;
 return <section className="panel checklist-panel">
  <div className="checklist-head">
   <div>
    <div className="section-label">GO-LIVE CHECKLIST</div>
    <h2>{progress.complete?'Ready to go live':`${progress.done} of ${progress.total} done`}</h2>
    <p>{progress.complete?'Every step is done. Have a great broadcast.':next?<>Next: <b>{next.title}</b></>:null}</p>
   </div>
   <div className="checklist-meter" aria-label={`${progress.done} of ${progress.total} steps done`}><i style={{width:`${progress.total?progress.done/progress.total*100:0}%`}}/></div>
   <button type="button" className="mini-button" title="Clear the ticks you made for this match" onClick={()=>{setTicks({});saveTicks(key,{})}}><RotateCcw size={11}/>Start over</button>
  </div>
  {phases.map(phase=><div className="checklist-phase" key={phase}>
   <div className="checklist-phase-title">{phase.toUpperCase()}</div>
   {steps.filter(step=>step.phase===phase).map((step,index)=><Step key={step.id} step={step} number={steps.indexOf(step)+1} current={step===next} onTick={tick} onOpen={onOpen} onGoLive={onGoLive} canGoLive={canGoLive}/>)}
  </div>)}
 </section>;
}

function Step({step,number,current,onTick,onOpen,onGoLive,canGoLive}:{step:ChecklistStep;number:number;current:boolean;onTick:(id:string,value:boolean)=>void;onOpen:(section:string)=>void;onGoLive:()=>void;canGoLive:boolean}){
 const icon=step.status==='done'?<Check size={14}/>:step.status==='attention'?<TriangleAlert size={14}/>:<Circle size={14}/>;
 return <article className={'checklist-step '+step.status+(current?' current':'')}>
  <span className="checklist-mark">{icon}</span>
  <div className="checklist-body">
   <b><span className="checklist-number">{number}.</span> {step.title}{step.optional&&<small>OPTIONAL</small>}{step.kind==='auto'&&<small className="auto">CHECKED BY SCOUT</small>}</b>
   <p>{step.how}</p>
   {step.detail&&step.status!=='done'&&<p className="checklist-detail">{step.detail}</p>}
  </div>
  <div className="checklist-actions">
   {step.kind==='manual'&&<label className="checklist-tick"><input type="checkbox" checked={step.status==='done'} onChange={event=>onTick(step.id,event.target.checked)}/>Done</label>}
   {step.id==='live'&&step.status!=='done'&&<button type="button" className="button primary" disabled={!canGoLive} onClick={onGoLive}>Put Live on air</button>}
   <button type="button" className="mini-button" onClick={()=>onOpen(step.section)}>Take me there<ArrowRight size={11}/></button>
  </div>
 </article>;
}
export {ListChecks};
