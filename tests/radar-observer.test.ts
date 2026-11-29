import {test} from 'node:test';
import assert from 'node:assert/strict';
import {calibrationFor,radarPoints,radarDisplay,levelOf,RadarMoments,radarAdvisory,autoZoom,FULL_VIEW,DEFAULT_RADAR_DISPLAY,SHOT_MS,HURT_MS} from '../src/radar';
import type {MatchState,PlayerState} from '../server/state';

// The observer radar's features, built in SCOUT from the game data CS2 already sends.
const player=(steamid:string,team:'CT'|'T',extra:Partial<PlayerState>&{health?:number}={}):PlayerState=>({
 steamid,name:'p'+steamid,team,observer_slot:Number(steamid)%10,position:'0, 0, 0',forward:'0',
 state:{health:extra.health??100,armor:0,money:0,round_kills:0,...(extra.state||{})},
 weapons:extra.weapons||{weapon_0:{name:'weapon_ak47',type:'Rifle',state:'active',ammo_clip:30}},
 match_stats:{kills:0,deaths:0,assists:0},...extra,
} as PlayerState);
const state=(players:PlayerState[],extra:Partial<MatchState>={}):MatchState=>({map:{name:'de_nuke',phase:'live',round:3,team_ct:{name:'A',score:0},team_t:{name:'B',score:0}},allplayers:Object.fromEntries(players.map(p=>[p.steamid,p])),...extra});
const nuke=calibrationFor({maps:{de_nuke:{posX:-3453,posY:2887,scale:7}}},'de_nuke')!;

test('Nuke and Vertigo know their lower floor without any configuration',()=>{
 assert.deepEqual(nuke.levels,[{name:'lower',belowZ:-495}]);
 assert.deepEqual(calibrationFor({maps:{de_vertigo:{posX:-3168,posY:1762,scale:4}}},'de_vertigo')!.levels,[{name:'lower',belowZ:11700}]);
 assert.equal(calibrationFor({maps:{de_mirage:{posX:-3230,posY:1713,scale:5}}},'de_mirage')!.levels,undefined);
 assert.equal(levelOf(-600,nuke.levels),'lower');
 assert.equal(levelOf(-100,nuke.levels),'');
 assert.equal(levelOf(undefined,nuke.levels),'');
 const custom=calibrationFor({maps:{de_nuke:{posX:-3453,posY:2887,scale:7,levels:[{name:'lower',belowZ:-400,image:'uploads/radars/lower.png'}]}}},'de_nuke')!;
 assert.deepEqual(custom.levels,[{name:'lower',belowZ:-400,image:'uploads/radars/lower.png'}]);
});

test('dots carry the slot number, floor, flash, bomb and height',()=>{
 const s=state([
  player('1','CT',{position:'0, 0, -600',state:{flashed:255} as any}),
  player('2','T',{position:'0, 0, 0',weapons:{weapon_0:{name:'weapon_c4',type:'C4',state:'holstered'}}}),
  player('3','T',{position:'0, 0, 0',state:{flashed:120} as any}),
 ]);
 const {dots}=radarPoints(s,nuke);
 const byId=Object.fromEntries(dots.map(dot=>[dot.steamid,dot]));
 assert.equal(byId['1'].slot,1);
 assert.equal(byId['1'].level,'lower');
 assert.equal(byId['1'].z,-600);
 assert.equal(byId['1'].flashed,true,'a white screen is flashed');
 assert.equal(byId['3'].flashed,false,'a partial flash is not');
 assert.equal(byId['2'].bomb,true,'the C4 in the weapons is the carrier');
 // When GSI names the carrier in the bomb block, that is the answer.
 const named=radarPoints({...s,bomb:{state:'carried',player:'3'}},nuke).dots;
 assert.deepEqual(named.filter(dot=>dot.bomb).map(dot=>dot.steamid),['3']);
 assert.deepEqual(radarPoints({...s,bomb:{state:'dropped'}},nuke).dots.filter(dot=>dot.bomb).length,0,'a dropped bomb has no carrier');
});

