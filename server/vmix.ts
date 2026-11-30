import {z} from 'zod';
import {SCENE_IDS,type SceneId} from './controls.js';
// Optional vMix integration, the vMix counterpart of server/obs.ts. vMix has a Web API built in
// (Settings → Web Controller, port 8088 by default): GET /api returns the whole state as XML, and
// GET /api?Function=… runs a function. SCOUT uses three of them:
//   * switching a SCOUT scene cuts (or fades) vMix to the input mapped to it,
//   * "Refresh overlay" reloads the browser input that shows /obs or /game,
//   * the state read is what the panel shows: connected, version, inputs, what is on program.
// Like OBS's, the Web Controller password is never stored: VMIX_USER / VMIX_PASSWORD come from the
// environment, and the panel only learns whether they are set.

export const VMIX_DEFAULT_URL='http://127.0.0.1:8088';
export function isVmixUrl(value:string):boolean {
 try{
  const url=new URL(value);
  return (url.protocol==='http:'||url.protocol==='https:')&&!!url.hostname&&!url.username&&!url.password&&(url.pathname==='/'||url.pathname==='');
 }catch{return false}
}
export const VMIX_TRANSITIONS=['CutDirect','Fade','Merge','Stinger1','Stinger2'] as const;
export type VmixTransition=typeof VMIX_TRANSITIONS[number];
const inputRef=z.string().trim().max(200).optional().default('');
const sceneMapShape=Object.fromEntries(SCENE_IDS.map(id=>[id,inputRef])) as Record<SceneId,typeof inputRef>;
const emptyMap=():Record<SceneId,string>=>Object.fromEntries(SCENE_IDS.map(id=>[id,''])) as Record<SceneId,string>;
export const vmixConfigSchema=z.object({
 enabled:z.boolean().optional().default(false),
 url:z.string().trim().max(200).refine(isVmixUrl,'must be an http:// address of the vMix Web Controller, without credentials').optional().default(VMIX_DEFAULT_URL),
 // off: connect and show status only. scout: switching a SCOUT scene switches vMix.
 sync:z.enum(['off','scout']).optional().default('scout'),
 transition:z.enum(VMIX_TRANSITIONS).optional().default('CutDirect'),
 duration:z.number().int().min(0).max(10000).optional().default(500),
 // A vMix input by its title, number or key, per SCOUT scene. Empty = leave vMix alone for that scene.
 sceneMap:z.object(sceneMapShape).strip().optional().default(()=>emptyMap()),
 // The browser input showing SCOUT's overlay, for "Refresh overlay". Empty = every browser input whose
 // title points at /obs or /game.
 browserInput:z.string().trim().max(200).optional().default(''),
}).strip();
export type VmixConfig=z.infer<typeof vmixConfigSchema>;

export interface VmixInput {number:string;key:string;title:string;type:string}
export interface VmixState {version?:string;edition?:string;inputs:VmixInput[];active?:string;preview?:string}
export type VmixConnection='disabled'|'connecting'|'connected'|'error';
export interface VmixStatus {
 state:VmixConnection;message:string;url:string;passwordSet:boolean;
 version?:string;edition?:string;inputs:VmixInput[];program?:string;preview?:string;
 lastSwitch?:{input:string;at:number;ok:boolean;error?:string};
}
export const idleVmixStatus=(url=VMIX_DEFAULT_URL):VmixStatus=>({state:'disabled',message:'vMix integration is off',url,passwordSet:false,inputs:[]});

