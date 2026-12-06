import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SkinTracker,identifySkin,marketSearchUrl,priceFromSearch} from '../server/skins';
import {DEFAULT_WIDGETS,createWidget,overlaySchema} from '../server/overlay';
import {TopSkinCard,formatUsd} from '../src/top-skin';
import type {MatchState} from '../server/state';

const row=(hash_name:string,cents:number,listings=5,icon='icon_abcdefghijklmnopqrstuvwxyz')=>({hash_name,sell_price:cents,sell_listings:listings,asset_description:{icon_url:icon}});
const search=(...results:any[])=>({success:true,results});

test('GSI paint kits resolve to Steam Market names',()=>{
 assert.deepEqual(identifySkin({name:'weapon_ak47',paintkit:'cu_ak47_cobra'}),{key:'weapon_ak47|cu_ak47_cobra',name:'AK-47 | Redline',weapon:'AK-47',skin:'Redline',rank:4});
 assert.equal(identifySkin({name:'weapon_awp',paintkit:'cu_medieval_dragon_awp'})?.name,'AWP | Dragon Lore');
 assert.equal(identifySkin({name:'weapon_m4a1',paintkit:'cu_m4a1_howling'})?.name,'M4A4 | Howl');
 assert.deepEqual(identifySkin({name:'weapon_knife_karambit',paintkit:'default'}),{key:'weapon_knife_karambit|default',name:'★ Karambit',weapon:'Karambit',skin:null,rank:7},'a plain karambit still has a price');
 assert.equal(identifySkin({name:'weapon_knife_karambit',paintkit:'am_ruby_marbleized'})?.phase,'Ruby');
 assert.equal(identifySkin({name:'weapon_ak47',paintkit:'default'}),null,'no skin');
 assert.equal(identifySkin({name:'weapon_knife',paintkit:'default'}),null,'the stock knife');
 assert.equal(identifySkin({name:'weapon_ak47',paintkit:'cu_not_a_real_kit'}),null);
 assert.equal(identifySkin({name:'weapon_ak47'} as any),null);
});

test('a market search becomes a median price of the plain wears',()=>{
 const body=search(row('AK-47 | Redline (Battle-Scarred)',900),row('AK-47 | Redline (Field-Tested)',1500),row('AK-47 | Redline (Minimal Wear)',4000),
  row('StatTrak™ AK-47 | Redline (Field-Tested)',9000),row('AK-47 | Redline Sticker Capsule',50),row('AK-47 | Redline (Well-Worn)',0,0));
 assert.deepEqual(priceFromSearch('AK-47 | Redline',body),{usd:15,icon:'https://community.akamai.steamstatic.com/economy/image/icon_abcdefghijklmnopqrstuvwxyz/360fx360f'});
 assert.equal(priceFromSearch('AK-47 | Redline',search(row('AK-47 | Redline (Field-Tested)',1000),row('AK-47 | Redline (Minimal Wear)',3000)))?.usd,20,'an even count averages the middle two');
 assert.equal(priceFromSearch('★ Karambit',search(row('★ Karambit | Fade (Factory New)',200000),row('★ StatTrak™ Karambit',90000),row('★ Karambit',70000)))?.usd,700,'a plain knife matches only itself');
 assert.equal(priceFromSearch('M4A4 | Howl',search(row('StatTrak™ M4A4 | Howl (Field-Tested)',500000)))?.usd,5000,'StatTrak only when nothing plain is listed');
 assert.equal(priceFromSearch('AK-47 | Redline',search()),null);
 assert.equal(priceFromSearch('AK-47 | Redline',null),null);
 assert.equal(priceFromSearch('AK-47 | Redline',search(row('AK-47 | Redline (Field-Tested)',1000,5,'"><script>')))?.icon,undefined,'an odd icon id is dropped');
 assert.match(marketSearchUrl('★ Karambit | Fade'),/appid=730&norender=1.*&query=Karambit%20%7C%20Fade$/);
});