test('shooting is a magazine that lost rounds; damage is health that went down',()=>{
 const moments=new RadarMoments();
 moments.observe(state([player('1','CT'),player('2','T')]),1000);
 moments.observe(state([
  player('1','CT',{weapons:{w:{name:'weapon_ak47',type:'Rifle',state:'active',ammo_clip:27}}}),
  player('2','T',{health:64}),
 ]),1100);
 assert.equal(moments.shooting('1',1100),true);
 assert.equal(moments.shooting('1',1100+SHOT_MS),false,'the muzzle flash is a moment');
 assert.equal(moments.damaged('2',1150),true);
 assert.equal(moments.damaged('2',1100+HURT_MS),false);
 assert.equal(moments.shooting('2',1100),false);
 // A reload or a weapon switch is not a shot.
 moments.observe(state([player('1','CT',{weapons:{w:{name:'weapon_ak47',type:'Rifle',state:'active',ammo_clip:30}}}),player('2','T',{health:64})]),2000);
 moments.observe(state([player('1','CT',{weapons:{w:{name:'weapon_deagle',type:'Pistol',state:'active',ammo_clip:5}}}),player('2','T',{health:64})]),2100);
 assert.equal(moments.shooting('1',2100),false);
 // A new round starts over: full health again is not read as anything.
 const next=state([player('1','CT'),player('2','T')]);next.map!.round=4;
 moments.observe(next,3000);
 assert.equal(moments.damaged('2',3000),false);
});

test('height is placed between the lowest and highest seen on this map',()=>{
 const moments=new RadarMoments();
 assert.equal(moments.height(0),undefined,'nothing seen yet');
 moments.observe(state([player('1','CT',{position:'0, 0, -800'}),player('2','T',{position:'0, 0, 200'})]),0);
 assert.equal(moments.height(-800),0);
 assert.equal(moments.height(200),1);
 assert.equal(moments.height(-300),0.5);
});

test('advisories: defusing beats planting beats a clutch',()=>{
 const players=[player('1','CT'),player('2','CT'),player('3','T'),player('4','T',{health:0})];
 assert.equal(radarAdvisory(state(players)).kind,'sole','one T alive against two CTs');
 assert.equal(radarAdvisory(state(players)).steamid,'3');
 assert.equal(radarAdvisory(state(players)).slot,3);
 assert.equal(radarAdvisory(state(players,{bomb:{state:'planting',player:'3'}})).kind,'plant');
 assert.equal(radarAdvisory(state(players,{bomb:{state:'defusing',player:'2'}})).steamid,'2');
 assert.equal(radarAdvisory(state([player('1','CT'),player('2','CT'),player('3','T'),player('4','T')])).kind,'none');
 assert.equal(radarAdvisory(state([player('1','CT'),player('3','T',{health:0})])).kind,'none','a round that is over is no clutch');
 assert.equal(radarAdvisory(state([player('1','CT'),player('3','T')])).side,'T','a 1v1 points at the T side');
});

test('autozoom closes in on concentrated action and stays inside the map',()=>{
 assert.deepEqual(autoZoom([]),FULL_VIEW);
 assert.deepEqual(autoZoom([{u:0.05,v:0.1},{u:0.95,v:0.9}]),FULL_VIEW,'spread-out players: no zoom');
 const close=autoZoom([{u:0.5,v:0.5},{u:0.55,v:0.52}]);
 assert.equal(close.zoom,2.5,'never past the zoom limit');
 const corner=autoZoom([{u:0.02,v:0.03},{u:0.1,v:0.12}]);
 assert.ok(corner.cx>=0.5/corner.zoom-1e-9&&corner.cy>=0.5/corner.zoom-1e-9,'the view does not leave the map');
 const pair=autoZoom([{u:0.3,v:0.4},{u:0.6,v:0.5}],{padding:0.1});
 assert.equal(pair.zoom,2,'0.3 of spread plus padding is half the map');
 assert.deepEqual({cx:pair.cx,cy:pair.cy},{cx:0.45,cy:0.45});
});

test('display settings fall back to defaults field by field',()=>{
 assert.deepEqual(radarDisplay(undefined),DEFAULT_RADAR_DISPLAY);
 const display=radarDisplay({display:{background:'transparent',opacity:2,autozoom:true,zIndicator:'scale',advisories:'yes'}});
 assert.equal(display.background,'transparent');
 assert.equal(display.opacity,1);
 assert.equal(display.autozoom,true);
 assert.equal(display.zIndicator,'scale');
 assert.equal(display.advisories,true,'a non-boolean keeps the default');
 assert.equal(radarDisplay({display:{background:'red; x'}}).background,DEFAULT_RADAR_DISPLAY.background);
});
