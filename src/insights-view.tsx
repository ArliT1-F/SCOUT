import React from 'react';
import type {MatchState} from '../server/state';
import {
 BUY_LABEL, HIGHLIGHT_MS, MULTIKILL_LABEL, roundHistory, teamEconomy, winProbability,
 type Highlight, type RoundHow, type Side, type TeamEconomy,
} from '../server/insights';

// The live insights on the HUD (models in server/insights.ts): win probability, the round history
// strip, multi-kill / clutch callouts and the economy forecast. Each one is an Overlay Studio layer
// with its own Quick controls switch.

type TeamOf=(side:Side)=>{name:string;color?:string;tag?:string};
const pct=(value:number)=>Math.round(value*100)+'%';

export function WinProbabilityBar({state,order,team,style}:{state:MatchState;order:Side[];team:TeamOf;style?:React.CSSProperties}){
 const odds=winProbability(state);
 if(!odds) return null;
 const [left,right]=order;
 return <div className={'win-prob'+(odds.decided?' decided':'')} style={style} title={`Estimate from ${odds.reason}`}>
  <div className="win-prob-head"><span style={{['--team' as any]:team(left).color}}><b>{pct(odds[left])}</b>{team(left).tag||team(left).name}</span><small>WIN PROBABILITY</small><span style={{['--team' as any]:team(right).color}}>{team(right).tag||team(right).name}<b>{pct(odds[right])}</b></span></div>
  <div className="win-prob-bar"><i style={{width:pct(odds[left]),['--team' as any]:team(left).color}}/><i style={{width:pct(odds[right]),['--team' as any]:team(right).color}}/></div>
 </div>;
}

const HOW_ICON:Record<RoundHow,string>={elimination:'✕',bomb:'●',defuse:'✂',time:'⏱',unknown:'•'};
const HOW_LABEL:Record<RoundHow,string>={elimination:'Elimination',bomb:'Bomb exploded',defuse:'Bomb defused',time:'Time ran out',unknown:'Won'};
/** Every round of the map as how it was won, in halves; future regulation rounds as empty slots. */
export function RoundHistoryStrip({state,mr=12,otMr=3,style}:{state:MatchState;mr?:number;otMr?:number;style?:React.CSSProperties}){
 const history=roundHistory(state);
 const played=Math.max(history.at(-1)?.round??0,state.map?.round??0);
 const total=Math.max(2*mr,played);
 const byRound=new Map(history.map(entry=>[entry.round,entry]));
 const halves:number[][]=[];
 for(let round=1;round<=total;round++){
  const half=round<=2*mr?Math.floor((round-1)/mr):2+Math.floor((round-2*mr-1)/otMr);
  (halves[half]||=[]).push(round);
 }
 const current=(state.map?.round??0)+1;
 return <div className="round-history" style={style}>
  {halves.filter(Boolean).map((rounds,index)=><div className="round-history-half" key={index}>
   {rounds.map(round=>{const entry=byRound.get(round);return <i key={round} className={entry?'won-'+entry.winner.toLowerCase():round===current&&state.round?.phase!=='over'?'current':'future'} title={entry?`Round ${round}: ${entry.winner} · ${HOW_LABEL[entry.how]}`:`Round ${round}`}>{entry?HOW_ICON[entry.how]:''}</i>})}
  </div>)}
 </div>;
}

/** The newest multi-kill or clutch, for a few seconds. `now` is the host's clock. */
export function CalloutBanner({highlights,now,team,nameOf,style}:{highlights?:Highlight[];now:number;team:TeamOf;nameOf?:(who:{steamid?:string;name?:string},side?:string)=>string;style?:React.CSSProperties}){
 const latest=(highlights||[]).filter(item=>now-item.at<HIGHLIGHT_MS&&now-item.at>=-2000).at(-1);
 if(!latest) return null;
 const name=nameOf?nameOf({steamid:latest.steamid,name:latest.name},latest.side):latest.name;
 const [title,detail]=latest.kind==='multikill'?[MULTIKILL_LABEL[latest.kills||3]||`${latest.kills} kills`,'in one round']
  :latest.kind==='clutch'?[`1v${latest.versus} clutch`,'last one standing']
  :[`Clutch won · 1v${latest.versus}`,'round saved'];
 return <div key={latest.id} className={'callout callout-'+latest.kind+(latest.kills===5?' callout-ace':'')} style={{...style,['--team' as any]:team(latest.side).color}}>
  <b>{title}</b><span>{name}</span><small>{team(latest.side).name} · {detail}</small>
 </div>;
}

function ForecastSide({economy,team}:{economy:TeamEconomy;team:TeamOf}){
 return <div className="eco-side" style={{['--team' as any]:team(economy.side).color}}>
  <b>{team(economy.side).tag||team(economy.side).name}</b>
  <span className={'eco-buy eco-'+economy.now}>{BUY_LABEL[economy.now]}</span>
  <span className="eco-money">${economy.totalMoney.toLocaleString('en-US')}</span>
  <small>NEXT: win → {BUY_LABEL[economy.ifWin.buy]} · lose → {BUY_LABEL[economy.ifLose.buy]}{economy.lossStreak?` (loss bonus $${economy.lossBonus.toLocaleString('en-US')})`:''}</small>
 </div>;
}
/** Both teams' buy now and the forecast for the next round. */
export function EconomyForecast({state,order,team,mr}:{state:MatchState;order:Side[];team:TeamOf;mr?:number}){
 const [left,right]=order.map(side=>teamEconomy(state,side,{mr}));
 if(!left||!right) return null;
 return <div className="eco-forecast"><ForecastSide economy={left} team={team}/><i className="eco-vs">ECONOMY</i><ForecastSide economy={right} team={team}/></div>;
}
