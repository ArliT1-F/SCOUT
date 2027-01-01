// Updates for an installed SCOUT, from the SCOUT website's release channel.
//
// The owner publishes a release on the website (Operations → Launcher releases); the website answers
// GET /api/updates/latest with its version, download address and SHA-256. A venue host checks that
// every few hours (it sends nothing about the venue, and checking can be switched off), offers the
// update in the app, downloads the installer into the data directory and keeps it only if its SHA-256
// matches. Installing is the desktop app's job: it runs the installer silently and quits, and the
// installer starts SCOUT again (installer/scout.iss, /RELAUNCH=1), keeping the port and tokens.
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';

export const DEFAULT_UPDATE_URL='https://scoutcs2.xyz/api/updates/latest';
export const CHECK_EVERY_MS=6*60*60*1000;
/** After a check that got no answer: the website's host sleeps when idle and needs about a minute to wake. */
export const RETRY_AFTER_MS=5*60*1000;
const FIRST_CHECK_MS=15_000;
const CHECK_TIMEOUT_MS=60_000;

export interface UpdateOffer {version:string;url:string;notes:string;sha256:string|null;sizeBytes:number|null;publishedAt:number|null}
export type DownloadState='idle'|'downloading'|'ready'|'failed';
export interface UpdateView {
 current:string;autoCheck:boolean;source:string;
 checking:boolean;lastCheckedAt:number|null;error:string|null;
 latest:UpdateOffer|null;available:boolean;
 download:{state:DownloadState;received:number;total:number|null;file:string|null;error:string|null;version:string|null};
}

/** -1, 0 or 1. Numbers compare numerically; a pre-release (1.2.0-beta.1) is older than its release. */
export function compareVersions(a:string,b:string):number {
 const split=(value:string)=>{const [core,pre]=value.trim().replace(/^v/,'').split(/-(.*)/s);return {core:core.split('.').map(part=>Number.parseInt(part,10)||0),pre:pre||''}};
 const left=split(a),right=split(b);
 for(let index=0;index<Math.max(left.core.length,right.core.length,3);index++){
  const difference=(left.core[index]||0)-(right.core[index]||0);
  if(difference) return difference>0?1:-1;
 }
 if(left.pre===right.pre) return 0;
 if(!left.pre) return 1;
 if(!right.pre) return -1;
 return left.pre.localeCompare(right.pre,undefined,{numeric:true})>0?1:-1;
}

/** Reads the website's answer defensively: anything not shaped like a release is no offer at all. */
export function parseOffer(body:unknown,base:string):UpdateOffer|null {
 const value=(body&&typeof body==='object'?(body as any).release??body:null) as any;
 if(!value||typeof value.version!=='string'||!/^[0-9]+\.[0-9]+\.[0-9]+/.test(value.version)||typeof value.url!=='string') return null;
 let url:string;
 try{url=new URL(value.url,base).toString()}catch{return null}
 if(!/^https?:/.test(url)) return null;
 const sha256=typeof value.sha256==='string'&&/^[0-9a-f]{64}$/i.test(value.sha256)?value.sha256.toLowerCase():null;
 return {version:value.version.replace(/^v/,''),url,notes:String(value.notes||'').slice(0,400),sha256,sizeBytes:Number.isFinite(value.sizeBytes)?value.sizeBytes:null,publishedAt:Number.isFinite(value.publishedAt)?value.publishedAt:null};
}

export class UpdateManager {
 private autoCheck=true;
 private checking=false;
 private lastCheckedAt:number|null=null;
 private error:string|null=null;
 private latest:UpdateOffer|null=null;
 private download:UpdateView['download']={state:'idle',received:0,total:null,file:null,error:null,version:null};
 private timer?:ReturnType<typeof setTimeout>;
 private run=0;
 constructor(private readonly options:{current:string;source:string;dir:string;settingsFile:string;fetch?:typeof fetch;now?:()=>number;changed?:()=>void;firstCheckMs?:number;retryMs?:number}){}

