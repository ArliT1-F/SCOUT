import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {cs2Connection,CFG_FILE,CS2_DIR_FILE,Cs2FolderError,DEFAULT_GSI_TOKEN,findCs2CfgDirs,GSI_TOKEN_FILE,gsiCfg,libraryFoldersFromVdf,reportCs2Folder,resolveCs2Dir} from '../server/cs2';

// Connect CS2: finding CS2 the way the installer does, and writing its connection file with this
// host's own token and port, so an operator never opens a folder.

test('the generated file is the shipped template with the token and port filled in',()=>{
 const template=readFileSync(new URL('../config/gamestate_integration_overlay.cfg',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 assert.equal(gsiCfg(DEFAULT_GSI_TOKEN,8080),template.endsWith('\n')?template:template+'\n');
 const custom=gsiCfg('abc123',9001);
 assert.match(custom,/"uri" "http:\/\/127\.0\.0\.1:9001\/gsi"/);
 assert.match(custom,/"auth" \{ "token" "abc123" \}/);
});

test('Steam library folders are read in both vdf formats',()=>{
 const vdf=`"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"label"\t\t""\n\t}\n\t"1"\t\t"D:\\\\Games\\\\SteamLibrary"\n\t"contentid"\t\t"123"\n}`;
 assert.deepEqual(libraryFoldersFromVdf(vdf),['C:\\Program Files (x86)\\Steam','D:\\Games\\SteamLibrary']);
});

test('CS2 is found in the Steam folder from the registry and in a second library',async()=>{
 const steam='C:\\Program Files (x86)\\Steam',library='D:\\Games\\SteamLibrary';
 const cfg=(root:string)=>path.win32.join(root,'steamapps','common','Counter-Strike Global Offensive','game','csgo','cfg');
 const present=new Set([cfg(library)]);
 const found=await findCs2CfgDirs({platform:'win32',env:{},home:'C:\\Users\\op',steamRoots:async()=>['c:/program files (x86)/steam',''],
  exists:file=>present.has(file),// Windows paths are case-insensitive; the fake reader below is too
  read:async file=>{if(file.toLowerCase()===path.win32.join(steam,'steamapps','libraryfolders.vdf').toLowerCase())return `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\Games\\\\SteamLibrary"\n\t}\n}`;throw Error('missing')}});
 assert.deepEqual(found,[cfg(library)],'only folders where CS2 is actually installed');
});

test('connecting replaces the built-in token, keeps it for restarts and writes every CS2 folder',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scout-cs2-'));
 try{
  const data=path.join(root,'data'),cs2a=path.join(root,'a'),cs2b=path.join(root,'b');
  for(const dir of [data,cs2a,cs2b]) await mkdir(dir,{recursive:true});
  let token=DEFAULT_GSI_TOKEN;
  const connection=cs2Connection({port:8123,dataDir:data,installed:true,token:()=>token,setToken:next=>{token=next},search:async()=>[cs2a,cs2b]});
  const before=await connection.status();
  assert.equal(before.tokenSet,false);
  assert.deepEqual(before.folders.map(folder=>folder.installed),[false,false]);
  const result=await connection.connect();
  assert.match(token,/^[0-9a-f]{32}$/,'a private random token replaces CHANGE_ME');
  assert.equal((await readFile(path.join(data,GSI_TOKEN_FILE),'utf8')).trim(),token,'kept where the desktop app reads it on start');
  assert.deepEqual(result.written,[cs2a,cs2b]);
  for(const dir of [cs2a,cs2b]) assert.equal(await readFile(path.join(dir,CFG_FILE),'utf8'),gsiCfg(token,8123));
  assert.equal(await readFile(path.join(data,'config',CFG_FILE),'utf8'),gsiCfg(token,8123),'the installed data folder copy is current');
  assert.deepEqual(result.folders.map(folder=>folder.current),[true,true]);
  assert.equal(result.tokenSet,true);
  const same=token;await connection.connect();
  assert.equal(token,same,'reconnecting keeps a private token');
  await connection.connect({newToken:true});
  assert.notEqual(token,same,'New token makes a fresh one');
  assert.equal(await readFile(path.join(cs2a,CFG_FILE),'utf8'),gsiCfg(token,8123),'and CS2 gets it straight away');
 }finally{await rm(root,{recursive:true,force:true})}
});

test('in a checkout the committed template is never overwritten',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scout-cs2-'));
 try{
  await mkdir(path.join(root,'config'));await writeFile(path.join(root,'config',CFG_FILE),'template');
  const connection=cs2Connection({port:8080,dataDir:root,token:()=>DEFAULT_GSI_TOKEN,setToken:()=>{},search:async()=>[]});
  const result=await connection.connect();
  assert.equal(await readFile(path.join(root,'config',CFG_FILE),'utf8'),'template');
  assert.deepEqual(result.written,[],'no CS2 here, nothing written, and the caller is told so');
 }finally{await rm(root,{recursive:true,force:true})}
});