const decode=(value:string)=>value.replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const attribute=(tag:string,name:string)=>{const match=new RegExp(`\\s${name}="([^"]*)"`,'i').exec(tag);return match?decode(match[1]):undefined};
const element=(xml:string,name:string)=>{const match=new RegExp(`<${name}>([^<]*)</${name}>`,'i').exec(xml);return match?decode(match[1]).trim():undefined};
/** vMix's /api XML, read without an XML library: the version, the inputs and what is on program/preview. */
export function parseVmixXml(xml:string):VmixState|undefined {
 if(typeof xml!=='string'||!/<vmix>/i.test(xml)) return undefined;
 const inputsBlock=/<inputs>([\s\S]*?)<\/inputs>/i.exec(xml)?.[1]||'';
 const inputs:VmixInput[]=[];
 for(const match of inputsBlock.matchAll(/<input\b([^>]*)>/gi)){
  const tag=match[1];
  const number=attribute(tag,'number'),key=attribute(tag,'key');
  if(!number) continue;
  inputs.push({number,key:key||'',title:attribute(tag,'title')||attribute(tag,'shortTitle')||'',type:attribute(tag,'type')||''});
 }
 return {version:element(xml,'version'),edition:element(xml,'edition'),inputs,active:element(xml,'active'),preview:element(xml,'preview')};
}
/** The input a reference names: its number, its key, or its title (case-insensitive). */
export function findInput(state:Pick<VmixState,'inputs'>,ref:string):VmixInput|undefined {
 const wanted=ref.trim();
 if(!wanted) return undefined;
 return state.inputs.find(input=>input.number===wanted)||state.inputs.find(input=>input.key===wanted)
  ||state.inputs.find(input=>input.title.toLowerCase()===wanted.toLowerCase());
}
export type VmixSkip='sync-off'|'unmapped'|'unknown-input'|'already-there';
/** A SCOUT scene changed: which vMix input (if any) goes to program. Never guesses an input. */
export function planScoutToVmix(config:Pick<VmixConfig,'sync'|'sceneMap'>,scene:SceneId,state:VmixState):{input?:VmixInput;skip?:VmixSkip} {
 if(config.sync==='off') return {skip:'sync-off'};
 const ref=config.sceneMap?.[scene]?.trim();
 if(!ref) return {skip:'unmapped'};
 const input=findInput(state,ref);
 if(!input) return {skip:'unknown-input'};
 if(state.active===input.number) return {skip:'already-there'};
 return {input};
}
/** The browser inputs showing SCOUT: the one named in the settings, else any browser input whose title is an overlay URL. */
export function overlayInputs(config:Pick<VmixConfig,'browserInput'>,state:VmixState):VmixInput[] {
 if(config.browserInput.trim()){const named=findInput(state,config.browserInput);return named?[named]:[]}
 return state.inputs.filter(input=>/browser/i.test(input.type)&&/\/(obs|game)(\b|\/|\?|$)/i.test(input.title));
}
/** The GET path for one vMix function call. */
export function functionPath(name:string,params:Record<string,string|number|undefined>={}):string {
 const query=new URLSearchParams({Function:name});
 for(const [key,value] of Object.entries(params)) if(value!==undefined&&value!=='') query.set(key,String(value));
 return '/api/?'+query.toString();
}

export interface VmixBridgeOptions {
 fetch?:typeof fetch;
 credentials?:()=>{user?:string;password?:string};
 pollMs?:number;
 timeoutMs?:number;
 changed?:()=>void;
}
export class VmixBridge {
 private config?:VmixConfig;
 private state:VmixConnection='disabled';
 private message='vMix integration is off';
 private info:VmixState={inputs:[]};
 private lastSwitch?:VmixStatus['lastSwitch'];
 private timer?:ReturnType<typeof setTimeout>;
 private generation=0;
 constructor(private readonly options:VmixBridgeOptions={}){}

