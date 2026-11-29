import React, {useEffect, useMemo, useRef, useState} from 'react';
import type {MatchState} from '../server/state';
import type {ResolvedSides} from '../server/sides';
import {
 ADVISORY_LABEL, autoZoom, calibrationFor, FULL_VIEW, radarAdvisory, radarDisplay, radarPoints, RadarMoments,
 type GrenadeKind, type RadarAdvisory, type RadarCalibration, type RadarConfig, type RadarDisplay, type RadarDot, type RadarView,
} from './radar';

// The radar as drawn: on the HUD (a square panel), on the standalone /radar page (any size, any
// background — an OBS browser source or the desktop app's radar window) and in the panel preview.
// Everything it shows is worked out from CS2's Game State Integration feed in src/radar.ts:
//   * dots with the observer slot number, a ring on the player being watched, a glow when fully
//     flashed, a muzzle flash when shooting, a red edge when taking damage, the bomb carrier, and a
//     cross where a player died;
//   * Nuke and Vertigo's lower floor as a second panel (when the map has a lower image), or players
//     down there marked as such on the main image;
//   * autozoom that follows concentrated action, a height indicator by colour or size, the buy zones
//     during freeze time, smokes / fires / flashes, and an advisory: who to watch right now.

const NADE_LABEL:Record<GrenadeKind,string>={smoke:'Smoke grenade',flash:'Flashbang',he:'HE grenade',fire:'Molotov / incendiary',decoy:'Decoy grenade',unknown:'Grenade'};
const ADVISORY_ICON:Record<RadarAdvisory['kind'],string>={defuse:'✂',plant:'✱',sole:'!',none:''};

/** The radar's fill: nothing inline for 'theme' (the stylesheet paints the theme's panel colour). */
function background(display:RadarDisplay):string|undefined {
 if(display.background==='theme') return undefined;
 if(display.background==='transparent'||display.opacity<=0) return 'transparent';
 const hex=display.background.slice(1);
 const [r,g,b]=[0,2,4].map(index=>parseInt(hex.slice(index,index+2),16));
 return `rgba(${r},${g},${b},${display.opacity})`;
}

type NameOf=(player:{steamid?:string;name?:string},side?:string)=>string;
function Dot({dot,display,moments,now,nameOf,lowerHere}:{dot:RadarDot;display:RadarDisplay;moments:RadarMoments;now:number;nameOf?:NameOf;lowerHere:boolean}){
 const height=display.zIndicator==='none'?undefined:moments.height(dot.z);
 const classes=['dot',dot.side==='CT'?'ct':'t'];
 if(!dot.alive) classes.push('dead');
 else {
  if(dot.observed) classes.push('observed');
  if(dot.flashed) classes.push('flashed');
  if(moments.shooting(dot.steamid,now)) classes.push('shooting');
  if(moments.damaged(dot.steamid,now)) classes.push('damaged');
  if(dot.bomb) classes.push('bomb-carrier');
  if(lowerHere) classes.push('lower');
 }
 const style:Record<string,string|number>={left:dot.u*100+'%',top:dot.v*100+'%','--team':dot.color||(dot.side==='CT'?'#d970c2':'#e8c97e')};
 if(height!==undefined&&dot.alive){
  if(display.zIndicator==='scale') style['--z-scale']=(0.75+height*0.55).toFixed(3);
  else style['--z-light']=(0.6+height*0.7).toFixed(3);
  classes.push('z-'+display.zIndicator);
 }
 const label=(nameOf?nameOf({steamid:dot.steamid,name:dot.name},dot.side):dot.name)+(dot.level?` · ${dot.level} level`:'');
 return <i className={classes.join(' ')} style={style as React.CSSProperties} title={label}>
  {dot.alive&&dot.observed&&dot.yaw!==undefined&&<b style={{transform:`rotate(${dot.yaw}deg)`}}/>}
  {dot.alive&&display.slotNumbers&&dot.slot!==undefined&&<em>{dot.slot}</em>}
 </i>;
}