const player=(name:string,team:'CT'|'T',weapons:[string,string][])=>({name,team,steamid:name,state:{health:100,armor:0,money:800,round_kills:0},match_stats:{kills:0,deaths:0,assists:0},
 weapons:Object.fromEntries(weapons.map(([weapon,paintkit],index)=>[`weapon_${index}`,{name:weapon,paintkit,type:'Rifle',state:'holstered'}]))});
const match=(phase:string,round:number,players:ReturnType<typeof player>[],map='de_mirage'):MatchState=>({map:{name:map,phase,round,team_ct:{name:'A',score:0},team_t:{name:'B',score:0}},allplayers:Object.fromEntries(players.map(p=>[p.steamid,p])) as any});

function fakeSteam(prices:Record<string,number>,status=200){
 const asked:string[]=[];
 const fetch=(async(url:string)=>{
  const query=decodeURIComponent(new URL(url).searchParams.get('query')||'');
  asked.push(query);
  const name=Object.keys(prices).find(key=>key.replace(/^★\s*/,'')===query);
  return new Response(JSON.stringify(search(...(name?[row(name+(name.startsWith('★')&&!name.includes('|')?'':' (Field-Tested)'),prices[name]*100)]:[]))),{status});
 }) as unknown as typeof globalThis.fetch;
 return {fetch,asked};
}

test('prices are looked up when the match goes live and when the second half starts, nowhere else',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'scout-skins-'));
 const steam=fakeSteam({'AK-47 | Redline':15,'★ Karambit':700,'AWP | Dragon Lore':9000,'Glock-18 | Fade':1200});
 let changes=0;
 const tracker=new SkinTracker({fetch:steam.fetch,cacheFile:path.join(dir,'prices.json'),delayMs:0,mr:()=>12,onChange:()=>changes++});
 const a=player('alice','CT',[['weapon_knife_karambit','default'],['weapon_ak47','cu_ak47_cobra']]);
 const b=player('bob','T',[['weapon_glock','aa_fade'],['weapon_ak47','default']]);
 assert.equal(tracker.observe(match('warmup',0,[a,b])),null,'warmup only records skins');
 assert.equal(tracker.view().seen,3);
 assert.equal(tracker.observe(match('live',0,[a,b])),'start');
 assert.equal(tracker.observe(match('live',0,[a,b])),null,'once');
 await tracker.idle();
 assert.deepEqual(steam.asked,['Karambit','AK-47 | Redline','Glock-18 | Fade'],'knives first');
 let view=tracker.view();
 assert.equal(view.best?.item.name,'Glock-18 | Fade');
 assert.equal(view.best?.holder.name,'bob');
 assert.equal(view.best?.usd,1200);
 assert.deepEqual(view.lookups.map(item=>[item.kind,item.requested,item.priced]),[['start',3,3]]);
 assert.ok(changes>0);
 // Mid-half: a Dragon Lore appears, but nothing is asked until the second half starts.
 const c=player('carol','CT',[['weapon_awp','cu_medieval_dragon_awp']]);
 for(const round of [3,7,11])assert.equal(tracker.observe(match('live',round,[a,b,c])),null);
 assert.equal(tracker.observe(match('intermission',12,[a,b,c])),null);
 await tracker.idle();
 assert.equal(steam.asked.length,3);
 assert.equal(tracker.view().best?.item.name,'Glock-18 | Fade','not priced yet');
 assert.equal(tracker.observe(match('live',12,[a,b,c])),'second-half');
 await tracker.idle();
 assert.deepEqual(steam.asked.slice(3),['AWP | Dragon Lore'],'only the new skin; the rest are cached');
 view=tracker.view();
 assert.equal(view.best?.item.name,'AWP | Dragon Lore');
 assert.equal(view.best?.holder.steamid,'carol');
 assert.equal(tracker.observe(match('live',20,[a,b,c])),null,'no third lookup, overtime included');
 const saved=JSON.parse(await readFile(path.join(dir,'prices.json'),'utf8'));
 assert.equal(saved.prices['AWP | Dragon Lore'].usd,9000);
 // The next map starts over, but a fresh cache answers without asking Steam again.
 const reloaded=new SkinTracker({fetch:steam.fetch,cacheFile:path.join(dir,'prices.json'),delayMs:0});
 await reloaded.load();
 reloaded.observe(match('warmup',0,[c],'de_inferno'));
 assert.equal(reloaded.view().best?.usd,9000,'a cached price shows straight away');
 assert.equal(reloaded.observe(match('live',0,[c],'de_inferno')),'start');
 await reloaded.idle();
 assert.equal(steam.asked.length,4,'nothing to ask: the cache is fresh');
});

