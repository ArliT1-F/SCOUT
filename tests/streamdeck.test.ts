import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {WebSocketServer} from 'ws';
import {ACTION,normalizeHost,requestFor,viewFor} from '../streamdeck/src/scout';
import {startPlugin} from '../streamdeck/src/plugin';

test('the address is normalized, and one with credentials is refused',()=>{
 assert.equal(normalizeHost(''),'http://127.0.0.1:8080');
 assert.equal(normalizeHost('192.168.1.50:8080/panel'),'http://192.168.1.50:8080');
 assert.equal(normalizeHost('https://scout.lan/'),'https://scout.lan');
 assert.equal(normalizeHost('http://a:b@host'),null);
});

test('each key sends the remote action it stands for',()=>{
 assert.deepEqual(requestFor(ACTION.scene,{scene:'break'})?.body,{action:'scene:break'});
 assert.equal(requestFor(ACTION.scene,{}),null,'a key without a scene does nothing');
 assert.equal(requestFor(ACTION.scene,{scene:'nope'}),null);
 assert.deepEqual(requestFor(ACTION.toggle,{control:'winProbability'})?.body,{action:'toggle:winProbability'});
 assert.deepEqual(requestFor(ACTION.overlay,{})?.body,{action:'desktop:overlay'});
 assert.deepEqual(requestFor(ACTION.radarWindow,{})?.body,{action:'desktop:radar'});
 assert.deepEqual(requestFor(ACTION.breakTimer,{minutes:3})?.body,{action:'break.start',minutes:3});
 assert.deepEqual(requestFor(ACTION.breakTimer,{minutes:3},{controls:{scene:'break',breakEndsAt:Date.now()+60000}})?.body,{action:'break.stop'},'a running break is stopped');
 assert.equal(requestFor(ACTION.control,{})?.path,'/api/lease');
});

test('keys light up for what is on air',()=>{
 const state={controls:{scene:'break',radar:true,breakEndsAt:1_000+95_000},shell:{overlay:false,radarWindow:true,connected:true},lease:{holder:'Deck',mine:true}};
 assert.deepEqual(viewFor(ACTION.scene,{scene:'break'},state),{state:1,title:'Break'});
 assert.deepEqual(viewFor(ACTION.scene,{scene:'live'},state),{state:0,title:'Live'});
 assert.equal(viewFor(ACTION.toggle,{control:'radar'},state).state,1);
 assert.deepEqual(viewFor(ACTION.overlay,{},state),{state:0,title:'Overlay\nOFF'});
 assert.equal(viewFor(ACTION.radarWindow,{},state).state,1);
 assert.deepEqual(viewFor(ACTION.breakTimer,{},state,1_000),{state:1,title:'1:35'},'the countdown shows on the key');
 assert.deepEqual(viewFor(ACTION.control,{},state),{state:1,title:'In\ncontrol'});
 assert.deepEqual(viewFor(ACTION.scene,{scene:'live'},null),{state:0,title:'OFFLINE'});
});

test('the manifest names every action the plugin handles, with icons for both states',()=>{
 const manifest=JSON.parse(readFileSync('streamdeck/com.scoutcs2.broadcast.sdPlugin/manifest.json','utf8'));
 assert.equal(manifest.SDKVersion,2);assert.equal(manifest.CodePath,'bin/plugin.js');
 assert.deepEqual(manifest.Actions.map((action:any)=>action.UUID).sort(),Object.values(ACTION).sort());
 for(const action of manifest.Actions) for(const state of action.States){
  assert.ok(readFileSync(`streamdeck/com.scoutcs2.broadcast.sdPlugin/${state.Image}.png`).length>100,state.Image);
  assert.ok(readFileSync(`streamdeck/com.scoutcs2.broadcast.sdPlugin/${state.Image}@2x.png`).length>100,state.Image+'@2x');
 }
});

test('end to end: Stream Deck → plugin → SCOUT, with the Producer token as a header',async t=>{
 // A SCOUT host that records what it is asked.
 const hits:{method:string;url:string;token?:string;body?:any}[]=[];
 let scene='live';
 const scout=createServer((req,res)=>{
  let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
   const parsed=body?JSON.parse(body):undefined;
   hits.push({method:req.method||'',url:req.url||'',token:req.headers['x-scout-token'] as string,body:parsed});
   res.setHeader('Content-Type','application/json');
   if(req.url==='/api/remote/action'){if(parsed?.action?.startsWith('scene:')) scene=parsed.action.slice(6);res.end('{"ok":true}');return}
   res.end(JSON.stringify({controls:{scene},shell:{overlay:true,connected:true},lease:{holder:null}}));
  });
 });
 await new Promise<void>(resolve=>scout.listen(0,'127.0.0.1',resolve));
 t.after(()=>scout.close());
 // The Stream Deck app's side of the plugin socket.
 const deck=new WebSocketServer({port:0,host:'127.0.0.1'});
 await new Promise(resolve=>deck.once('listening',resolve));
 t.after(()=>deck.close());
 const received:any[]=[];
 const connected=new Promise<any>(resolve=>deck.on('connection',socket=>{socket.on('message',data=>received.push(JSON.parse(String(data))));resolve(socket)}));
 const plugin=startPlugin(['-port',String((deck.address() as any).port),'-pluginUUID','plugin-1','-registerEvent','registerPlugin']);
 t.after(()=>plugin.stop());
 const socket=await connected;
 const until=async(check:()=>boolean,what:string)=>{for(let i=0;i<100&&!check();i++) await new Promise(resolve=>setTimeout(resolve,20));assert.ok(check(),what)};
 await until(()=>received.some(m=>m.event==='registerPlugin'&&m.uuid==='plugin-1'),'the plugin registers');
 await until(()=>received.some(m=>m.event==='getGlobalSettings'),'and asks for the shared settings');
 socket.send(JSON.stringify({event:'didReceiveGlobalSettings',payload:{settings:{host:`127.0.0.1:${(scout.address() as any).port}`,token:'producer-token'}}}));
 socket.send(JSON.stringify({event:'willAppear',action:ACTION.scene,context:'key-1',payload:{settings:{scene:'break'}}}));
 await until(()=>received.some(m=>m.event==='setTitle'&&m.context==='key-1'&&m.payload.title==='Break'),'the key shows its scene');
 socket.send(JSON.stringify({event:'keyDown',action:ACTION.scene,context:'key-1',payload:{settings:{scene:'break'}}}));
 await until(()=>hits.some(hit=>hit.url==='/api/remote/action'),'the press reaches SCOUT');
 const press=hits.find(hit=>hit.url==='/api/remote/action')!;
 assert.deepEqual(press.body,{action:'scene:break'});
 assert.equal(press.token,'producer-token','the token travels as a header');
 assert.ok(hits.every(hit=>!hit.url.includes('producer-token')),'never in a URL');
 await until(()=>received.some(m=>m.event==='showOk'&&m.context==='key-1'),'the key confirms');
 await until(()=>received.some(m=>m.event==='setState'&&m.context==='key-1'&&m.payload.state===1),'and lights up: the scene is on air');
});
