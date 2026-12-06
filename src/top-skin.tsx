import React from 'react';
import type {PlayerState} from '../server/state';
import type {SkinView,TopSkin} from '../server/skins';

// The opt-in “most valuable skin” layer (Overlay Studio → Add layer). The host prices skins twice per
// map (server/skins.ts); this only draws the current leader, and draws nothing until one is priced.
const RARITY=['#b0c3d9','#5e98d9','#4b69ff','#8847ff','#d32ce6','#eb4b4b','#e4ae39','#e4ae39'];
// What the Overlay Studio and the demo feed show, so the layer can be placed before a real match.
const SAMPLE:TopSkin={item:{key:'weapon_knife_karambit|aa_fade',name:'★ Karambit | Fade',weapon:'Karambit',skin:'Fade',rank:7},holder:{steamid:'',name:'',team:'CT'},usd:2480,icon:'/art/armory/karambit-fade.webp'};

export function formatUsd(usd:number):string {
 return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:usd>=100?0:2,minimumFractionDigits:usd>=100?0:2}).format(usd);
}

export function TopSkinCard({skins,demo=false,players,nameOf,color,style}:{skins?:SkinView;demo?:boolean;players:PlayerState[];nameOf:(who:{steamid?:string;name?:string},side?:string)=>string;color:(side:string)=>string;style?:React.CSSProperties}){
 let best=skins?.best||null;
 if(!best&&demo){const first=players.find(player=>player.team==='CT'||player.team==='T');best={...SAMPLE,holder:{steamid:first?.steamid||'',name:first?.name||'Player',team:first?.team||'CT'}}}
 if(!best)return null;
 const live=players.find(player=>player.steamid===best!.holder.steamid);
 const side=live?.team||best.holder.team||'CT';
 const who=nameOf({steamid:best.holder.steamid,name:live?.name||best.holder.name},side);
 const title=best.item.skin?`${best.item.weapon} | ${best.item.skin}`:best.item.weapon;
 return <div className="top-skin" style={{...style,['--rarity' as any]:RARITY[best.item.rank]||RARITY[5],['--team' as any]:color(side)}}>
  <div className="top-skin-art">{best.icon?<img src={best.icon} alt="" referrerPolicy="no-referrer" decoding="async"/>:null}</div>
  <div className="top-skin-copy">
   <small>Most valuable skin</small>
   <b title={title}>{best.item.name.startsWith('★')?'★ ':''}{title}{best.item.phase?<em> {best.item.phase}</em>:null}</b>
   <span><i/>{who}</span>
  </div>
  <strong><small>Est.</small>{formatUsd(best.usd)}</strong>
 </div>;
}
