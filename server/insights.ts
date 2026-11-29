// Broadcast insights from CS2's Game State Integration feed: win probability, the economy forecast,
// the round history and the moments worth a callout (multi-kills, clutches). Pure functions and one
// small tracker, shared by the host (which tracks highlights so every output agrees) and the outputs
// (which draw them). Nothing here reads the game; it only reasons about what GSI already reported.
import type {MatchState,PlayerState} from './state.js';

export type Side='CT'|'T';
const SIDES:Side[]=['CT','T'];
const players=(state:MatchState)=>Object.values(state.allplayers||{}) as PlayerState[];
const alive=(player:PlayerState)=>(player.state?.health??0)>0;
const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
const seconds=(value:unknown)=>{const parsed=Number(value);return Number.isFinite(parsed)?parsed:undefined};

// ---- Win probability ----------------------------------------------------------------------------
// An estimate, not a trained model: each side's strength is its living players, weighted by health
// and by what they carry (CS2's equip_value), and the two strengths meet in a logistic curve. Then the
// situation moves it: a planted bomb favours T more as its fuse burns and the defusers run out of
// time; a defuse in progress favours CT; a clock running out on an unplanted round favours CT.
export interface WinProbability {CT:number;T:number;decided:boolean;reason:string}
// Defuse times in CS2: 10 s without a kit, 5 s with one.
const DEFUSE_KIT=5,DEFUSE_NO_KIT=10;
export function strength(state:MatchState,side:Side):number {
 return players(state).filter(player=>player.team===side&&alive(player)).reduce((total,player)=>{
  const health=clamp((player.state?.health??0)/100,0,1);
  const equipment=clamp((player.state?.equip_value??0)/5000,0,1);
  return total+(0.35+0.65*health)*(0.55+0.45*equipment);
 },0);
}
export function winProbability(state:MatchState):WinProbability|undefined {
 const all=players(state);
 if(!all.length||!state.map) return undefined;
 const result=(ct:number,reason:string,decided=false):WinProbability=>{
  const value=decided?ct:clamp(ct,0.01,0.99);
  const CT=Math.round(value*1000)/1000;
  return {CT,T:Math.round((1-CT)*1000)/1000,decided,reason};
 };
 const winner=state.round?.win_team;
 if(state.round?.phase==='over'&&(winner==='CT'||winner==='T')) return result(winner==='CT'?1:0,'round over',true);
 const aliveCount=(side:Side)=>all.filter(player=>player.team===side&&alive(player)).length;
 const bomb=state.bomb?.state;
 const ctAlive=aliveCount('CT'),tAlive=aliveCount('T');
 if(bomb==='exploded') return result(0,'bomb exploded',true);
 if(bomb==='defused') return result(1,'bomb defused',true);
 if(ctAlive===0&&tAlive===0) return undefined;
 if(ctAlive===0) return result(0,'CT side eliminated',true);
 if(tAlive===0&&bomb!=='planted'&&bomb!=='defusing') return result(1,'T side eliminated',true);
 const ct=strength(state,'CT'),t=strength(state,'T');
 // 3.5 puts 5v4 near 69% and 5v3 near 86%, close to how man-advantage rounds go in pro CS.
 let logit=3.5*Math.log(Math.max(ct,0.05)/Math.max(t,0.05));
 let reason='players, health and equipment';
 const fuse=seconds(state.bomb?.countdown)??(state.phase_countdowns?.phase==='bomb'?seconds(state.phase_countdowns.phase_ends_in):undefined);
 if(bomb==='planted'||bomb==='defusing'){
  const kit=all.some(player=>player.team==='CT'&&alive(player)&&player.state?.defusekit);
  const needed=kit?DEFUSE_KIT:DEFUSE_NO_KIT;
  if(bomb==='defusing'){
   // A defuse that can finish before the bomb goes is very likely to; one that cannot, is not.
   if(fuse===undefined||fuse>needed) return result(clamp(0.8+0.04*(tAlive===0?5:5-tAlive),0.8,0.97),'defuse in progress');
   return result(0.04,'too late to defuse');
  }
  if(tAlive===0) return result(fuse!==undefined&&fuse<needed?0.03:0.9,fuse!==undefined&&fuse<needed?'too late to defuse':'only the defuse is left');
  if(fuse!==undefined&&fuse<needed) return result(0.02,'too late to defuse');
  logit-=1.1+(fuse!==undefined?clamp((25-fuse)/12,0,1.2):0.4);
  reason='bomb planted';
 }else if(state.round?.phase==='live'&&state.phase_countdowns?.phase==='live'){
  const left=seconds(state.phase_countdowns.phase_ends_in);
  if(left!==undefined&&left<25){logit+=clamp((25-left)/8,0,2.5);reason='time running out for the T side'}
 }
 return result(1/(1+Math.exp(-logit)),reason);
}