test('a new map or a restarted map is a new match; joining after halftime does one lookup',async()=>{
 const steam=fakeSteam({'AK-47 | Redline':15});
 const tracker=new SkinTracker({fetch:steam.fetch,delayMs:0,mr:()=>12});
 const a=player('alice','CT',[['weapon_ak47','cu_ak47_cobra']]);
 assert.equal(tracker.observe(match('live',15,[a])),'second-half');
 assert.equal(tracker.observe(match('live',16,[a])),null);
 await tracker.idle();
 assert.equal(steam.asked.length,1);
 assert.equal(tracker.observe(match('live',0,[a])),'start','the round count went backwards: a restart');
 assert.equal(tracker.observe(match('live',3,[a],'de_nuke')),'start','a new map');
 tracker.reset();
 assert.equal(tracker.view().seen,0);
 assert.equal(tracker.view().best,null);
});

test('a rate limit or an outage ends the lookup quietly and keeps what was priced',async()=>{
 const limited=fakeSteam({'AK-47 | Redline':15},429);
 const tracker=new SkinTracker({fetch:limited.fetch,delayMs:0});
 tracker.observe(match('live',0,[player('alice','CT',[['weapon_ak47','cu_ak47_cobra'],['weapon_awp','cu_medieval_dragon_awp']])]));
 await tracker.idle();
 assert.equal(limited.asked.length,1,'stops at the first 429');
 assert.match(tracker.view().lookups[0].error||'',/rate-limited/);
 assert.equal(tracker.view().best,null);
 const offline=new SkinTracker({fetch:(async()=>{throw new Error('getaddrinfo ENOTFOUND')}) as any,delayMs:0});
 offline.observe(match('live',0,[player('bob','T',[['weapon_ak47','cu_ak47_cobra']])]));
 await offline.idle();
 assert.match(offline.view().lookups[0].error||'',/unreachable/);
 assert.equal(offline.view().busy,false);
});

test('the layer is opt-in and draws only a priced skin',()=>{
 assert.equal(DEFAULT_WIDGETS.some(widget=>widget.kind==='topSkin'),false,'not on by default');
 const widget=createWidget('topSkin');
 assert.equal(widget.name,'Most valuable skin');
 assert.equal(overlaySchema.parse({widgets:[...DEFAULT_WIDGETS,widget]}).widgets.at(-1)?.kind,'topSkin');
 const props={players:[],nameOf:(who:{name?:string})=>who.name||'',color:()=>'#5fa8ff'};
 assert.equal(renderToStaticMarkup(createElement(TopSkinCard,{...props,skins:{map:'de_mirage',best:null,seen:2,priced:0,busy:true,lookups:[],currency:'USD'}})),'');
 const html=renderToStaticMarkup(createElement(TopSkinCard,{...props,skins:{map:'de_mirage',seen:1,priced:1,busy:false,lookups:[],currency:'USD',
  best:{item:{key:'k',name:'★ Karambit | Doppler',weapon:'Karambit',skin:'Doppler',phase:'Ruby',rank:7},holder:{steamid:'1',name:'s1mple',team:'T'},usd:5321.4,icon:'https://community.akamai.steamstatic.com/economy/image/x/360fx360f'}}}));
 assert.match(html,/Most valuable skin/);
 assert.match(html,/★ Karambit \| Doppler<em> Ruby<\/em>/);
 assert.match(html,/s1mple/);
 assert.match(html,/\$5,321/);
 assert.match(renderToStaticMarkup(createElement(TopSkinCard,{...props,demo:true})),/Karambit \| Fade/,'the preview shows a sample');
 assert.equal(formatUsd(14.5),'$14.50');
 assert.equal(formatUsd(9000),'$9,000');
});
