import {test} from 'node:test';
import assert from 'node:assert/strict';
import {winProbability,teamEconomy,lossBonusFor,classifyMoney,roundHistory,parseRoundWin,HighlightTracker,HIGHLIGHT_MS} from '../server/insights';
import type {MatchState,PlayerState} from '../server/state';

const p=(id:string,team:'CT'|'T',o:{health?:number;equip?:number;money?:number;kit?:boolean;kills?:number}={}):PlayerState=>({steamid:id,name:'p'+id,team,
 state:{health:o.health??100,armor:100,money:o.money??0,round_kills:o.kills??0,equip_value:o.equip??4500,defusekit:o.kit},weapons:{},match_stats:{kills:0,deaths:0,assists:0}} as PlayerState);
const five=(team:'CT'|'T',o={})=>[1,2,3,4,5].map(n=>p(team+n,team,o));
const match=(list:PlayerState[],extra:Partial<MatchState>={}):MatchState=>({map:{name:'de_mirage',phase:'live',round:5,team_ct:{name:'A',score:3},team_t:{name:'B',score:2}},round:{phase:'live'},allplayers:Object.fromEntries(list.map(x=>[x.steamid,x])),...extra});

test('win probability: even sides are a coin flip, numbers favour the bigger side',()=>{
 const even=winProbability(match([...five('CT'),...five('T')]))!;
 assert.equal(even.CT,0.5);assert.equal(even.T,0.5);
 const fiveFour=winProbability(match([...five('CT'),...five('T').slice(0,4)]))!;
 assert.ok(fiveFour.CT>0.6&&fiveFour.CT<0.8,`5v4 ≈ 0.6-0.8, got ${fiveFour.CT}`);
 const rich=winProbability(match([...five('CT',{equip:5500}),...five('T',{equip:800})]))!;
 assert.ok(rich.CT>0.65,'rifles beat pistols');
 const hurt=winProbability(match([...five('CT',{health:20}),...five('T')]))!;
 assert.ok(hurt.CT<0.3,'low health matters');
 assert.equal(fiveFour.CT+fiveFour.T,1);
});

test('win probability: eliminations and the bomb decide rounds',()=>{
 assert.deepEqual(winProbability(match([...five('CT'),...five('T',{health:0})])),{CT:1,T:0,decided:true,reason:'T side eliminated'});
 assert.equal(winProbability(match([...five('CT',{health:0}),...five('T')]))!.CT,0);
 const planted=(fuse:number,kit=false,extra={})=>winProbability(match([...five('CT',{kit}),...five('T')],{bomb:{state:'planted',countdown:String(fuse)},...extra}))!;
 assert.ok(planted(35).T>0.65,'a plant favours T');
 assert.ok(planted(12).T>planted(35).T,'more as the fuse burns');
 assert.equal(planted(8).CT,0.02,'no kit, 8 s: cannot be defused');
 assert.ok(planted(8,true).CT>0.02,'with a kit, 8 s is still possible');
 const lastT=winProbability(match([...five('CT'),...five('T',{health:0})],{bomb:{state:'planted',countdown:'30'}}))!;
 assert.equal(lastT.CT,0.9,'Ts dead but the bomb is down: CT still has to defuse');
 const defusing=winProbability(match([...five('CT',{kit:true}),...five('T').slice(0,2)],{bomb:{state:'defusing',countdown:'20'}}))!;
 assert.ok(defusing.CT>=0.8);
 assert.deepEqual(winProbability(match([...five('CT'),...five('T')],{bomb:{state:'exploded'}}))?.T,1);
 const over=winProbability(match([...five('CT'),...five('T')],{round:{phase:'over',win_team:'T'}}))!;
 assert.deepEqual([over.T,over.decided],[1,true]);
});

test('win probability: an unplanted round running out of time leans CT',()=>{
 const even=(left:number)=>winProbability(match([...five('CT'),...five('T')],{phase_countdowns:{phase:'live',phase_ends_in:String(left)}}))!;
 assert.equal(even(60).CT,0.5);
 assert.ok(even(10).CT>0.75);
});

