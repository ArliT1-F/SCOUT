import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {scrub,ErrorReporter,ReportInbox} from '../server/reports';

test('a report never carries secrets, user names, e-mail or IP addresses',()=>{
 const text='failed for C:\\Users\\Ada Lovelace\\AppData\\Roaming\\SCOUT at /home/ada/scout with token SECRET-TOKEN-123 from ada@example.com 192.168.1.20 ?token=abc&x=1';
 const clean=scrub(text,['SECRET-TOKEN-123']);
 for(const leak of ['Ada Lovelace','/home/ada','SECRET-TOKEN-123','ada@example.com','192.168.1.20','token=abc']) assert.equal(clean.includes(leak),false,leak);
 assert.match(clean,/C:\\Users\\~\\AppData/);
 assert.match(clean,/\/home\/~\/scout/);
});

async function harness(t:any,enabled:boolean){
 const received:any[]=[];
 const server=createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{received.push(JSON.parse(body));res.statusCode=202;res.end('{}')})});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>server.close());
 const dir=await mkdtemp(path.join(tmpdir(),'scout-reports-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const reporter=await new ErrorReporter({endpoint:`http://127.0.0.1:${(server.address() as any).port}/api/reports`,version:'0.2.0',platform:'win32',settingsFile:path.join(dir,'reports.json'),secrets:()=>['hunter2-secret'],flushMs:60_000}).load();
 t.after(()=>reporter.stop());
 if(enabled) await reporter.setEnabled(true);
 return {reporter,received,dir};
}

test('reports are off until switched on: nothing is collected or sent',async t=>{
 const {reporter,received}=await harness(t,false);
 reporter.capture('host',new Error('boom'));
 assert.equal(await reporter.flush(),0);
 assert.equal(received.length,0);
 assert.equal(reporter.view().pending,0);
});

test('switched on: errors are scrubbed, duplicates counted, and sent in a batch',async t=>{
 const {reporter,received,dir}=await harness(t,true);
 assert.equal(JSON.parse(await readFile(path.join(dir,'reports.json'),'utf8')).enabled,true);
 const error=new Error('could not read hunter2-secret');
 reporter.capture('host',error);reporter.capture('host',error);reporter.capture('panel','Script error');
 assert.equal(await reporter.flush(),2);
 const sent=received[0].reports;
 assert.equal(sent.length,2);
 assert.equal(sent[0].count,2,'the same error twice is one report with a count');
 assert.equal(sent[0].message.includes('hunter2-secret'),false);
 assert.equal(sent[0].version,'0.2.0');
 // Sent recently: not sent again straight away.
 reporter.capture('host',error);
 assert.equal(await reporter.flush(),0);
 await reporter.setEnabled(false);
 reporter.capture('host',new Error('after'));
 assert.equal(reporter.view().pending,0);
});

test('the website inbox keeps a bounded, newest-first list',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'scout-inbox-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const inbox=new ReportInbox(path.join(dir,'reports.jsonl'),3);
 const report=(message:string)=>({source:'host' as const,message,stack:'',version:'1',platform:'win32',count:1,firstAt:1,lastAt:1});
 await inbox.add([report('a'),report('b')]);
 await inbox.add([report('c'),report('d')]);
 assert.deepEqual((await inbox.list()).map(item=>item.message),['d','c','b'],'at most three kept, newest first');
});
