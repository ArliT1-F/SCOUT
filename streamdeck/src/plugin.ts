// The SCOUT Stream Deck plugin (SDK v2, Node). The Stream Deck app starts it as
//   node plugin.js -port <n> -pluginUUID <id> -registerEvent <event> -info <json>
// and talks to it over a local WebSocket. This file is that connection; what a key does is in
// ./scout.ts. Bundled into ../com.scoutcs2.broadcast.sdPlugin/bin/plugin.js by
// scripts/build-streamdeck.mjs, with the `ws` client included, so the plugin has no install step.
import WebSocket from 'ws';
import {ACTION,ScoutClient,requestFor,viewFor,type GlobalSettings,type KeySettings,type RemoteState} from './scout';

interface Key {action:string;settings:KeySettings;lastView?:string}
const POLL_MS=1000;

export function argumentsOf(argv:string[]):{port:number;uuid:string;registerEvent:string}|null {
 const value=(name:string)=>{const index=argv.indexOf(name);return index>=0?argv[index+1]:undefined};
 const port=Number(value('-port')),uuid=value('-pluginUUID'),registerEvent=value('-registerEvent');
 return Number.isInteger(port)&&uuid&&registerEvent?{port,uuid,registerEvent}:null;
}

export function startPlugin(argv:string[],client=new ScoutClient()){
 const args=argumentsOf(argv);
 if(!args) throw new Error('The Stream Deck app passes -port, -pluginUUID and -registerEvent; they are missing.');
 const socket=new WebSocket(`ws://127.0.0.1:${args.port}`);
 const keys=new Map<string,Key>();
 let global:GlobalSettings={};
 let latest:RemoteState|null=null;
 let lastError='';
 const send=(message:Record<string,unknown>)=>{if(socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(message))};
 const render=(context:string,key:Key)=>{
  const view=viewFor(key.action,key.settings,latest);
  const signature=JSON.stringify(view);
  if(signature===key.lastView) return;
  key.lastView=signature;
  send({event:'setState',context,payload:{state:view.state}});
  send({event:'setTitle',context,payload:{title:view.title,target:0}});
 };
 const renderAll=()=>{for(const [context,key] of keys) render(context,key)};
 async function poll(){
  if(!keys.size) return;
  try{latest=await client.state(global);lastError=''}
  catch(error:any){latest=null;lastError=String(error?.message||error)}
  renderAll();
 }
 const timer=setInterval(()=>void poll(),POLL_MS);
 socket.on('open',()=>{
  send({event:args.registerEvent,uuid:args.uuid});
  send({event:'getGlobalSettings',context:args.uuid});
 });
 socket.on('message',async data=>{
  let message:any;
  try{message=JSON.parse(String(data))}catch{return}
  const {event,context,action,payload}=message;
  switch(event){
   case 'didReceiveGlobalSettings':
    global=payload?.settings||{};
    void poll();
    break;
   case 'willAppear':
   case 'didReceiveSettings':
    keys.set(context,{action,settings:payload?.settings||{}});
    render(context,keys.get(context)!);
    void poll();
    break;
   case 'willDisappear':
    keys.delete(context);
    break;
   case 'keyDown': {
    const key=keys.get(context)||{action,settings:payload?.settings||{}};
    const request=requestFor(action,key.settings,latest||undefined);
    if(!request){send({event:'showAlert',context});break}
    try{await client.send(global,request);send({event:'showOk',context});await poll()}
    catch(error:any){lastError=String(error?.message||error);send({event:'showAlert',context})}
    break;
   }
   case 'sendToPlugin':
    // The settings panel's "Test connection" button: try the address and token it has now.
    if(payload?.test){
     const settings:GlobalSettings={host:payload.host,token:payload.token};
     try{const state=await client.state(settings);send({event:'sendToPropertyInspector',action,context,payload:{test:true,ok:true,scene:state.controls?.scene,lease:state.lease?.holder||null}})}
     catch(error:any){send({event:'sendToPropertyInspector',action,context,payload:{test:true,ok:false,error:String(error?.message||error)}})}
    }else if(payload?.status){
     send({event:'sendToPropertyInspector',action,context,payload:{status:true,ok:!!latest,error:lastError}});
    }
    break;
  }
 });
 socket.on('close',()=>{clearInterval(timer);process.exitCode=0});
 return {socket,keys,stop:()=>{clearInterval(timer);socket.close()}};
}

// Started by the Stream Deck app (not when a test imports this file).
if(argumentsOf(process.argv)) startPlugin(process.argv);
export {ACTION};