test('a pasted CS2, install or Steam library folder resolves to the cfg folder',async()=>{
 const win='D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\csgo\\cfg';
 const isDir=async(dir:string)=>dir.toLowerCase()===win.toLowerCase();
 for(const input of [win,`"${win}\\"`,'D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive','D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game','D:\\SteamLibrary\\steamapps','D:\\SteamLibrary'])
  assert.equal((await resolveCs2Dir(input,isDir))?.toLowerCase(),win.toLowerCase(),input);
 assert.equal(await resolveCs2Dir('C:\\Users\\op\\Documents',isDir),null,'anything else is refused');
 assert.equal(await resolveCs2Dir('   ',isDir),null);
});

test('connecting to a chosen folder remembers it and switches off stale files aimed at SCOUT',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scout-cs2-'));
 try{
  const data=path.join(root,'data'),library=path.join(root,'lib'),cfg=path.join(library,'steamapps','common','Counter-Strike Global Offensive','game','csgo','cfg');
  await mkdir(data,{recursive:true});await mkdir(cfg,{recursive:true});
  // An earlier install's copy under another name, aimed at this host with an old token, and an
  // unrelated tool's file aimed elsewhere.
  await writeFile(path.join(cfg,'gamestate_integration_scout_old.cfg'),gsiCfg('oldtoken',8123));
  await writeFile(path.join(cfg,'gamestate_integration_othertool.cfg'),'"Other"\n{\n "uri" "http://127.0.0.1:3000/"\n "auth" { "token" "theirs" }\n}\n');
  let token='0123456789abcdef0123456789abcdef';
  const before=process.env.SCOUT_CS2_CFG_DIR;
  try{
   const connection=cs2Connection({port:8123,dataDir:data,token:()=>token,setToken:next=>{token=next},search:async()=>process.env.SCOUT_CS2_CFG_DIR?[process.env.SCOUT_CS2_CFG_DIR]:[]});
   await assert.rejects(()=>connection.connect({dir:path.join(root,'nowhere')}),Cs2FolderError);
   const result=await connection.connect({dir:library});
   assert.deepEqual(result.written,[cfg]);
   assert.equal((await readFile(path.join(data,CS2_DIR_FILE),'utf8')).trim(),cfg,'remembered for the next start');
   assert.equal(await readFile(path.join(cfg,CFG_FILE),'utf8'),gsiCfg(token,8123));
   assert.deepEqual(result.disabled,['gamestate_integration_scout_old.cfg']);
   assert.ok((await readdir(cfg)).includes('gamestate_integration_scout_old.cfg.disabled'),'renamed, not deleted');
   assert.ok((await readdir(cfg)).includes('gamestate_integration_othertool.cfg'),'other tools are left alone');
  }finally{if(before===undefined)delete process.env.SCOUT_CS2_CFG_DIR;else process.env.SCOUT_CS2_CFG_DIR=before}
 }finally{await rm(root,{recursive:true,force:true})}
});

test('the CS2 folder report lists every connection file, where it sends and whether it matches',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scout-cs2-'));
 try{
  const token='0123456789abcdef0123456789abcdef';
  await writeFile(path.join(root,CFG_FILE),gsiCfg(token,8080));
  await writeFile(path.join(root,'gamestate_integration_old.cfg'),gsiCfg('ffffffffffffffffffffffffffff9999',8080));
  await writeFile(path.join(root,'gamestate_integration_other.cfg'),'"x"\n{\n "uri" "http://127.0.0.1:3000/"\n "auth" { "token" "theirs-long-token" }\n}\n');
  await writeFile(path.join(root,'autoexec.cfg'),'// not a GSI file');
  const report=await reportCs2Folder(root,8080,token);
  assert.deepEqual(report.map(f=>[f.name,f.aimedHere,f.matches,f.tokenEnd]),[
   ['gamestate_integration_old.cfg',true,false,'9999'],
   ['gamestate_integration_other.cfg',false,false,'oken'],
   ['gamestate_integration_overlay.cfg',true,true,'cdef'],
  ]);
  assert.equal(JSON.stringify(report).includes(token),false,'never the whole token');
 }finally{await rm(root,{recursive:true,force:true})}
});
