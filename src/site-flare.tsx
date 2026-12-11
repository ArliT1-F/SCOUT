import React, {useState} from 'react';
import {Sparkles} from 'lucide-react';
import armory from '../public/art/armory/armory.json';

// Landing-page flare: the three HUD designs on real gameplay, and the "armory": real CS2 skins, as their
// Steam inventory images (public/art/armory/ATTRIBUTION.txt says where each one comes from).

const LOOKS=[
 {id:'classic',title:'Classic',caption:'Rosters down both sides, the full-width scoreboard on top.'},
 {id:'arena',title:'Arena',caption:'A compact scoreboard and both teams as player cards along the bottom.'},
 {id:'compact',title:'Compact',caption:'Everything smaller and tucked to the edges — the most game on screen.'},
] as const;

export function LooksSection(){
 const [look,setLook]=useState<typeof LOOKS[number]['id']>('classic');
 const active=LOOKS.find(item=>item.id===look)!;
 return <section className="site-section site-looks" id="looks">
  <div className="site-section-head"><h2>Three looks, one click</h2><p>Pick a HUD design in Overlay Studio and your colours, logos and fonts come along. These are real frames from SCOUT over a match on Nuke — win probability, round history and the economy forecast included.</p></div>
  <div className="site-looks-tabs" role="tablist" aria-label="HUD designs">
   {LOOKS.map(item=><button key={item.id} type="button" role="tab" aria-selected={item.id===look} className={item.id===look?'active':''} onClick={()=>setLook(item.id)}>{item.title}</button>)}
  </div>
  <figure className="site-looks-frame">
   {LOOKS.map(item=><img key={item.id} src={`/docs/hud-${item.id}.jpg`} alt={`The ${item.title} HUD over a match on Nuke`} width={1600} height={900} loading="lazy" decoding="async" className={item.id===look?'shown':''}/>)}
   <figcaption><b>{active.title}</b> · {active.caption}</figcaption>
  </figure>
 </section>;
}

const RARITY_LABEL:Record<string,string>={contraband:'Contraband',covert:'Covert',classified:'Classified',restricted:'Restricted',milspec:'Mil-Spec'};
export function ArmorySection(){
 // The list twice, so the marquee loops without a seam.
 const cards=[...armory,...armory];
 return <section className="site-section site-armory" id="armory">
  <div className="site-section-head"><h2>Every skin, on stream</h2><p>Your players bring their inventories; SCOUT shows each player's weapon on the HUD, the killfeed and the lower third as it happens. From a Mil-Spec AK to the Howl and the Dragon Lore.</p></div>
  <div className="site-armory-track" aria-label="CS2 weapon skins">
   <div className="site-armory-row">
    {cards.map((item,index)=><figure className={'site-armory-card rarity-'+item.rarity} key={index} aria-hidden={index>=armory.length?'true':undefined}>
     <img src={`/art/armory/${item.file}`} alt={index<armory.length?`${item.weapon} | ${item.finish}`:''} width={400} height={140} loading="lazy" decoding="async"/>
     <figcaption><span>{item.weapon}</span><b>{item.finish}</b><i>{RARITY_LABEL[item.rarity]}</i></figcaption>
    </figure>)}
   </div>
  </div>
  <p className="site-armory-note"><Sparkles size={13}/>Skin images from Steam. The skins belong to Valve and their workshop artists; SCOUT isn’t affiliated with Valve.</p>
 </section>;
}