// ---- Economy forecast ---------------------------------------------------------------------------
// What each team can buy now and next round. CS2's numbers: a lost round pays 1400 + 500 per earlier
// loss in the streak (capped at 3400); a won round pays 3250 (more for a bomb win). Kill rewards are
// left out, so "next round" is the least the team will have.
export type BuyType='pistol'|'eco'|'force'|'full';
export const BUY_LABEL:Record<BuyType,string>={pistol:'Pistol round',eco:'Eco',force:'Force buy',full:'Full buy'};
export const LOSS_BONUS=[1400,1900,2400,2900,3400];
export const WIN_REWARD=3250;
// Money a player needs for a rifle, armour and some utility.
const FULL_BUY:Record<Side,number>={CT:4700,T:4200};
const FORCE_BUY=2000;
export interface TeamEconomy {
 side:Side;players:number;totalMoney:number;avgMoney:number;avgEquip:number;lossStreak:number;
 now:BuyType;
 /** The loss bonus this team gets if it loses the current round. */
 lossBonus:number;
 ifLose:{avgMoney:number;buy:BuyType};
 ifWin:{avgMoney:number;buy:BuyType};
}
export const lossBonusFor=(streak:number)=>LOSS_BONUS[clamp(Math.floor(streak),0,LOSS_BONUS.length-1)];
export function classifyMoney(avgMoney:number,side:Side):BuyType {
 return avgMoney>=FULL_BUY[side]?'full':avgMoney>=FORCE_BUY?'force':'eco';
}
/** Is this round the first of a half (a pistol round)? MR and OT from the match config. */
export function isPistolRound(round:number,mr=12):boolean {
 return round===0||round===mr;
}
export function teamEconomy(state:MatchState,side:Side,opts:{mr?:number}={}):TeamEconomy|undefined {
 const team=players(state).filter(player=>player.team===side);
 if(!team.length) return undefined;
 const totalMoney=team.reduce((sum,player)=>sum+(player.state?.money??0),0);
 const totalEquip=team.reduce((sum,player)=>sum+(player.state?.equip_value??0),0);
 const avgMoney=Math.round(totalMoney/team.length), avgEquip=Math.round(totalEquip/team.length);
 const teamState=side==='CT'?state.map?.team_ct:state.map?.team_t;
 const lossStreak=Math.max(0,Number((teamState as any)?.consecutive_round_losses)||0);
 const round=state.map?.round??0;
 // Before the buy, money says what they can afford; once bought, what they carry says what they did.
 const buying=state.round?.phase==='freezetime'||state.phase_countdowns?.phase==='freezetime';
 const now:BuyType=isPistolRound(round,opts.mr)?'pistol':buying?classifyMoney(avgMoney+avgEquip,side):avgEquip>=FULL_BUY[side]-500?'full':avgEquip>=FORCE_BUY?'force':'eco';
 const lossBonus=lossBonusFor(lossStreak);
 const nextIsPistol=isPistolRound(round+1,opts.mr);
 const next=(avg:number):{avgMoney:number;buy:BuyType}=>({avgMoney:avg,buy:nextIsPistol?'pistol':classifyMoney(avg,side)});
 return {side,players:team.length,totalMoney,avgMoney,avgEquip,lossStreak,now,lossBonus,ifLose:next(avgMoney+lossBonus),ifWin:next(avgMoney+WIN_REWARD)};
}