/** One floor: its image, its players, its utility, zoomed on its own action. */
function Pane({image,dots,grenades,bomb,buyzones,display,moments,now,nameOf,label,lowerMarked,className=''}:{
 image?:string;dots:RadarDot[];grenades:ReturnType<typeof radarPoints>['grenades'];bomb?:ReturnType<typeof radarPoints>['bomb'];buyzones?:string;
 display:RadarDisplay;moments:RadarMoments;now:number;nameOf?:NameOf;label?:string;lowerMarked:boolean;className?:string;
}){
 const [imageOk,setImageOk]=useState(true);
 const view:RadarView=display.autozoom?autoZoom(dots.filter(dot=>dot.alive)):FULL_VIEW;
 const stage:React.CSSProperties={transform:`translate(${(0.5-view.cx*view.zoom)*100}%,${(0.5-view.cy*view.zoom)*100}%) scale(${view.zoom})`,['--radar-zoom' as any]:view.zoom};
 return <div className={'radar-pane '+className}>
  <div className="radar-stage" style={stage}>
   {image&&imageOk?<img src={'/'+image.replace(/^\//,'')} alt="" onError={()=>setImageOk(false)}/>:<div className="radar-grid"><span>RADAR IMAGE MISSING</span>{image&&<small>public/{image}</small>}</div>}
   {buyzones&&<img className="radar-buyzones" src={'/'+buyzones.replace(/^\//,'')} alt=""/>}
   {grenades.map(nade=><i key={nade.id} className={'nade nade-'+nade.kind+(nade.deployed?' deployed':'')} style={{left:nade.u*100+'%',top:nade.v*100+'%'}} title={NADE_LABEL[nade.kind]}/>)}
   {bomb&&<i className={'bomb'+(bomb.planted?' planted':'')} style={{left:bomb.u*100+'%',top:bomb.v*100+'%'}}/>}
   {/* The dead first, so a living player is never drawn under a cross. */}
   {[...dots].sort((a,b)=>Number(a.alive)-Number(b.alive)).map(dot=><Dot key={dot.steamid} dot={dot} display={display} moments={moments} now={now} nameOf={nameOf} lowerHere={lowerMarked&&!!dot.level}/>)}
  </div>
  {label&&<span className="radar-pane-label">{label}</span>}
 </div>;
}

export function RadarPanel({state,sides,radars,pos,nameOf,now=Date.now(),layout='inset',showLabel=true,className=''}:{
 state:MatchState;sides?:ResolvedSides;radars?:RadarConfig;pos?:React.CSSProperties;nameOf?:NameOf;now?:number;
 /** inset: the lower floor as a corner panel (the square HUD radar); side: the floors next to each other (a wide window). */
 layout?:'inset'|'side';showLabel?:boolean;className?:string;
}){
 const cal:RadarCalibration|undefined=calibrationFor(radars,state.map?.name);
 const display=radarDisplay(radars);
 // One memory of the last snapshots per radar: shooting and damage are differences between packets.
 const moments=useRef(new RadarMoments());
 useMemo(()=>{moments.current.observe(state,now)},[state]); // eslint-disable-line react-hooks/exhaustive-deps
 // Markers are sized from the radar's own size, so a dot is a dot on the 300 px HUD radar and on a
 // full-screen radar window alike — never a disc covering half the map.
 const box=useRef<HTMLDivElement>(null);
 const [side,setSide]=useState(300);
 useEffect(()=>{
  const node=box.current;
  if(!node) return;
  const measure=()=>{const wide=node.classList.contains('split-side');const width=wide?node.clientWidth/2:node.clientWidth;const value=Math.min(width,node.clientHeight||width);if(value>0) setSide(value)};
  measure();
  if(typeof ResizeObserver==='undefined') return;
  const observer=new ResizeObserver(measure);observer.observe(node);
  return ()=>observer.disconnect();
 },[]);
 if(!cal) return null;
 const marker=Math.round(Math.min(14,Math.max(6,side*0.028))*10)/10;
 const colors=sides?{CT:sides.CT.color,T:sides.T.color}:undefined;
 const {dots,bomb,grenades}=radarPoints(state,cal,{colors});
 const advisory=display.advisories?radarAdvisory(state):{kind:'none' as const};
 // Slot numbers only where a dot is big enough to carry one legibly.
 const shown={...display,slotNumbers:display.slotNumbers&&marker>=12};
 // The floor a piece of utility or the bomb is on, by its height, like the players.
 const lower=cal.levels?.find(level=>level.image)||undefined;
 const split=!!(display.splitLevels&&lower);
 const onLower=(level:string)=>split&&level===lower!.name;
 const zOf=(position?:string)=>{const z=Number(String(position||'').split(',')[2]);return Number.isFinite(z)?z:undefined};
 const levelOfZ=(z?:number)=>z===undefined||!cal.levels?'':(cal.levels.find(level=>z<level.belowZ)?.name||'');
 const nadeLevel=(id:string)=>levelOfZ(zOf(state.grenades?.[id]?.position));
 const bombLevel=levelOfZ(zOf(state.bomb?.position));
 const buyzones=display.buyzones&&cal.buyzones&&(state.round?.phase==='freezetime'||state.phase_countdowns?.phase==='freezetime')?cal.buyzones:undefined;
 const mainDots=dots.filter(dot=>!onLower(dot.level));
 const advisoryText=advisory.kind!=='none'?`${advisory.slot!==undefined?advisory.slot+' · ':''}${ADVISORY_LABEL[advisory.kind]}`:'';
 return <div className={'radar'+(cal.image?' with-image':'')+(split?' split split-'+layout:'')+(className?' '+className:'')} ref={box} style={{...pos,['--marker' as any]:marker+'px',...(background(display)?{background:background(display)}:{})}}>
  <Pane image={cal.image} dots={mainDots} grenades={grenades.filter(nade=>!onLower(nadeLevel(nade.id)))} bomb={bomb&&!onLower(bombLevel)?bomb:undefined} buyzones={buyzones}
   display={shown} moments={moments.current} now={now} nameOf={nameOf} lowerMarked={!split} className="radar-main" label={split?'UPPER':undefined}/>
  {split&&<Pane image={lower!.image} dots={dots.filter(dot=>onLower(dot.level))} grenades={grenades.filter(nade=>onLower(nadeLevel(nade.id)))} bomb={bomb&&onLower(bombLevel)?bomb:undefined}
   display={shown} moments={moments.current} now={now} nameOf={nameOf} lowerMarked={false} className="radar-lower" label={lower!.name.toUpperCase()}/>}
  {advisoryText&&<span className={'radar-advisory advisory-'+advisory.kind+(advisory.side?' '+advisory.side.toLowerCase():'')} title={advisory.name?`${advisory.name} — ${ADVISORY_LABEL[advisory.kind]}`:undefined}><b>{ADVISORY_ICON[advisory.kind]}</b>{advisoryText}</span>}
  {showLabel&&<span className="radar-label">{state.map?.name?.replace('de_','').toUpperCase()||'—'}<small>{dots.length} TRACKED{grenades.length>0?` · ${grenades.length} NADE${grenades.length===1?'':'S'}`:''}</small></span>}
 </div>;
}

/** The advisory for the operator panel: which observer slot to press, and why. */
export function ObserverCall({state}:{state:MatchState}){
 const advisory=radarAdvisory(state);
 const live=advisory.kind!=='none';
 return <div className={'observer-call'+(live?' live advisory-'+advisory.kind:'')}>
  <span className="observer-call-slot">{live&&advisory.slot!==undefined?advisory.slot:'—'}</span>
  <div><b>{live?ADVISORY_LABEL[advisory.kind]:'Nothing urgent'}</b><small>{live?`${advisory.name||'Player'}${advisory.side?' · '+advisory.side:''} — press ${advisory.slot!==undefined?advisory.slot:'their slot'} to watch`:'Defuses, plants and last-alive players show here'}</small></div>
 </div>;
}
