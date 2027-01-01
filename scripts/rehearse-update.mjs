#!/usr/bin/env node
// Proves on a real Windows machine that one installer updates itself to the next.
//
//   node scripts/rehearse-update.mjs --current <SCOUT-Setup-A.exe> --next <SCOUT-Setup-B.exe>
//
// It installs A silently, starts the SCOUT app, points its update check at a local copy of the website's
// release channel that offers B, and presses the same three buttons an operator would: check, download,
// install. It passes when the app comes back by itself running B, with the port and CS2 token it had.
//
// This really installs SCOUT for the current user, so run it on a throwaway machine. The release
// workflow (.github/workflows/release.yml) does, for every installer it builds.
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream,existsSync,openSync,readFileSync,readdirSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';

const argument=name=>{const index=process.argv.indexOf(name);return index<0?'':path.resolve(process.argv[index+1]||'')};
const current=argument('--current'),next=argument('--next');
const versionOf=file=>/SCOUT-Setup-(.+)\.exe$/i.exec(path.basename(file))?.[1]||'';
if(process.platform!=='win32'||!existsSync(current)||!existsSync(next)||!versionOf(current)||!versionOf(next)){
  console.error('Usage, on Windows: node scripts/rehearse-update.mjs --current SCOUT-Setup-A.exe --next SCOUT-Setup-B.exe');
  process.exit(1);
}
const data=path.join(process.env.APPDATA,'SCOUT');
if(existsSync(path.join(data,'app-root.txt'))&&!process.env.CI){
  console.error('SCOUT is already installed for this user. Run the rehearsal on a throwaway machine.');
  process.exit(1);
}
const value=name=>readFileSync(path.join(data,name),'utf8').trim();
// The app writes its own log to stderr; an update's relaunched app inherits nothing, so this is A's half.
const shellLog=path.join(tmpdir(),'scout-shell-rehearsal.log');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function until(what,seconds,probe){
  const deadline=Date.now()+seconds*1000;
  let last='';
  while(Date.now()<deadline){
    last='';
    try{const result=await probe();if(result) return result}catch(error){last=error.message}
    await sleep(1000);
  }
  throw new Error(`${what} did not happen within ${seconds} seconds${last?` (${last})`:''}.`);
}

const installer=createHash('sha256').update(readFileSync(next)).digest('hex');
const channel=createServer((request,response)=>{
  if(request.url==='/api/updates/latest'){
    response.setHeader('Content-Type','application/json');
    response.end(JSON.stringify({release:{version:versionOf(next),url:'/installer.exe',notes:'Rehearsal',sha256:installer,sizeBytes:statSync(next).size}}));
  }else if(request.url==='/installer.exe'){
    response.setHeader('Content-Length',statSync(next).size);
    createReadStream(next).pipe(response);
  }else{response.statusCode=404;response.end()}
});

let base='';
const post=async route=>{
  const response=await fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  const body=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(`${route} answered ${response.status}: ${body.error||''}`);
  return body;
};
const running=async version=>{
  const answer=(await (await fetch(base+'/healthz')).json()).version;
  if(answer!==version) throw new Error(`the host says it is version ${answer}`);
  return true;
};

async function rehearse(){
  await new Promise(resolve=>channel.listen(0,'127.0.0.1',resolve));
  console.log(`1. Installing ${path.basename(current)}`);
  const installed=spawnSync(current,['/SILENT','/SUPPRESSMSGBOXES','/NORESTART'],{stdio:'inherit',timeout:5*60_000});
  if(installed.status!==0) throw new Error(`The installer ended with ${installed.status??installed.error?.message??installed.signal}.`);
  base=`http://127.0.0.1:${value('port.txt')}`;
  const kept={port:value('port.txt'),token:value('gsi_token.txt')};

  console.log('2. Starting the SCOUT app');
  spawn(path.join(value('app-root.txt'),'host','scout-shell.exe'),['--url',base+'/game'],{
    detached:true,stdio:['ignore','ignore',openSync(shellLog,'w')],
    env:{...process.env,SCOUT_UPDATE_URL:`http://127.0.0.1:${channel.address().port}/api/updates/latest`},
  }).unref();
  await until(`SCOUT ${versionOf(current)} answering`,120,()=>running(versionOf(current)));

  console.log('3. Check, download, install');
  const offer=await post('/api/updates/check');
  if(!offer.available||offer.latest.version!==versionOf(next)) throw new Error(`No update was offered: ${JSON.stringify(offer)}`);
  const downloaded=await post('/api/updates/download');
  if(downloaded.download.state!=='ready') throw new Error(`The download was not kept: ${JSON.stringify(downloaded.download)}`);
  // Refused until the desktop app has checked in with the host.
  await until('The app accepting the update',60,()=>post('/api/updates/install'));

  console.log('4. Waiting for SCOUT to come back');
  await until(`SCOUT ${versionOf(next)} answering`,240,()=>running(versionOf(next)));
  if(value('port.txt')!==kept.port||value('gsi_token.txt')!==kept.token) throw new Error('The update changed the port or the CS2 token.');
  console.log(`SCOUT updated itself from ${versionOf(current)} to ${versionOf(next)} and kept its port and CS2 token.`);
}

function printLogs(){
  const files=[path.join(data,'scout-host.log'),shellLog,
    ...readdirSync(tmpdir()).filter(name=>/^Setup Log .*\.txt$/.test(name)).map(name=>path.join(tmpdir(),name))];
  for(const file of files) if(existsSync(file))
    console.error(`\n--- ${file}\n${readFileSync(file,'utf8').split(/\r?\n/).slice(-60).join('\n')}`);
}

try{await rehearse()}
catch(error){console.error(`\nThe update rehearsal failed: ${error.message}`);printLogs();process.exitCode=1}
finally{
  spawnSync('taskkill',['/IM','scout-shell.exe','/T','/F'],{stdio:'ignore'});
  channel.close();channel.closeAllConnections();
}
