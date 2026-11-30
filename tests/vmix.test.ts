import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {parseVmixXml,findInput,planScoutToVmix,overlayInputs,functionPath,vmixConfigSchema,isVmixUrl,VmixBridge} from '../server/vmix';

// The shape of vMix's GET /api answer (trimmed): inputs with number, key, type and title.
const XML=`<vmix><version>27.0.0.49</version><edition>4K</edition><inputs>
<input key="aa-1" number="1" type="Capture" title="Game capture" shortTitle="Game"></input>
<input key="bb-2" number="2" type="Browser" title="http://127.0.0.1:8080/obs" ></input>
<input key="cc-3" number="3" type="Video" title="Break loop &amp; music"></input>
</inputs><active>1</active><preview>3</preview></vmix>`;

test('the vMix state is read from its XML',()=>{
 const state=parseVmixXml(XML)!;
 assert.equal(state.version,'27.0.0.49');assert.equal(state.edition,'4K');
 assert.deepEqual(state.inputs.map(input=>input.title),['Game capture','http://127.0.0.1:8080/obs','Break loop & music']);
 assert.equal(state.active,'1');assert.equal(state.preview,'3');
 assert.equal(parseVmixXml('<html>nope</html>'),undefined);
});

test('an input is found by number, key or title',()=>{
 const state=parseVmixXml(XML)!;
 assert.equal(findInput(state,'3')?.key,'cc-3');
 assert.equal(findInput(state,'bb-2')?.number,'2');
 assert.equal(findInput(state,'break loop & MUSIC')?.number,'3');
 assert.equal(findInput(state,'nope'),undefined);
});

test('a SCOUT scene switches vMix only to a mapped, existing input that is not already on air',()=>{
 const state=parseVmixXml(XML)!;
 const config=vmixConfigSchema.parse({sceneMap:{live:'Game capture',break:'Break loop & music',winner:'Missing'}});
 assert.equal(planScoutToVmix(config,'break',state).input?.number,'3');
 assert.equal(planScoutToVmix(config,'live',state).skip,'already-there');
 assert.equal(planScoutToVmix(config,'winner',state).skip,'unknown-input');
 assert.equal(planScoutToVmix(config,'matchup',state).skip,'unmapped');
 assert.equal(planScoutToVmix({...config,sync:'off'},'break',state).skip,'sync-off');
});

test('the overlay input is the named one, else every browser input showing /obs or /game',()=>{
 const state=parseVmixXml(XML)!;
 assert.deepEqual(overlayInputs(vmixConfigSchema.parse({}),state).map(input=>input.number),['2']);
 assert.deepEqual(overlayInputs(vmixConfigSchema.parse({browserInput:'3'}),state).map(input=>input.number),['3']);
});

test('settings: addresses without credentials, function paths escaped',()=>{
 assert.equal(isVmixUrl('http://10.0.0.5:8088'),true);
 assert.equal(isVmixUrl('http://user:pw@10.0.0.5:8088'),false);
 assert.equal(isVmixUrl('ws://10.0.0.5:8088'),false);
 assert.equal(functionPath('Fade',{Input:'Break loop & music',Duration:500}),'/api/?Function=Fade&Input=Break+loop+%26+music&Duration=500');
 assert.equal(vmixConfigSchema.parse({}).enabled,false);
});

test('the bridge connects, switches with the chosen transition and reloads the overlay',async t=>{
 const calls:string[]=[];let auth='';
 const server=createServer((req,res)=>{calls.push(req.url||'');auth=req.headers.authorization||'';res.end(req.url?.startsWith('/api/?Function')?'Function completed successfully.':XML)});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const port=(server.address() as any).port;
 const bridge=new VmixBridge({pollMs:60_000,credentials:()=>({user:'scout',password:'secret'})});
 t.after(()=>bridge.close());
 bridge.configure(vmixConfigSchema.parse({enabled:true,url:`http://127.0.0.1:${port}`,transition:'Fade',duration:700,sceneMap:{break:'Break loop & music'}}));
 for(let i=0;i<50&&bridge.status().state!=='connected';i++) await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(bridge.status().state,'connected');
 assert.equal(bridge.status().inputs.length,3);
 assert.equal(bridge.status().passwordSet,true);
 assert.equal(auth,'Basic '+Buffer.from('scout:secret').toString('base64'));
 await bridge.onScoutScene('break');
 assert.ok(calls.includes('/api/?Function=Fade&Input=cc-3&Duration=700'),calls.join(' '));
 assert.equal(bridge.status().program,'3');
 assert.deepEqual(await bridge.refreshOverlay(),['http://127.0.0.1:8080/obs']);
 assert.ok(calls.includes('/api/?Function=BrowserReload&Input=bb-2'));
});

test('a vMix that is not there is an error with an explanation, not a crash',async t=>{
 const bridge=new VmixBridge({pollMs:60_000,timeoutMs:300});
 t.after(()=>bridge.close());
 bridge.configure(vmixConfigSchema.parse({enabled:true,url:'http://127.0.0.1:9'}));
 for(let i=0;i<50&&bridge.status().state==='connecting';i++) await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(bridge.status().state,'error');
 assert.ok(bridge.status().message.length>5);
});
