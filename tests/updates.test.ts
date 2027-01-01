import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {compareVersions,parseOffer,UpdateManager} from '../server/updates';
import {shellReply,DEFAULT_SHELL_SETTINGS,ShellControl} from '../server/shell';

test('versions compare numerically, a pre-release before its release',()=>{
 assert.equal(compareVersions('0.10.0','0.9.9'),1);
 assert.equal(compareVersions('1.0.0','1.0.0'),0);
 assert.equal(compareVersions('v1.2.0','1.2.0'),0);
 assert.equal(compareVersions('1.2.0-beta.1','1.2.0'),-1);
 assert.equal(compareVersions('1.2.0-beta.10','1.2.0-beta.2'),1);
 assert.equal(compareVersions('0.1.0','0.2.0'),-1);
});

test('only a release-shaped answer is an offer, with an absolute address',()=>{
 const offer=parseOffer({release:{version:'0.2.0',url:'/download/SCOUT-Setup-0.2.0.exe',notes:'n',sha256:'A'.repeat(64),sizeBytes:10,publishedAt:5}},'https://scoutcs2.xyz/api/updates/latest')!;
 assert.equal(offer.url,'https://scoutcs2.xyz/download/SCOUT-Setup-0.2.0.exe');
 assert.equal(offer.sha256,'a'.repeat(64));
 assert.equal(parseOffer({version:'x',url:'/a'},'https://x'),null);
 assert.equal(parseOffer({version:'1.0.0',url:'javascript:alert(1)'},'https://x'),null);
 assert.equal(parseOffer({version:'1.0.0',url:'/a.exe',sha256:'short'},'https://x')!.sha256,null);
});

async function channel(t:any,body:Buffer,advertised?:string){
 const sha=advertised??createHash('sha256').update(body).digest('hex');
 const server=createServer((req,res)=>{
  if(req.url==='/api/updates/latest'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({release:{version:'0.2.0',url:'/download/SCOUT-Setup-0.2.0.exe',notes:'Faster radar',sha256:sha,sizeBytes:body.length,publishedAt:1}}));return}
  if(req.url==='/download/SCOUT-Setup-0.2.0.exe'){res.setHeader('Content-Length',String(body.length));res.end(body);return}
  res.statusCode=404;res.end();
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const dir=await mkdtemp(path.join(tmpdir(),'scout-updates-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const manager=await new UpdateManager({current:'0.1.0',source:`http://127.0.0.1:${(server.address() as any).port}/api/updates/latest`,dir:path.join(dir,'updates'),settingsFile:path.join(dir,'updates.json')}).load();
 return {manager,dir};
}

test('a newer release is offered, downloaded and kept only when its SHA-256 matches',async t=>{
 const installer=Buffer.from('MZ pretend installer '.repeat(1000));
 const {manager}=await channel(t,installer);
 const checked=await manager.check();
 assert.equal(checked.available,true);
 assert.equal(checked.latest?.version,'0.2.0');
 const done=await manager.fetchInstaller();
 assert.equal(done.download.state,'ready');
 assert.equal(done.download.received,installer.length);
 const file=await manager.readyInstaller();
 assert.ok(file?.endsWith('SCOUT-Setup-0.2.0.exe'));
 assert.deepEqual(await readFile(file!),installer);
});

test('a download that does not match the checksum is deleted, never offered for install',async t=>{
 const {manager,dir}=await channel(t,Buffer.from('tampered'),'0'.repeat(64));
 await manager.check();
 const done=await manager.fetchInstaller();
 assert.equal(done.download.state,'failed');
 assert.match(done.download.error||'',/does not match/);
 assert.equal(await manager.readyInstaller(),null);
 assert.deepEqual(await readdir(path.join(dir,'updates')),[],'nothing left behind, not even the partial file');
});

test('the same or an older version is no update; automatic checks can be switched off',async t=>{
 const {manager,dir}=await channel(t,Buffer.from('x'));
 (manager as any).options.current='0.2.0';
 assert.equal((await manager.check()).available,false);
 await assert.rejects(manager.fetchInstaller(),/no newer version/);
 await manager.setAutoCheck(false);
 assert.equal(JSON.parse(await readFile(path.join(dir,'updates.json'),'utf8')).autoCheck,false);
 manager.stop();
});

test('a check that gets no answer is tried again soon; stopping ends the schedule',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'scout-updates-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 let calls=0;
 // The website's host is asleep for the first two checks.
 const sleeping=(async()=>{calls++;if(calls<3) throw new Error('asleep');return Response.json({release:{version:'0.3.0',url:'/a.exe'}})}) as unknown as typeof fetch;
 const manager=new UpdateManager({current:'0.2.0',source:'https://x.test/api/updates/latest',dir,settingsFile:path.join(dir,'updates.json'),fetch:sleeping,firstCheckMs:5,retryMs:5});
 // The schedule is unref'd, so something has to keep the process alive meanwhile.
 const settle=()=>new Promise(resolve=>setTimeout(resolve,150));
 manager.start();await settle();
 assert.equal(calls,3,'two failures retried, then back to every few hours');
 assert.equal(manager.view().available,true);assert.equal(manager.view().error,null);
 calls=0;manager.start();manager.stop();await settle();
 assert.equal(calls,0);
});

test('the shell gets the installer once, with the install command',async()=>{
 assert.match(shellReply(DEFAULT_SHELL_SETTINGS,1,[],'C:\\\\SCOUT\\\\config\\\\updates\\\\SCOUT-Setup-0.2.0.exe'),/^update_installer=C:.*\.exe\ncommand=install-update$/m);
 assert.doesNotMatch(shellReply(DEFAULT_SHELL_SETTINGS,1,[],'bad\npath.exe'),/update_installer/,'a path with a newline is never sent');
 const dir=await mkdtemp(path.join(tmpdir(),'scout-shell-'));
 try{
  const control=new ShellControl(path.join(dir,'shell.json'));
  control.queueInstall('C:\\\\x\\\\updates\\\\a.exe');
  assert.match((await control.heartbeat({})).reply,/command=install-update/);
  assert.doesNotMatch((await control.heartbeat({})).reply,/install-update/,'delivered once');
 }finally{await rm(dir,{recursive:true,force:true})}
});