 configure(config:VmixConfig){
  this.config=config;
  this.generation++;
  if(this.timer) clearTimeout(this.timer);
  if(!config.enabled){this.info={inputs:[]};this.set('disabled','vMix integration is off');return}
  this.set('connecting',`Connecting to vMix at ${config.url}…`);
  void this.poll(this.generation);
 }
 close(){this.generation++;if(this.timer) clearTimeout(this.timer)}
 status():VmixStatus {
  const credentials=this.options.credentials?.()||{};
  return {...idleVmixStatus(this.config?.url),state:this.state,message:this.message,passwordSet:!!credentials.password,
   version:this.info.version,edition:this.info.edition,inputs:[...this.info.inputs],program:this.info.active,preview:this.info.preview,lastSwitch:this.lastSwitch};
 }
 private set(state:VmixConnection,message:string){
  const changed=state!==this.state||message!==this.message;
  this.state=state;this.message=message;
  if(changed) this.options.changed?.();
 }
 private async request(path:string):Promise<string> {
  if(!this.config) throw new Error('vMix is not configured');
  const headers:Record<string,string>={};
  const {user,password}=this.options.credentials?.()||{};
  if(password) headers.Authorization='Basic '+Buffer.from(`${user||'admin'}:${password}`).toString('base64');
  const response=await (this.options.fetch||fetch)(this.config.url.replace(/\/+$/,'')+path,{headers,signal:AbortSignal.timeout(this.options.timeoutMs??3000)});
  if(response.status===401) throw new Error('vMix asked for a password: set VMIX_PASSWORD (and VMIX_USER) to the Web Controller login');
  if(!response.ok) throw new Error(`vMix answered ${response.status}`);
  return response.text();
 }
 private async poll(generation:number){
  if(generation!==this.generation||!this.config?.enabled) return;
  try{
   const parsed=parseVmixXml(await this.request('/api'));
   if(generation!==this.generation) return;
   if(!parsed) throw new Error('that address answered, but not like vMix (no <vmix> state)');
   const before=JSON.stringify(this.info);
   this.info=parsed;
   this.set('connected',`Connected to vMix ${parsed.version||''}${parsed.edition?` (${parsed.edition})`:''}`.trim());
   if(JSON.stringify(parsed)!==before) this.options.changed?.();
  }catch(error:any){
   if(generation!==this.generation) return;
   this.set('error',error?.name==='TimeoutError'||error?.name==='AbortError'?`vMix did not answer at ${this.config.url}. Is vMix running with the Web Controller on?`:String(error?.message||error));
  }
  if(generation===this.generation) this.timer=setTimeout(()=>void this.poll(generation),this.options.pollMs??3000);
 }
 /** Put an input on program with the configured transition. */
 async switchTo(ref:string):Promise<VmixInput> {
  const input=findInput(this.info,ref);
  if(!input) throw new Error(`vMix has no input called “${ref}”`);
  const transition=this.config?.transition||'CutDirect';
  try{
   await this.request(functionPath(transition,{Input:input.key||input.number,...(transition==='CutDirect'?{}:{Duration:this.config?.duration??500})}));
   this.info={...this.info,active:input.number};
   this.lastSwitch={input:input.title||input.number,at:Date.now(),ok:true};
   this.options.changed?.();
   return input;
  }catch(error:any){
   this.lastSwitch={input:input.title||input.number,at:Date.now(),ok:false,error:String(error?.message||error)};
   this.options.changed?.();
   throw error;
  }
 }
 /** Fire and forget from a scene change: vMix being slow or absent never delays SCOUT. */
 async onScoutScene(scene:SceneId):Promise<void> {
  if(!this.config?.enabled||this.state!=='connected') return;
  const plan=planScoutToVmix(this.config,scene,this.info);
  if(!plan.input) return;
  try{await this.switchTo(plan.input.key||plan.input.number)}catch(error:any){console.warn(`[vmix] could not switch to ${plan.input.title}: ${error?.message||error}`)}
 }
 /** Reload SCOUT's browser input(s) in vMix. Returns their titles. */
 async refreshOverlay():Promise<string[]> {
  if(!this.config?.enabled) throw new Error('vMix integration is off');
  const inputs=overlayInputs(this.config,this.info);
  if(!inputs.length) throw new Error('No browser input showing /obs or /game was found. Name it under Overlay input.');
  for(const input of inputs) await this.request(functionPath('BrowserReload',{Input:input.key||input.number}));
  return inputs.map(input=>input.title||input.number);
 }
}
