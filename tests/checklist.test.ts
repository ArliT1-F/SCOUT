import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildChecklist,checklistProgress} from '../src/checklist-model';

const base={hostConnected:true,lastSeen:0,now:10_000,ticks:{} as Record<string,boolean>};
const config:any={event:{name:'Campus Cup'},maps:[{name:'de_mirage'}],teams:[{name:'Vertex',players:[{name:'a'}]},{name:'Parallax',players:[{name:'b'}]}]};

test('the checklist walks the whole match in three phases and points at where each step is done',()=>{
 const steps=buildChecklist({...base});
 assert.deepEqual([...new Set(steps.map(step=>step.phase))],['Before the event','Connect','Going live']);
 assert.equal(steps.find(step=>step.id==='teams')?.status,'todo');
 assert.equal(steps.find(step=>step.id==='teams')?.section,'Teams & players');
 for(const step of steps) assert.ok(step.section&&step.how.length>20,step.id);
});

test('steps SCOUT can see tick themselves; the rest wait for the operator',()=>{
 const steps=buildChecklist({...base,config,scene:'live',leaseMine:true,canControl:true,desktopConnected:true,ticks:{design:true}});
 const status=(id:string)=>steps.find(step=>step.id===id)?.status;
 assert.equal(status('teams'),'done');assert.equal(status('match'),'done');
 assert.equal(status('design'),'done','ticked by the operator');
 assert.equal(status('preview'),'todo','nobody ticked it');
 assert.equal(status('live'),'done');assert.equal(status('control'),'done');assert.equal(status('desktop'),'done');
 // OBS connected: the output step ticks itself instead of waiting for a tick.
 const withObs=buildChecklist({...base,obs:{state:'connected'} as any});
 assert.deepEqual([withObs.find(step=>step.id==='output')?.kind,withObs.find(step=>step.id==='output')?.status],['auto','done']);
});

test('optional steps do not hold back "ready"',()=>{
 const steps=buildChecklist({...base,config}).map(step=>step.optional?step:{...step,status:'done' as const});
 assert.equal(checklistProgress(steps).complete,true);
 assert.equal(steps.find(step=>step.id==='desktop')?.optional,true);
});
