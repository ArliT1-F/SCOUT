// What the SCOUT Stream Deck plugin does with a key, free of the Stream Deck connection so it can be
// tested anywhere: which request a key press sends to the SCOUT host, and how a key looks for the
// host's current state. The host side is the token-authenticated remote API Companion also uses
// (docs/COMPANION.md): GET /api/remote/state and POST /api/remote/action, with a Producer token.

export const PLUGIN_UUID='com.scoutcs2.broadcast';
export const ACTION={
 scene:`${PLUGIN_UUID}.scene`,
 toggle:`${PLUGIN_UUID}.toggle`,
 overlay:`${PLUGIN_UUID}.overlay`,
 radarWindow:`${PLUGIN_UUID}.radarwindow`,
 breakTimer:`${PLUGIN_UUID}.break`,
 control:`${PLUGIN_UUID}.control`,
} as const;
export type ActionUuid=typeof ACTION[keyof typeof ACTION];

export const SCENES:Record<string,string>={live:'Live',matchup:'Matchup',lineups:'Lineups',veto:'Maps',bracket:'Bracket',winner:'Winner',break:'Break',recap:'Recap',stats:'Stats'};
export const TOGGLES:Record<string,string>={radar:'Radar',killfeed:'Killfeed',lowerThird:'Lower third',economy:'Economy',winProbability:'Win %',roundHistory:'Rounds',callouts:'Callouts',techPause:'Tech pause',swapped:'Swap sides'};

/** Shared by every key: where the SCOUT host is, and the Producer token it accepts. */
export interface GlobalSettings {host?:string;token?:string}
/** One key's own choice: which scene, which switch, how many minutes of break. */
export interface KeySettings {scene?:string;control?:string;minutes?:number}

export interface RemoteState {
 controls:Record<string,unknown>&{scene?:string;breakEndsAt?:number|null};
 lease?:{holder?:string|null;mine?:boolean};
 canControl?:boolean;
 shell?:{overlay?:boolean;radarWindow?:boolean;connected?:boolean};
}

/** `http://127.0.0.1:8080` from whatever was typed: a bare host, a port, a trailing slash or a path. */
export function normalizeHost(value?:string):string|null {
 const raw=String(value||'').trim();
 if(!raw) return 'http://127.0.0.1:8080';
 try{
  const url=new URL(/^https?:\/\//i.test(raw)?raw:`http://${raw}`);
  if(url.username||url.password) return null;
  return `${url.protocol}//${url.host}`;
 }catch{return null}
}

/** The remote action a key press sends, or null when the key is not set up yet. */
export function requestFor(action:string,settings:KeySettings,state?:RemoteState):{path:string;method:'POST';body:Record<string,unknown>}|null {
 const act=(body:Record<string,unknown>)=>({path:'/api/remote/action',method:'POST' as const,body});
 switch(action){
  case ACTION.scene: return settings.scene&&settings.scene in SCENES?act({action:`scene:${settings.scene}`}):null;
  case ACTION.toggle: return settings.control&&settings.control in TOGGLES?act({action:`toggle:${settings.control}`}):null;
  case ACTION.overlay: return act({action:'desktop:overlay'});
  case ACTION.radarWindow: return act({action:'desktop:radar'});
  case ACTION.breakTimer: {
   // A running break stops; otherwise one starts with the key's minutes.
   const running=state?.controls?.scene==='break'&&!!state.controls.breakEndsAt;
   return running?act({action:'break.stop'}):act({action:'break.start',minutes:Math.max(1,Math.min(600,Math.round(Number(settings.minutes)||5)))});
  }
  case ACTION.control: return {path:'/api/lease',method:'POST',body:{force:false}};
  default: return null;
 }
}

/** How a key looks: state 1 is "on / on air", and the title says what it does. */
export function viewFor(action:string,settings:KeySettings,state:RemoteState|null,now=Date.now()):{state:0|1;title:string} {
 if(!state) return {state:0,title:'OFFLINE'};
 const controls=state.controls||{};
 switch(action){
  case ACTION.scene: {
   const scene=settings.scene||'';
   return {state:controls.scene===scene?1:0,title:SCENES[scene]||'Pick a\nscene'};
  }
  case ACTION.toggle: {
   const key=settings.control||'';
   return {state:controls[key]===true?1:0,title:TOGGLES[key]||'Pick a\nswitch'};
  }
  case ACTION.overlay: return {state:state.shell?.overlay?1:0,title:state.shell?.connected===false?'Overlay\n(app off)':state.shell?.overlay?'Overlay\nON':'Overlay\nOFF'};
  case ACTION.radarWindow: return {state:state.shell?.radarWindow?1:0,title:state.shell?.radarWindow?'Radar\nON':'Radar\nOFF'};
  case ACTION.breakTimer: {
   const ends=Number(controls.breakEndsAt);
   if(controls.scene==='break'&&Number.isFinite(ends)&&ends>now){const left=Math.ceil((ends-now)/1000);return {state:1,title:`${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`}}
   return {state:0,title:`Break\n${Math.max(1,Math.round(Number(settings.minutes)||5))} min`};
  }
  case ACTION.control: {
   const lease=state.lease;
   return {state:lease?.mine?1:0,title:lease?.mine?'In\ncontrol':lease?.holder?`${String(lease.holder).slice(0,8)}\nhas it`:'Take\ncontrol'};
  }
  default: return {state:0,title:''};
 }
}

/** The two calls to the host, with the token as a header (never in a URL). */
export class ScoutClient {
 constructor(private readonly fetchImpl:typeof fetch=fetch){}
 private headers(settings:GlobalSettings){
  const headers:Record<string,string>={Accept:'application/json'};
  if(settings.token) headers['X-Scout-Token']=settings.token.trim();
  return headers;
 }
 async state(settings:GlobalSettings):Promise<RemoteState> {
  const host=normalizeHost(settings.host);
  if(!host) throw new Error('The SCOUT address is not valid.');
  const response=await this.fetchImpl(host+'/api/remote/state',{headers:this.headers(settings),signal:AbortSignal.timeout(2500)});
  if(response.status===401||response.status===403) throw new Error('SCOUT refused the token. Issue a Producer token in Operators & audit and paste it here.');
  if(!response.ok) throw new Error(`SCOUT answered ${response.status}`);
  return await response.json() as RemoteState;
 }
 async send(settings:GlobalSettings,request:NonNullable<ReturnType<typeof requestFor>>):Promise<void> {
  const host=normalizeHost(settings.host);
  if(!host) throw new Error('The SCOUT address is not valid.');
  const response=await this.fetchImpl(host+request.path,{method:request.method,headers:{...this.headers(settings),'Content-Type':'application/json'},body:JSON.stringify(request.body),signal:AbortSignal.timeout(4000)});
  if(!response.ok){
   const body=await response.json().catch(()=>({})) as {error?:string};
   throw new Error(body.error||`SCOUT answered ${response.status}`);
  }
 }
}
