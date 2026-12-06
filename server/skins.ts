import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {SKIN_CATALOG} from './skin-catalog.js';
import type {MatchState} from './state.js';

// The "most valuable skin" layer. CS2 GSI names the paint kit on every weapon a player holds
// ({name:'weapon_awp', paintkit:'cu_medieval_dragon_awp'}), so the host can see which skins are in a
// match; the price comes from the Steam Community Market. Steam rate-limits that endpoint hard, so
// prices are looked up at two moments per map only: when the match goes live and when the second
// half starts. Each lookup prices the skins seen since the last one (warmup buys count), knives and
// Covert skins first, and the answers are cached on disk so the same knife is not asked for again
// in the next match. GSI does not carry wear, float, StatTrak, stickers or gloves, so the value is
// the typical market price of that skin across its wears: an estimate, not an appraisal.

export interface SkinItem {key:string;name:string;weapon:string;skin:string|null;phase?:string;rank:number}
export interface SkinHolder {steamid:string;name:string;team?:'CT'|'T'}
export interface SkinPrice {usd:number;icon?:string;at:number}
export interface TopSkin {item:SkinItem;holder:SkinHolder;usd:number;icon?:string}
export type LookupKind='start'|'second-half';
export interface LookupRecord {kind:LookupKind;at:number;requested:number;priced:number;error?:string}
export interface SkinView {map:string|null;best:TopSkin|null;seen:number;priced:number;busy:boolean;lookups:LookupRecord[];currency:'USD'}

