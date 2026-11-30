import type {MatchState} from '../server/state';
// Radar positioning. GSI reports world coordinates ("x, y, z" in Hammer units, +x east, +y north)
// and the game's own overviews map them with pos_x/pos_y/scale: the top-left corner of the radar
// image is (pos_x, pos_y) and one image pixel is `scale` world units. So u=(x-pos_x)/scale/size and
// v=(pos_y-y)/scale/size, with size the overview's pixel width (1024 for every official CS2 map).
/** A lower floor of a two-level map (Nuke, Vertigo): players below `belowZ` are on it. Its image, when
 * there is one, is drawn as a second panel; without one, players down there are marked "lower". */
export interface RadarLevel {name:string;belowZ:number;image?:string}
export interface RadarCalibration {posX:number;posY:number;scale:number;size:number;image?:string;levels?:RadarLevel[];buyzones?:string}
export type ZIndicator='none'|'color'|'scale';
/** How the radar looks and behaves (config/radars.json `display`): one set for every map. */
export interface RadarDisplay {background:string;opacity:number;autozoom:boolean;zIndicator:ZIndicator;advisories:boolean;slotNumbers:boolean;buyzones:boolean;splitLevels:boolean}
/** `background`: 'theme' (the overlay theme's panel colour), 'transparent', or a #rrggbb colour at `opacity`. */
export const DEFAULT_RADAR_DISPLAY:RadarDisplay={background:'theme',opacity:0.91,autozoom:false,zIndicator:'none',advisories:true,slotNumbers:false,buyzones:true,splitLevels:true};
export interface RadarConfig {overviewSize?:number;maps?:Record<string,Partial<RadarCalibration>>;display?:Partial<RadarDisplay>}
export interface RadarDot {
 steamid:string;name:string;side:'CT'|'T';u:number;v:number;yaw?:number;alive:boolean;observed:boolean;color?:string;
 /** The observer slot CS2 shows (the key that switches to this player), when GSI sends it. */
 slot?:number;
 /** World height, and the floor it puts the player on ('' is the main level). */
 z?:number;level:string;
 /** Fully flashed (white screen). */
 flashed:boolean;
 bomb:boolean;
}
export interface RadarBomb {u:number;v:number;planted:boolean}
export type GrenadeKind='smoke'|'flash'|'he'|'fire'|'decoy'|'unknown';
export interface RadarGrenade {id:string;kind:GrenadeKind;u:number;v:number;deployed:boolean}
// GSI's grenade `type` is not one stable vocabulary — builds and docs variously report `smoke` or
// `smokegrenade`, `frag` or `hegrenade`, `fire`/`inferno` or `molotov` — so match every variant seen in
// the wild, case-insensitively and with or without the `weapon_` prefix. Anything unrecognized still
// gets a marker (`unknown`) rather than vanishing: a live grenade the overlay hides is worse than a
// generic dot.
export function grenadeKind(type?:string):GrenadeKind {
 const key=String(type||'').trim().toLowerCase().replace(/^weapon_/,'');
 switch(key){
  case 'smoke': case 'smokegrenade': return 'smoke';
  case 'flash': case 'flashbang': return 'flash';
  case 'frag': case 'he': case 'hegrenade': return 'he';
  case 'fire': case 'inferno': case 'molotov': case 'incendiary': case 'incgrenade': case 'firebomb': return 'fire';
  case 'decoy': return 'decoy';
  default: return 'unknown';
 }
}
const OVERVIEW_SIZE=1024;
/**
 * The two-level maps, from CS2's own overview files (resource/overviews/<map>.txt, "verticalsections"):
 * the height below which a player is on the lower floor. Used when a map's calibration does not list
 * its levels itself; the Map radars editor can change them.
 */