// ---- Round history ------------------------------------------------------------------------------
// CS2 reports every round of the map in map.round_wins as "<side>_win_<how>", e.g. "t_win_bomb", so
// the strip is complete even when SCOUT started mid-map. A bare "ct" / "t" (older recordings) is
// accepted too, without the how.
export type RoundHow='elimination'|'bomb'|'defuse'|'time'|'unknown';
export interface RoundEntry {round:number;winner:Side;how:RoundHow}
export function parseRoundWin(value:unknown):{winner:Side;how:RoundHow}|undefined {
 const match=/^(ct|t)(?:_win_(elimination|bomb|defuse|time))?$/i.exec(String(value||'').trim());
 if(!match) return undefined;
 return {winner:match[1].toLowerCase()==='ct'?'CT':'T',how:(match[2]?.toLowerCase()||'unknown') as RoundHow};
}
export function roundHistory(state:MatchState):RoundEntry[] {
 const wins=(state.map as {round_wins?:Record<string,string>}|undefined)?.round_wins||{};
 return Object.entries(wins).map(([round,value])=>{const parsed=parseRoundWin(value);return parsed&&Number.isInteger(Number(round))?{round:Number(round),...parsed}:undefined})
  .filter((entry):entry is RoundEntry=>!!entry).sort((a,b)=>a.round-b.round);
}

// ---- Highlights: multi-kills and clutches -------------------------------------------------------
export type HighlightKind='multikill'|'clutch'|'clutch-won';
export interface Highlight {id:number;kind:HighlightKind;at:number;map:string;round:number;steamid:string;name:string;side:Side;kills?:number;versus?:number}
export const HIGHLIGHT_MS=7000;
export const MULTIKILL_LABEL:Record<number,string>={3:'Triple kill',4:'Quad kill',5:'ACE'};
export class HighlightTracker {
 private announced=new Map<string,number>();
 private clutch:{key:string;steamid:string;side:Side;versus:number}|null=null;
 private clutchClosed=new Set<string>();
 private list:Highlight[]=[];
 private id=0;
 observe(state:MatchState,now=Date.now()):Highlight[] {
  const map=state.map?.name||'', round=state.map?.round??0, key=`${map}:${round}`;
  if(!map) return [];
  const fresh:Highlight[]=[];
  const add=(highlight:Omit<Highlight,'id'|'at'|'map'|'round'>)=>{const item={...highlight,id:++this.id,at:now,map,round};fresh.push(item);this.list=this.list.concat(item).slice(-12)};
  const all=Object.entries(state.allplayers||{});
  for(const [steamid,player] of all){
   const kills=Number(player.state?.round_kills)||0;
   const seen=this.announced.get(`${key}:${steamid}`)??0;
   if(kills>=3&&kills>seen){
    this.announced.set(`${key}:${steamid}`,kills);
    if(player.team==='CT'||player.team==='T') add({kind:'multikill',steamid,name:player.name||steamid,side:player.team,kills:Math.min(kills,5)});
   }
  }
  if(this.clutch&&this.clutch.key!==key) this.clutch=null;
  const live=state.round?.phase==='live';
  if(live&&!this.clutch&&!this.clutchClosed.has(key)){
   for(const side of SIDES){
    const mine=all.filter(([,player])=>player.team===side&&alive(player));
    const theirs=all.filter(([,player])=>player.team!==side&&(player.team==='CT'||player.team==='T')&&alive(player));
    if(mine.length===1&&theirs.length>=2){
     const [steamid,player]=mine[0];
     this.clutch={key,steamid,side,versus:theirs.length};
     add({kind:'clutch',steamid,name:player.name||steamid,side,versus:theirs.length});
     break;
    }
   }
  }
  if(this.clutch&&this.clutch.key===key&&state.round?.phase==='over'){
   const {steamid,side,versus}=this.clutch;
   if(state.round.win_team===side) add({kind:'clutch-won',steamid,name:state.allplayers?.[steamid]?.name||steamid,side,versus});
   this.clutchClosed.add(key);
   this.clutch=null;
  }
  // Keep the bookkeeping to the current map.
  if(this.announced.size>200) for(const entry of [...this.announced.keys()]) if(!entry.startsWith(map+':')) this.announced.delete(entry);
  return fresh;
 }
 /** Highlights still worth showing, newest last. */
 recent(now=Date.now()):Highlight[] {return this.list.filter(item=>now-item.at<HIGHLIGHT_MS)}
 reset(){this.announced.clear();this.clutch=null;this.clutchClosed.clear();this.list=[]}
}