const WEARS=/ \((?:Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/;
const ICON_BASE='https://community.akamai.steamstatic.com/economy/image/';

export function identifySkin(weapon:{name?:unknown;paintkit?:unknown}|undefined):SkinItem|null {
 if(!weapon||typeof weapon.name!=='string'||typeof weapon.paintkit!=='string')return null;
 const key=`${weapon.name}|${weapon.paintkit}`;
 const entry=SKIN_CATALOG[key];
 if(!entry)return null; // no skin ("default" on a gun), the stock knife, or a paint kit newer than the catalogue
 const [name,rank,phase]=entry;
 const [weaponName,skin]=name.replace(/^★\s*/,'').split(' | ');
 return {key,name,weapon:weaponName,skin:skin??null,...(phase?{phase}:{}),rank};
}

const baseName=(hashName:string)=>hashName.replace(/^★\s*/,'').replace(/^(?:StatTrak™|Souvenir)\s+/,'').replace(WEARS,'');
const plain=(hashName:string)=>!/^(?:★\s*)?(?:StatTrak™|Souvenir)\s/.test(hashName);

export function marketSearchUrl(name:string):string {
 const query=name.replace(/^★\s*/,'');
 return 'https://steamcommunity.com/market/search/render/?appid=730&norender=1&count=50&search_descriptions=0&sort_column=name&sort_dir=asc&currency=1&l=english&query='+encodeURIComponent(query);
}

// One Steam Market search returns every wear and the StatTrak and Souvenir versions of a skin. The
// estimate is the median of the plain (not StatTrak or Souvenir) wears' cheapest listings, so a
// Battle-Scarred and a Factory New copy both pull on it; StatTrak prices are used only when no
// plain version is listed.
export function priceFromSearch(name:string,body:any):{usd:number;icon?:string}|null {
 const wanted=baseName(name);
 const results=Array.isArray(body?.results)?body.results:[];
 const matches=results.filter((row:any)=>typeof row?.hash_name==='string'&&baseName(row.hash_name)===wanted&&Number(row.sell_price)>0&&Number(row.sell_listings)>0);
 if(!matches.length)return null;
 const pool=matches.some((row:any)=>plain(row.hash_name))?matches.filter((row:any)=>plain(row.hash_name)):matches;
 const cents=pool.map((row:any)=>Number(row.sell_price)).sort((a:number,b:number)=>a-b);
 const middle=Math.floor(cents.length/2);
 const median=cents.length%2?cents[middle]:(cents[middle-1]+cents[middle])/2;
 const iconId=pool.map((row:any)=>row.asset_description?.icon_url).find((value:unknown)=>typeof value==='string'&&/^[\w-]{20,600}$/.test(value));
 return {usd:Math.round(median)/100,...(iconId?{icon:`${ICON_BASE}${iconId}/360fx360f`}:{})};
}

export interface SkinTrackerOptions {
 fetch?:typeof fetch;
 cacheFile?:string;
 mr?:()=>number;
 now?:()=>number;
 delayMs?:number;
 maxPerLookup?:number;
 ttlMs?:number;
 onChange?:()=>void;
 log?:(message:string)=>void;
}

export class SkinTracker {
 private map:string|null=null;
 private lastRound=-1;
 private holdings=new Map<string,{item:SkinItem;holder:SkinHolder}>();
 private done=new Set<LookupKind>();
 private prices=new Map<string,SkinPrice>();
 private records:LookupRecord[]=[];
 private queue:Promise<void>=Promise.resolve();
 private running=0;
 private readonly fetcher:typeof fetch;
 private readonly now:()=>number;
 constructor(private options:SkinTrackerOptions={}){
  this.fetcher=options.fetch||fetch;
  this.now=options.now||Date.now;
 }
 async load(){
  if(!this.options.cacheFile)return;
  try{
   const saved=JSON.parse(await readFile(this.options.cacheFile,'utf8'));
   for(const [name,value] of Object.entries<any>(saved?.prices||{}))
    if(typeof value?.usd==='number'&&value.usd>0&&typeof value.at==='number')this.prices.set(name,{usd:value.usd,at:value.at,...(typeof value.icon==='string'&&value.icon.startsWith(ICON_BASE)?{icon:value.icon}:{})});
  }catch{}
 }
 // Called for every accepted GSI packet. Returns the lookup it started, if any.
 observe(state:MatchState):LookupKind|null {
  const map=state.map?.name;
  if(!map)return null;
  const round=Number(state.map?.round)||0;
  // A new map, or the same map restarted (the round count went backwards), is a new match.
  if(map!==this.map||round<this.lastRound)this.startMatch(map);
  this.lastRound=round;
  for(const [steamid,player] of Object.entries(state.allplayers||{})){
   if(player?.team!=='CT'&&player?.team!=='T')continue;
   for(const weapon of Object.values(player.weapons||{})){
    const item=identifySkin(weapon as any);
    if(item)this.holdings.set(`${steamid}|${item.key}`,{item,holder:{steamid,name:String(player.name||steamid),team:player.team}});
   }
  }
  if(state.map?.phase!=='live')return null;
  const mr=Math.max(1,this.options.mr?.()||12);
  // Joining after halftime folds both lookups into one: there is no first half left to wait for.
  if(round>=mr&&!this.done.has('second-half')){this.done.add('start');this.done.add('second-half');void this.lookup('second-half');return 'second-half'}
  if(!this.done.has('start')){this.done.add('start');void this.lookup('start');return 'start'}
  return null;
 }
 reset(){this.startMatch(null)}
 private startMatch(map:string|null){this.map=map;this.lastRound=-1;this.holdings.clear();this.done.clear()}
 // Runs after any lookup already in flight, so two lookups never hit Steam at the same time.
 lookup(kind:LookupKind):Promise<void>{
  this.running++;
  this.queue=this.queue.then(()=>this.price(kind)).catch(error=>this.options.log?.(`[skins] price lookup failed: ${error?.message||error}`)).finally(()=>{this.running--;this.options.onChange?.()});
  return this.queue;
 }
 // Settles once every queued lookup has finished. For tests and for an orderly shutdown.
 idle():Promise<void>{return this.queue}
 private fresh(name:string){const price=this.prices.get(name);return !!price&&this.now()-price.at<(this.options.ttlMs??12*3600_000)}
 private async price(kind:LookupKind){
  const wanted=new Map<string,SkinItem>();
  for(const {item} of this.holdings.values())if(!this.fresh(item.name)&&!wanted.has(item.name))wanted.set(item.name,item);
  const batch=[...wanted.values()].sort((a,b)=>b.rank-a.rank||a.name.localeCompare(b.name)).slice(0,this.options.maxPerLookup??24);
  const record:LookupRecord={kind,at:this.now(),requested:batch.length,priced:0};
  this.records=[...this.records,record].slice(-4);
  for(const [index,item] of batch.entries()){
   if(index&&this.options.delayMs!==0)await new Promise(resolve=>setTimeout(resolve,this.options.delayMs??2500));
   let response:Response;
   try{response=await this.fetcher(marketSearchUrl(item.name),{headers:{Accept:'application/json'},signal:AbortSignal.timeout(10_000)})}
   catch(error:any){record.error=`Steam Market unreachable: ${error?.message||error}`;break}
   if(response.status===429){record.error='Steam Market rate-limited the lookup; the rest waits for the next one.';break}
   if(!response.ok){record.error=`Steam Market answered ${response.status}`;continue}
   const found=priceFromSearch(item.name,await response.json().catch(()=>null));
   if(!found)continue;
   this.prices.set(item.name,{...found,at:this.now()});
   record.priced++;
   this.options.onChange?.();
  }
  if(record.error)this.options.log?.(`[skins] ${kind} lookup: ${record.error}`);
  this.options.log?.(`[skins] ${kind} lookup priced ${record.priced} of ${record.requested} skin${record.requested===1?'':'s'}`);
  await this.save();
 }
 private async save(){
  const file=this.options.cacheFile;
  if(!file)return;
  // Older than a week is not worth keeping: a later lookup asks again anyway.
  const cutoff=this.now()-7*24*3600_000;
  const prices=Object.fromEntries([...this.prices].filter(([,price])=>price.at>cutoff));
  try{await mkdir(path.dirname(file),{recursive:true});await writeFile(file+'.tmp',JSON.stringify({version:1,prices}));await rename(file+'.tmp',file)}
  catch(error:any){this.options.log?.(`[skins] could not save the price cache: ${error.message}`)}
 }
 view():SkinView {
  let best:TopSkin|null=null;
  let priced=0;
  for(const {item,holder} of this.holdings.values()){
   const price=this.prices.get(item.name);
   if(!price)continue;
   priced++;
   if(!best||price.usd>best.usd||(price.usd===best.usd&&item.rank>best.item.rank))best={item,holder,usd:price.usd,...(price.icon?{icon:price.icon}:{})};
  }
  return {map:this.map,best,seen:this.holdings.size,priced,busy:this.running>0,lookups:this.records,currency:'USD'};
 }
}