export const DEFAULT_LEVELS:Record<string,RadarLevel[]>={de_nuke:[{name:'lower',belowZ:-495}],de_vertigo:[{name:'lower',belowZ:11700}]};
export function calibrationFor(radars:any,map?:string):RadarCalibration|undefined {
 const raw=map?radars?.maps?.[map]:undefined;
 if(!raw) return undefined;
 const size=Number(radars?.overviewSize)>0?Number(radars.overviewSize):OVERVIEW_SIZE;
 const scale=Number(raw.scale), posX=Number(raw.posX), posY=Number(raw.posY);
 if(!(scale>0)||!Number.isFinite(posX)||!Number.isFinite(posY)) return undefined;
 const levels=(Array.isArray(raw.levels)?raw.levels:DEFAULT_LEVELS[map!]||[])
  .filter((level:any)=>level&&Number.isFinite(Number(level.belowZ)))
  .map((level:any)=>({name:String(level.name||'lower'),belowZ:Number(level.belowZ),...(level.image?{image:String(level.image)}:{})}))
  .sort((a:RadarLevel,b:RadarLevel)=>a.belowZ-b.belowZ);
 return {posX,posY,scale,size:Number(raw.size)>0?Number(raw.size):size,image:raw.image||`radars/${map}.png`,...(levels.length?{levels}:{}),...(raw.buyzones?{buyzones:String(raw.buyzones)}:{})};
}
export function radarDisplay(radars:any):RadarDisplay {
 const raw=radars?.display||{};
 const display={...DEFAULT_RADAR_DISPLAY};
 if(typeof raw.background==='string'&&/^(#[0-9a-fA-F]{6}|transparent|theme)$/.test(raw.background)) display.background=raw.background;
 if(Number.isFinite(Number(raw.opacity))&&raw.opacity!==null&&raw.opacity!=='') display.opacity=Math.min(1,Math.max(0,Number(raw.opacity)));
 for(const key of ['autozoom','advisories','slotNumbers','buyzones','splitLevels'] as const) if(typeof raw[key]==='boolean') display[key]=raw[key];
 if(['none','color','scale'].includes(raw.zIndicator)) display.zIndicator=raw.zIndicator;
 return display;
}
/** The floor a height puts a player on: the first (lowest) level whose ceiling is above them, else the main one. */
export function levelOf(z:number|undefined,levels?:RadarLevel[]):string {
 if(z===undefined||!Number.isFinite(z)||!levels?.length) return '';
 for(const level of levels) if(z<level.belowZ) return level.name;
 return '';
}
export function parsePoint(value?:string):{x:number;y:number;z?:number}|undefined {
 if(typeof value!=='string') return undefined;
 const parts=value.split(',');
 const x=Number(parts[0]), y=Number(parts[1]);
 if(!(parts.length>=2&&Number.isFinite(x)&&Number.isFinite(y))) return undefined;
 const z=parts.length>=3&&parts[2].trim()!==''?Number(parts[2]):NaN;
 return Number.isFinite(z)?{x,y,z}:{x,y};
}
// A point outside the overview is a real case — nuke's lower level, a player in the air — and drawing
// it would put the dot somewhere it has never been. 2% of slack absorbs the border pixels.
export function projectPoint(point:{x:number;y:number},cal:RadarCalibration):{u:number;v:number}|undefined {
 const size=cal.size||OVERVIEW_SIZE;
 const u=(point.x-cal.posX)/cal.scale/size, v=(cal.posY-point.y)/cal.scale/size;
 if(!Number.isFinite(u)||!Number.isFinite(v)||u<-0.02||u>1.02||v<-0.02||v>1.02) return undefined;
 return {u:Math.min(1,Math.max(0,u)),v:Math.min(1,Math.max(0,v))};
}
// GSI's forward is the player's yaw in degrees (a vector on older builds), and yaw 0 faces +x, which
// is a radar heading of (cos, -sin) because the radar's v axis points north. 
export function yawOf(value?:string):number|undefined {
 if(typeof value!=='string'||!value.trim()) return undefined;
 const parts=value.split(',').map(Number);
 if(parts.some(part=>!Number.isFinite(part))) return undefined;
 if(parts.length>1) return (Math.atan2(parts[1],parts[0])*180/Math.PI+360)%360;
 return ((parts[0]%360)+360)%360;
}
/** GSI's `flashed` runs 0-255; only a white screen counts as flashed on the radar. */
export const FULLY_FLASHED=240;
const hasC4=(player:{weapons?:Record<string,{name?:string}>})=>Object.values(player.weapons||{}).some(weapon=>weapon?.name==='weapon_c4');
export function carriesBomb(state:MatchState,steamid:string,player:{weapons?:Record<string,{name?:string}>}):boolean {
 const bomb=state.bomb;
 // The bomb block is the authority when it is there: dropped, planted or defused bombs have no carrier.
 if(bomb?.state) return ['carried','carrying','planting'].includes(bomb.state)&&(bomb.player?bomb.player===steamid:hasC4(player));
 return hasC4(player);
}
export function radarPoints(state:MatchState,cal:RadarCalibration,opts:{playerSteamid?:string;colors?:Record<string,string|undefined>}={}){
 const dots:RadarDot[]=[];
 for(const [steamid,player] of Object.entries(state.allplayers||{})){
  const side=player.team, point=parsePoint(player.position), at=projectPoint(point||{x:NaN,y:NaN},cal);
  if((side!=='CT'&&side!=='T')||!at) continue;
  const slot=Number(player.observer_slot);
  dots.push({steamid,name:player.name||steamid,side,u:at.u,v:at.v,yaw:yawOf(player.forward),alive:(player.state?.health??0)>0,observed:steamid===(opts.playerSteamid??state.player?.steamid),color:opts.colors?.[side],
   ...(Number.isInteger(slot)&&slot>=0&&slot<=9?{slot}:{}),...(point?.z!==undefined?{z:point.z}:{}),level:levelOf(point?.z,cal.levels),
   flashed:(player.state?.flashed??0)>=FULLY_FLASHED,bomb:carriesBomb(state,steamid,player)});
 }
 dots.sort((a,b)=>a.side===b.side?a.name.localeCompare(b.name):a.side==='CT'?-1:1);
 const planted=state.bomb?.state==='planted';
 const bombAt=projectPoint(parsePoint(state.bomb?.position)||{x:NaN,y:NaN},cal);
 // Thrown utility from GSI's `grenades` block: same projection and off-map policy as players, so an
 // execute reads on the radar as it happens. A smoke or molly with effect time left is `deployed`
 // and renders bloomed; anything without a usable position simply has no marker.
 const grenades:RadarGrenade[]=[];
 for(const [id,grenade] of Object.entries(state.grenades||{})){
  const at=projectPoint(parsePoint(grenade?.position)||{x:NaN,y:NaN},cal);
  if(!at) continue;
  const kind=grenadeKind(grenade?.type);
  const effect=Number(grenade?.effecttime);
  grenades.push({id,kind,u:at.u,v:at.v,deployed:(kind==='smoke'||kind==='fire')&&Number.isFinite(effect)&&effect>0});
 }
 grenades.sort((a,b)=>a.id.localeCompare(b.id));
 return {dots,bomb:bombAt?{...bombAt,planted}:undefined,grenades};
}

// ---- Moments between packets: who just shot, who just took damage, how high the map goes. ----
// GSI is a series of snapshots, so "shooting" is a magazine that lost rounds since the last one (same
// weapon, no reload) and "damaged" is health that went down. Each shows for a moment, then fades.
export const SHOT_MS=220;
export const HURT_MS=700;
export class RadarMoments {
 private last=new Map<string,{health:number;weapon?:string;clip?:number}>();
 private shotAt=new Map<string,number>();
 private hurtAt=new Map<string,number>();
 private zMin=Infinity;
 private zMax=-Infinity;
 private key='';
 /** Feed every new snapshot. A new map or round starts over, so a respawn is not read as a heal-and-hit. */
 observe(state:MatchState,now:number){
  const map=state.map?.name||'';
  const key=map+'#'+(state.map?.round??'');
  if(!map.length) return;
  if(!this.key.startsWith(map+'#')){this.zMin=Infinity;this.zMax=-Infinity}
  const fresh=key!==this.key;
  this.key=key;
  if(fresh){this.last.clear();this.shotAt.clear();this.hurtAt.clear()}
  for(const [steamid,player] of Object.entries(state.allplayers||{})){
   const health=Number(player.state?.health??0);
   const active=Object.values(player.weapons||{}).find(weapon=>weapon?.state==='active');
   const clip=Number.isFinite(Number(active?.ammo_clip))?Number(active!.ammo_clip):undefined;
   const before=this.last.get(steamid);
   if(before){
    if(health<before.health) this.hurtAt.set(steamid,now);
    if(active?.name&&active.name===before.weapon&&clip!==undefined&&before.clip!==undefined&&clip<before.clip) this.shotAt.set(steamid,now);
   }
   this.last.set(steamid,{health,weapon:active?.name,clip});
   const z=parsePoint(player.position)?.z;
   if(z!==undefined&&health>0){this.zMin=Math.min(this.zMin,z);this.zMax=Math.max(this.zMax,z)}
  }
 }
 shooting(steamid:string,now:number){const at=this.shotAt.get(steamid);return at!==undefined&&now-at<SHOT_MS}
 damaged(steamid:string,now:number){const at=this.hurtAt.get(steamid);return at!==undefined&&now-at<HURT_MS}
 /** 0 (lowest seen on this map) to 1 (highest), or undefined until the map has shown some height. */
 height(z?:number):number|undefined {
  if(z===undefined||!Number.isFinite(z)||!(this.zMax-this.zMin>64)) return undefined;
  return Math.min(1,Math.max(0,(z-this.zMin)/(this.zMax-this.zMin)));
 }
}

// ---- Advisories: the moment an observer probably wants to be on. ----
// In priority order: someone defusing, someone planting, a player left alone against a live team. The
// observer still decides; this only points.
export type AdvisoryKind='defuse'|'plant'|'sole'|'none';
export interface RadarAdvisory {kind:AdvisoryKind;steamid?:string;name?:string;slot?:number;side?:'CT'|'T'}
export const ADVISORY_LABEL:Record<AdvisoryKind,string>={defuse:'Defusing',plant:'Planting',sole:'Last alive',none:'No call'};
export function radarAdvisory(state:MatchState):RadarAdvisory {
 const players=state.allplayers||{};
 const about=(kind:AdvisoryKind,steamid:string):RadarAdvisory=>{
  const player=players[steamid];
  const slot=Number(player?.observer_slot);
  return {kind,steamid,name:player?.name||steamid,...(Number.isInteger(slot)?{slot}:{}),...(player?.team?{side:player.team}:{})};
 };
 const bomb=state.bomb;
 if(bomb?.state==='defusing'&&bomb.player) return about('defuse',bomb.player);
 if(bomb?.state==='planting'&&bomb.player) return about('plant',bomb.player);
 const alive={CT:[] as string[],T:[] as string[]};
 for(const [steamid,player] of Object.entries(players)) if((player.team==='CT'||player.team==='T')&&(player.state?.health??0)>0) alive[player.team].push(steamid);
 // A clutch: one left on a side whose opponents are still alive. In a 1v1 the player with the bomb
 // situation matters most, so the T side (carrier or planter) is the call when both are alone.
 const sole=(['T','CT'] as const).find(side=>alive[side].length===1&&alive[side==='T'?'CT':'T'].length>0);
 if(sole) return about('sole',alive[sole][0]);
 return {kind:'none'};
}

// ---- Autozoom: keep the action filling the radar when only part of the map matters. ----
export interface RadarView {zoom:number;cx:number;cy:number}
export const FULL_VIEW:RadarView={zoom:1,cx:0.5,cy:0.5};
/**
 * The square view that holds every given point with `padding` around it. It never zooms past
 * `maxZoom`, and it does not zoom at all while the points spread over more than `zoomBelow` of the map —
 * only concentrated action is worth a closer look. The view never shows past the map's edge.
 */
export function autoZoom(points:{u:number;v:number}[],opts:{padding?:number;maxZoom?:number;zoomBelow?:number}={}):RadarView {
 const padding=opts.padding??0.1, maxZoom=opts.maxZoom??2.5, zoomBelow=opts.zoomBelow??0.65;
 if(!points.length) return FULL_VIEW;
 const us=points.map(point=>point.u), vs=points.map(point=>point.v);
 const minU=Math.min(...us), maxU=Math.max(...us), minV=Math.min(...vs), maxV=Math.max(...vs);
 const spread=Math.max(maxU-minU,maxV-minV);
 const span=Math.min(1,Math.max(spread+2*padding,1/maxZoom));
 if(spread>zoomBelow||span>=1) return FULL_VIEW;
 const clamp=(value:number)=>Math.min(1-span/2,Math.max(span/2,value));
 const round=(value:number)=>Math.round(value*1000)/1000;
 return {zoom:round(1/span),cx:round(clamp((minU+maxU)/2)),cy:round(clamp((minV+maxV)/2))};
}