test('economy: loss bonus, buy type now and the next-round forecast',()=>{
 assert.deepEqual([0,1,2,3,4,9].map(lossBonusFor),[1400,1900,2400,2900,3400,3400]);
 assert.equal(classifyMoney(5000,'CT'),'full');assert.equal(classifyMoney(4400,'CT'),'force');assert.equal(classifyMoney(4400,'T'),'full');assert.equal(classifyMoney(1500,'T'),'eco');
 const state=match([...five('T',{money:1200,equip:200})],{map:{name:'de_mirage',phase:'live',round:5,team_ct:{name:'A',score:4},team_t:{name:'B',score:1,consecutive_round_losses:2} as any}});
 const t=teamEconomy(state,'T')!;
 assert.equal(t.totalMoney,6000);assert.equal(t.avgMoney,1200);
 assert.equal(t.now,'eco');
 assert.equal(t.lossBonus,2400,'third loss in a row');
 assert.deepEqual(t.ifLose,{avgMoney:3600,buy:'force'});
 assert.deepEqual(t.ifWin,{avgMoney:4450,buy:'full'});
 assert.equal(teamEconomy(match([...five('CT')],{map:{name:'x',phase:'live',round:0,team_ct:{name:'A',score:0},team_t:{name:'B',score:0}}}),'CT')!.now,'pistol');
 assert.equal(teamEconomy(match([...five('CT')],{map:{name:'x',phase:'live',round:11,team_ct:{name:'A',score:0},team_t:{name:'B',score:0}}}),'CT',{mr:12})!.ifWin.buy,'pistol','after round 12 the second half starts with pistols');
 assert.equal(teamEconomy(match(five('CT')),'T'),undefined);
});

test('round history comes from map.round_wins, complete and in order',()=>{
 assert.deepEqual(parseRoundWin('t_win_bomb'),{winner:'T',how:'bomb'});
 assert.deepEqual(parseRoundWin('CT_WIN_DEFUSE'),{winner:'CT',how:'defuse'});
 assert.equal(parseRoundWin('draw'),undefined);
 assert.deepEqual(parseRoundWin('t'),{winner:'T',how:'unknown'},'older recordings write a bare side');
 const state=match([],{map:{name:'de_nuke',phase:'live',round:4,team_ct:{name:'A',score:2},team_t:{name:'B',score:2},round_wins:{'3':'ct_win_time','1':'ct_win_elimination','2':'t_win_bomb','4':'nonsense'}} as any});
 assert.deepEqual(roundHistory(state),[{round:1,winner:'CT',how:'elimination'},{round:2,winner:'T',how:'bomb'},{round:3,winner:'CT',how:'time'}]);
});

test('highlights: a multi-kill once per count, a clutch and the clutch won',()=>{
 const tracker=new HighlightTracker();
 const at=(list:PlayerState[],round:Partial<NonNullable<MatchState['round']>>={phase:'live'})=>match(list,{round:round as any});
 assert.deepEqual(tracker.observe(at([...five('CT'),...five('T')]),0),[]);
 const three=tracker.observe(at([p('CT1','CT',{kills:3}),...five('CT').slice(1),...five('T').slice(0,2)]),100);
 assert.deepEqual(three.map(h=>[h.kind,h.kills]),[['multikill',3]]);
 assert.equal(tracker.observe(at([p('CT1','CT',{kills:3}),...five('CT').slice(1),...five('T').slice(0,2)]),200).length,0,'announced once');
 // One CT left against two T: a clutch.
 const clutch=tracker.observe(at([p('CT1','CT',{kills:3}),...five('CT',{health:0}).slice(1),...five('T').slice(0,2)]),300);
 assert.deepEqual(clutch.map(h=>[h.kind,h.side,h.versus]),[['clutch','CT',2]]);
 const ace=tracker.observe(at([p('CT1','CT',{kills:5}),...five('CT',{health:0}).slice(1)],{phase:'over',win_team:'CT'}),400);
 assert.deepEqual(ace.map(h=>[h.kind,h.kills??h.versus]),[['multikill',5],['clutch-won',2]]);
 assert.equal(tracker.recent(400).length,4);
 assert.equal(tracker.recent(400+HIGHLIGHT_MS+300).length,0,'they fade');
});

test('a round end without win_team takes the winner and the reason from round_wins',async()=>{
 const {EventTracker}=await import('../server/events');
 const tracker=new EventTracker();
 tracker.observe(match([...five('CT'),...five('T')],{map:{name:'de_nuke',phase:'live',round:3,team_ct:{name:'A',score:1},team_t:{name:'B',score:2}} as any}),0);
 const {ended}=tracker.observe(match([...five('CT'),...five('T')],{round:{phase:'over'},map:{name:'de_nuke',phase:'live',round:3,team_ct:{name:'A',score:2},team_t:{name:'B',score:2},round_wins:{'3':'ct_win_time'}} as any}),1000);
 assert.equal(ended?.winner,'CT');
 assert.equal(ended?.reason,'time');
});
