import {useEffect,useState} from 'react';
// Only the first snapshot of a connection says which session it has. During a match the next snapshot can
// arrive before the page has drawn the first, and would take the session with it: the panel then sat on
// "Connecting…" with its controls locked. Later snapshots therefore carry it along.
export const withSession=(previous:any,message:any)=>message&&!message.session&&previous?.session?{...message,session:previous.session}:message;
// The host's live feed, shared by the panel and the outputs. Public pages never mount it.
export function useFeed(){const [data,setData]=useState<any>(null),[connected,setConnected]=useState(false);useEffect(()=>{let ws:WebSocket;let retry:ReturnType<typeof setTimeout>;let stopped=false;function connect(){ws=new WebSocket(`${location.protocol==='https:'?'wss:':'ws:'}//${location.host}/ws`);ws.onopen=()=>setConnected(true);ws.onmessage=e=>{try{const message=JSON.parse(e.data);
 // Host time minus this browser's time when the snapshot arrived. Scenes that count toward a host-clock
 // instant (the break timer) apply it, so a browser whose clock is off still agrees with the operator.
 if(message&&typeof message.serverTime==='number') message.clockSkew=message.serverTime-Date.now();setData((previous:any)=>withSession(previous,message))}catch{}};ws.onclose=()=>{setConnected(false);if(!stopped)retry=setTimeout(connect,1500)}}connect();return()=>{stopped=true;clearTimeout(retry);ws?.close()}},[]);return {data,connected}}
