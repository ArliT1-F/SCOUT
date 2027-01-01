import React,{useEffect,useState} from 'react';
import {configSides} from '../server/sides';
import {defaultControls} from '../server/controls';
import {useFeed} from './feed';
import {Hud} from './hud';
import {calibrationFor} from './radar';
import {RadarPanel} from './radar-view';
// What goes on air: /obs and /game (the overlay) and /radar. This file must not import the panel or the
// website. Everything an output can show is downloaded before it first draws, so a host that restarts
// or updates mid-match never leaves OBS waiting for a file.
export function OutputPage({radarOnly,showChecker}:{radarOnly:boolean;showChecker:boolean}){
 const {data,connected}=useFeed();
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),100);return()=>clearInterval(id)},[]);
 // lastSeen is the host's clock; compare it with the host's time, not this browser's.
 const hostNow=now+(data?.clockSkew||0);const signal=connected&&!!data?.lastSeen&&(hostNow-data.lastSeen<5000);
 if(radarOnly)return <RadarOutput state={signal?data?.state||{}:{}} radars={data?.radars} sides={data?.sides} config={data?.config} now={now} connected={connected} signal={signal}/>;
 return <Output showChecker={showChecker} state={data?.state||{}} controls={data?.controls||defaultControls} config={data?.config} sides={data?.sides} resolvedSeries={data?.series} radars={data?.radars} layout={data?.layout} overlay={data?.overlay} lastSeen={data?.lastSeen} now={now} clockSkew={data?.clockSkew||0} signal={signal} events={{kills:data?.events?.kills||[],rounds:data?.events?.rounds||[]}} highlights={data?.highlights} skins={data?.skins}/>;
}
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
function Output({showChecker,...props}:React.ComponentProps<typeof Hud>&{showChecker:boolean}){const [scale,setScale]=useState(Math.min(innerWidth/1920,innerHeight/1080));useEffect(()=>{document.documentElement.classList.add('output-root');document.body.classList.add('output-body');const resize=()=>setScale(Math.min(innerWidth/1920,innerHeight/1080));addEventListener('resize',resize);return()=>removeEventListener('resize',resize)},[]);return <>{showChecker&&<div className="checker-backdrop" aria-hidden="true"/>}<div className="output-canvas" style={{transform:`translate(-50%,-50%) scale(${scale})`}}><Hud {...props}/></div></>}