 async load(){
  try{const saved=JSON.parse(await readFile(this.options.settingsFile,'utf8'));if(typeof saved?.autoCheck==='boolean') this.autoCheck=saved.autoCheck}
  catch(error:any){if(error?.code!=='ENOENT') console.warn(`[updates] ${this.options.settingsFile} unreadable: ${error?.message}`)}
  return this;
 }
 view():UpdateView {
  return {current:this.options.current,autoCheck:this.autoCheck,source:this.options.source,checking:this.checking,lastCheckedAt:this.lastCheckedAt,error:this.error,
   latest:this.latest,available:!!this.latest&&compareVersions(this.latest.version,this.options.current)>0,download:{...this.download}};
 }
 /** Checks shortly after starting, then every few hours (sooner after a failed check) while automatic checking is on. */
 start(){
  this.stop();
  if(!this.autoCheck) return;
  this.schedule(this.options.firstCheckMs??FIRST_CHECK_MS,this.run);
 }
 private schedule(delay:number,run:number){
  this.timer=setTimeout(async()=>{
   await this.check().catch(()=>{});
   // stop() or a restart while the check was running owns the schedule now.
   if(run===this.run) this.schedule(this.error?this.options.retryMs??RETRY_AFTER_MS:CHECK_EVERY_MS,run);
  },delay);
  this.timer.unref?.();
 }
 stop(){this.run++;if(this.timer) clearTimeout(this.timer);this.timer=undefined}
 async setAutoCheck(on:boolean){
  this.autoCheck=on;
  await mkdir(path.dirname(this.options.settingsFile),{recursive:true});
  await writeFile(this.options.settingsFile,JSON.stringify({autoCheck:on},null,1)+'\n');
  on?this.start():this.stop();
  this.options.changed?.();
 }
 async check():Promise<UpdateView> {
  if(this.checking) return this.view();
  this.checking=true;this.options.changed?.();
  try{
   const response=await (this.options.fetch||fetch)(this.options.source,{headers:{Accept:'application/json','User-Agent':`SCOUT/${this.options.current}`},signal:AbortSignal.timeout(CHECK_TIMEOUT_MS)});
   if(response.status===404){this.latest=null;this.error=null;return this.view()}
   if(!response.ok) throw new Error(`the update server answered ${response.status}`);
   this.latest=parseOffer(await response.json(),this.options.source);
   this.error=null;
  }catch(error:any){
   this.error=error?.name==='TimeoutError'?'The update server did not answer in time.':`Could not check for updates: ${error?.message||error}`;
  }finally{
   this.checking=false;this.lastCheckedAt=(this.options.now||Date.now)();this.options.changed?.();
  }
  return this.view();
 }
 /** Downloads the offered installer and keeps it only if its SHA-256 matches the release's. */
 async fetchInstaller():Promise<UpdateView> {
  const offer=this.latest;
  if(!offer||compareVersions(offer.version,this.options.current)<=0) throw new Error('There is no newer version to download.');
  if(!offer.sha256) throw new Error('This release has no SHA-256, so it cannot be verified. Download it from the website instead.');
  if(this.download.state==='downloading') return this.view();
  const file=path.join(this.options.dir,`SCOUT-Setup-${offer.version.replace(/[^0-9A-Za-z.-]/g,'')}.exe`);
  if(this.download.state==='ready'&&this.download.file===file) return this.view();
  await mkdir(this.options.dir,{recursive:true});
  const partial=file+'.part';
  this.download={state:'downloading',received:0,total:offer.sizeBytes,file:null,error:null,version:offer.version};
  this.options.changed?.();
  try{
   const response=await (this.options.fetch||fetch)(offer.url,{headers:{'User-Agent':`SCOUT/${this.options.current}`},signal:AbortSignal.timeout(15*60_000)});
   if(!response.ok||!response.body) throw new Error(`the download answered ${response.status}`);
   const total=Number(response.headers.get('content-length'));
   if(Number.isFinite(total)&&total>0) this.download.total=total;
   const hash=createHash('sha256');
   let lastNotice=0;
   const meter=new Transform({transform:(chunk,_encoding,done)=>{
    hash.update(chunk);this.download.received+=chunk.length;
    const now=Date.now();if(now-lastNotice>500){lastNotice=now;this.options.changed?.()}
    done(null,chunk);
   }});
   await pipeline(Readable.fromWeb(response.body as any),meter,createWriteStream(partial));
   const digest=hash.digest('hex');
   if(digest!==offer.sha256) throw new Error(`the downloaded file does not match the release's SHA-256 (got ${digest.slice(0,12)}…), so it was deleted`);
   await rename(partial,file);
   this.download={...this.download,state:'ready',file};
  }catch(error:any){
   await rm(partial,{force:true}).catch(()=>{});
   this.download={...this.download,state:'failed',error:String(error?.message||error)};
  }
  this.options.changed?.();
  return this.view();
 }
 /** The verified installer ready to run, if there is one. */
 async readyInstaller():Promise<string|null> {
  if(this.download.state!=='ready'||!this.download.file) return null;
  try{await stat(this.download.file);return this.download.file}catch{return null}
 }
}
