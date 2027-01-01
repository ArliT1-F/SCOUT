import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {WebSocket} from 'ws';
import {Installation} from '../server/beta.js';
import {DEFAULT_PLATFORM_SETTINGS,publicSettings,sanitizeSettings} from '../server/platform.js';
import {platformHost} from './helpers/platform-host.js';

const REVIEWER='reviewer@example.org',OWNER='owner@example.com';
type Host=Awaited<ReturnType<typeof platformHost>>;

/** Neither the field names nor the addresses may appear anywhere in the response. */
function assertPrivate(body:unknown,where:string){
 assert.ok(body,`${where} answered`);const text=JSON.stringify(body);
 for(const secret of ['betaReviewers','updatedBy',REVIEWER,OWNER])assert.equal(text.includes(secret),false,`${where} must not contain ${secret}`);
}
async function signInOwner(host:Host){
 assert.equal((await host.request('/api/beta/apply',{name:'Owner',email:OWNER})).status,200);
 const message=host.emails.find((email:any)=>email.subject==='Your SCOUT closed-beta invitation');assert.ok(message);
 const invite=new URL(message.text.match(/https?:\/\/[^\s]+/)![0]).searchParams.get('invite');
 const signed=await host.request('/api/beta/activate',{invite,password:'long-enough-password'});assert.equal(signed.status,200);return signed.cookie;
}
const saveSettings=(host:Host,cookie:string)=>host.request('/api/platform/admin/settings',{betaReviewers:[REVIEWER],reviewNote:'Wave two',mapRotation:['de_train']},{method:'PUT',cookie});
/** The first message is the connection's own snapshot; the second is the shared heartbeat. */
async function socketMessages(host:Host,count:number){
 const ws=new WebSocket(host.url.replace('http','ws')+'/ws'),messages:any[]=[];
 try{
  await new Promise<void>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('No WebSocket snapshot')),10_000);
   ws.on('error',error=>{clearTimeout(timer);reject(error)});
   ws.on('message',data=>{messages.push(JSON.parse(data.toString()));if(messages.length===count){clearTimeout(timer);resolve()}});
  });
 }finally{ws.terminate()}
 return messages;
}

test('public settings are an explicit list, so a new private field is never published by default',()=>{
 const saved=sanitizeSettings({betaReviewers:[REVIEWER],reviewNote:'Wave two'},DEFAULT_PLATFORM_SETTINGS,OWNER,100);
 const view=publicSettings({...saved,futureSecret:'x'} as typeof saved);
 assert.deepEqual(Object.keys(view).sort(),['applicationsOpen','mapRotation','maxTournamentsPerUser','publicStatsEnabled','reviewNote','updatedAt','version']);
 assert.equal(view.reviewNote,'Wave two');assert.equal(view.version,2);
});

test('a venue host publishes no email from the platform settings over HTTP or WebSocket',async(t)=>{
 const host=await platformHost(t,{SCOUT_BETA_AUTO_APPROVE:'1'});
 const cookie=await signInOwner(host);assert.equal((await saveSettings(host,cookie)).status,200);
 const platformStatus=await host.request('/api/platform/status');
 assert.equal(platformStatus.body.settings.reviewNote,'Wave two');assertPrivate(platformStatus.body,'/api/platform/status');
 const status=await host.request('/api/status');
 assert.deepEqual(status.body.platform.settings.mapRotation,['de_train'],'the match editor still receives the rotation');
 assertPrivate(status.body.platform,'/api/status');
 for(const message of await socketMessages(host,2)){assert.equal(message.platform.settings.version,2);assertPrivate(message.platform,'/ws')}
});

test('the website and device sync publish no email, while the owner still reads and edits both fields',async(t)=>{
 const site=await platformHost(t,{SCOUT_SURFACE:'site',SCOUT_BETA_AUTO_APPROVE:'1'});
 const cookie=await signInOwner(site);
 const saved=await saveSettings(site,cookie);assert.equal(saved.status,200);assert.deepEqual(saved.body.settings.betaReviewers,[REVIEWER]);
 const publicStatus=await site.request('/api/platform/status');
 assert.equal(publicStatus.body.settings.reviewNote,'Wave two');assertPrivate(publicStatus.body,'/api/platform/status');
 const ownStatus=await site.request('/api/platform/status',undefined,{cookie});
 assert.equal(ownStatus.body.isOwner,true);assertPrivate(ownStatus.body.settings,'the signed-in /api/platform/status settings');
 const desk=await site.request('/api/platform/admin',undefined,{cookie});
 assert.deepEqual(desk.body.settings.betaReviewers,[REVIEWER]);assert.equal(desk.body.settings.updatedBy,OWNER);
 assert.equal((await site.request('/api/platform/admin')).status,401);

 const grant=(await site.request('/api/beta/device/start',{label:'Observer',platform:'windows'})).body;
 assert.equal((await site.request('/api/beta/device/approve',{userCode:grant.userCode},{cookie})).status,200);
 const link=(await site.request('/api/beta/device/poll',{deviceCode:grant.deviceCode})).body;
 let credentials:any;
 const venue=await platformHost(t,{SCOUT_PLATFORM_URL:site.url},async directory=>{
  const installation=await new Installation(path.join(directory,'config','beta','installation.json')).load();
  assert.equal(installation.completeLink(link),true);await installation.save();credentials=installation.credentials();
 });
 const sync=await site.request('/api/platform/device/sync',credentials);
 assert.equal(sync.status,200);assert.equal(sync.body.settings.reviewNote,'Wave two');assertPrivate(sync.body,'/api/platform/device/sync');
 assert.equal((await venue.request('/api/beta/link/apply',{})).status,200);
 const venueStatus=await venue.request('/api/status');
 assert.deepEqual(venueStatus.body.platform.settings.mapRotation,['de_train']);assertPrivate(venueStatus.body.platform,'the linked venue /api/status');
});
