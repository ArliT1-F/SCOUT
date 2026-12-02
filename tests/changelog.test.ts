import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {latestInstallable,loadChangelog,parseChangelogFile,releaseCatalog,ReleaseNotes,summarize} from '../server/changelog';
import type {ReleaseInfo} from '../server/operations';
import {websitePathAllowed} from '../server/surface';
import {Changelog,ReleaseDetail,ReleaseList,UpdateChannel,releaseRouteFor,type ReleaseView} from '../src/releases-page';
import {platformHost} from './helpers/platform-host';

const SHA='ab'.repeat(32);
const published=(version:string,extra:Partial<ReleaseInfo>={}):ReleaseInfo=>({version,file:null,url:`https://cdn.example/SCOUT-Setup-${version}.exe`,notes:'',publishedAt:Date.UTC(2026,10,1),publishedBy:'owner',downloads:3,sizeBytes:1000,sha256:SHA,...extra});

test('a changelog file is front matter plus Markdown notes, and a bad value names the file',()=>{
 const parsed=parseChangelogFile(`---\ntitle: "Radar and vMix"\ndate: 2026-12-02\nurl: /download/SCOUT-Setup-0.2.0.exe\nsha256: ${SHA.toUpperCase()}\nsize: 4096\n---\n\nThe summary.\n\n## New\n- a thing\n`,'0.2.0.md');
 assert.ok('entry' in parsed);
 assert.deepEqual({...parsed.entry,notes:undefined},{version:'0.2.0',title:'Radar and vMix',date:Date.UTC(2026,11,2),url:'/download/SCOUT-Setup-0.2.0.exe',sha256:SHA,sizeBytes:4096,notes:undefined,file:'0.2.0.md'});
 assert.equal(parsed.entry.notes,'The summary.\n\n## New\n- a thing');
 // No front matter: the file name is the version and everything is notes.
 const plain=parseChangelogFile('Just notes.\r\n','v1.2.3-beta.1.md');
 assert.ok('entry' in plain);assert.equal(plain.entry.version,'1.2.3-beta.1');assert.equal(plain.entry.url,null);
 for(const [text,name,reason] of [
  ['notes','latest.md',/not a version/],
  ['---\ndate: 2 Dec\n---\n','0.2.0.md',/YYYY-MM-DD/],
  ['---\nurl: javascript:alert(1)\n---\n','0.2.0.md',/http\(s\)/],
  ['---\nsha256: short\n---\n','0.2.0.md',/64 hexadecimal/],
  ['---\nnot a pair\n---\n','0.2.0.md',/key: value/],
 ] as const){const result=parseChangelogFile(text,name);assert.ok('error' in result,name);assert.match(result.error,reason);assert.match(result.error,new RegExp(name.replace('.','\\.')))}
});

test('the summary is the first paragraph as plain text',()=>{
 assert.equal(summarize('# Title\n\nFaster **radar** and [vMix](https://vmix.example) support, plus `F8`.\n\nMore.'),'Faster radar and vMix support, plus F8.');
 assert.equal(summarize('## New\n\n- Only a list\n- here'),'Only a list here');
 assert.equal(summarize('x'.repeat(500)).length,400);
 assert.equal(summarize(''),'');
});

test('files and Operations releases merge by version, newest version first',()=>{
 const file=(version:string,extra={})=>({version,title:null,date:null,url:null,sha256:null,sizeBytes:null,notes:`Notes for ${version}.`,file:`${version}.md`,...extra});
 const catalog=releaseCatalog(
  [file('0.10.0'),file('0.2.0',{title:'Two',date:5}),file('0.3.0-beta.1',{url:'https://x.example/b.exe'})],
  [published('0.2.0',{notes:'ops notes'}),published('0.9.0',{notes:'Typed in Operations.',sha256:null})],
 );
 assert.deepEqual(catalog.map(release=>release.version),['0.10.0','0.9.0','0.3.0-beta.1','0.2.0']);
 const two=catalog.find(release=>release.version==='0.2.0')!;
 assert.equal(two.notes,'Notes for 0.2.0.','the file’s words win');
 assert.equal(two.url,'https://cdn.example/SCOUT-Setup-0.2.0.exe','the installer comes from Operations when the file names none');
 assert.equal(two.date,5);assert.equal(two.verifiable,true);
 const beta=catalog.find(release=>release.version==='0.3.0-beta.1')!;
 assert.equal(beta.url,'https://x.example/b.exe');assert.equal(beta.sha256,null,'a file’s installer never borrows another source’s hash');assert.equal(beta.verifiable,false);
 assert.equal(catalog.find(release=>release.version==='0.9.0')!.summary,'Typed in Operations.');
 assert.equal(latestInstallable(catalog)!.version,'0.9.0','notes-only releases are never offered to apps');
 assert.equal(latestInstallable(releaseCatalog([file('1.0.0')],[])),null);
});

test('the changelog folder skips the README and bad files, and is re-read after a while',async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'scout-changelog-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(path.join(dir,'README.md'),'# How to write notes');
 await writeFile(path.join(dir,'0.1.0.md'),'First.');
 await writeFile(path.join(dir,'broken.md'),'---\nversion: nope\n---\n');
 const warnings:string[]=[];
 assert.deepEqual((await loadChangelog(dir,message=>warnings.push(message))).map(entry=>entry.version),['0.1.0']);
 assert.equal(warnings.length,1);assert.match(warnings[0],/broken\.md/);
 assert.deepEqual(await loadChangelog(path.join(dir,'missing')),[]);
 let now=0;
 const notes=new ReleaseNotes(dir,()=>[],10_000,()=>now);
 assert.equal((await notes.catalog()).length,1);
 await writeFile(path.join(dir,'0.2.0.md'),'Second.');
 assert.equal((await notes.catalog()).length,1,'cached');
 now=20_000;
 assert.deepEqual((await notes.catalog()).map(release=>release.version),['0.2.0','0.1.0']);
});

test('the repository’s own changelog files are all valid',async()=>{
 const names=(await readdir('changelog')).filter(name=>name.endsWith('.md')&&name!=='README.md');
 assert.ok(names.length>0);
 for(const name of names){const parsed=parseChangelogFile(await readFile(path.join('changelog',name),'utf8'),name);assert.ok('entry' in parsed,'error' in parsed?parsed.error:name)}
});

test('release pages have routes and the website lets their API through',()=>{
 assert.deepEqual(releaseRouteFor('/releases/'),{kind:'list'});
 assert.deepEqual(releaseRouteFor('/changelogs'),{kind:'changelog'});
 assert.deepEqual(releaseRouteFor('/changelog'),{kind:'changelog'});
 assert.deepEqual(releaseRouteFor('/api/updates/latest'),{kind:'channel'});
 assert.deepEqual(releaseRouteFor('/releases/v0.2.0'),{kind:'detail',version:'0.2.0'});
 assert.deepEqual(releaseRouteFor('/releases/latest'),{kind:'detail',version:'latest'});
 assert.equal(releaseRouteFor('/releases/0.2.0/x'),null);assert.equal(releaseRouteFor('/welcome'),null);
 for(const route of ['/releases','/releases/0.2.0','/changelogs','/api/releases','/api/releases/0.2.0','/api/updates/latest']) assert.equal(websitePathAllowed(route),true,route);
 assert.equal(websitePathAllowed('/api/releases/0.2.0/raw'),false);
});

const view=(version:string,extra:Partial<ReleaseView>={}):ReleaseView=>({version,title:null,date:Date.UTC(2026,11,2),notes:`Summary ${version}.\n\n## New\n- **Thing** one`,summary:`Summary ${version}.`,url:null,sha256:null,sizeBytes:null,verifiable:false,latest:false,...extra});
const clean=(html:string)=>html.replace(/<!-- -->/g,'');

test('the release pages render the notes as Markdown, and send downloads through the account',()=>{
 const list=clean(renderToString(createElement(ReleaseList,{releases:[view('0.2.0',{title:'Radar',url:'https://x/a.exe',sha256:SHA,verifiable:true,latest:true}),view('0.1.0')]})));
 assert.match(list,/v0\.2\.0/);assert.match(list,/Radar/);assert.match(list,/Latest/);assert.match(list,/2 December 2026/);
 assert.match(list,/href="\/releases\/0\.1\.0"/);assert.match(list,/Earlier releases/);
 assert.match(list,/href="\/download"/);assert.doesNotMatch(list,/https:\/\/x\/a\.exe/,'the installer stays behind the account');
 const detail=clean(renderToString(createElement(ReleaseDetail,{release:view('0.2.0',{url:'https://x/a.exe',sha256:SHA,sizeBytes:48*1024*1024,verifiable:true}),newer:null,older:'0.1.0'})));
 assert.match(detail,/<h2 id="new"><a href="#new" class="md-anchor">New<\/a><\/h2>/,'## becomes h2 under the page’s h1');
 assert.match(detail,/<li><strong>Thing<\/strong> one<\/li>/);
 assert.ok(detail.includes(SHA));assert.match(detail,/48\.0 MB/);assert.match(detail,/Verified download/);assert.match(detail,/href="\/releases\/0\.1\.0"/);
 const log=clean(renderToString(createElement(Changelog,{releases:[view('0.2.0',{latest:true}),view('0.1.0')]})));
 assert.match(log,/id="v0-2-0"/);assert.match(log,/id="v0-1-0"/);
 assert.match(log,/id="v0-2-0-new"/);assert.match(log,/id="v0-1-0-new"/,'anchors stay unique when every note is on one page');
 const empty=clean(renderToString(createElement(UpdateChannel,{offer:null,release:null})));
 assert.match(empty,/No update published yet/);assert.match(empty,/format=json/);
 const channel=clean(renderToString(createElement(UpdateChannel,{offer:{version:'0.2.0',url:'https://x/a.exe',notes:'Summary.',sha256:SHA,sizeBytes:10,publishedAt:null},release:view('0.2.0',{url:'https://x/a.exe',sha256:SHA,verifiable:true,latest:true})})));
 assert.match(channel,/SCOUT 0\.2\.0 is the latest release/);assert.match(channel,/check its SHA-256/);assert.match(channel,/<strong>Thing<\/strong>/);
});

test('on the website, a browser sees the update channel as a page and SCOUT apps get JSON',async t=>{
 if(!existsSync('dist/index.html')){
  const built=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build'],{encoding:'utf8'});
  assert.equal(built.status,0,built.stderr||built.stdout);
 }
 const site=await platformHost(t,{SCOUT_SURFACE:'site'},async directory=>{
  await mkdir(path.join(directory,'recordings','ops'),{recursive:true});
  await writeFile(path.join(directory,'recordings','ops','releases.json'),JSON.stringify({version:1,releases:[published('0.1.1',{notes:'A fix typed in Operations.\n\n## Fixed\n- it'})]}));
 });
 const json=await fetch(site.url+'/api/updates/latest',{headers:{Accept:'application/json'}});
 assert.equal(json.status,200);assert.match(json.headers.get('vary')||'',/Accept/);
 const offer=(await json.json()).release;
 assert.equal(offer.version,'0.1.1');assert.equal(offer.url,'https://cdn.example/SCOUT-Setup-0.1.1.exe');assert.equal(offer.sha256,SHA);
 assert.equal(offer.notes,'A fix typed in Operations.','apps get the summary, not the whole Markdown');assert.equal(offer.notesUrl,'/releases/0.1.1');
 const browser={Accept:'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'};
 const page=await fetch(site.url+'/api/updates/latest',{headers:browser});
 assert.equal(page.status,200);assert.match(page.headers.get('content-type')||'',/text\/html/);assert.match(await page.text(),/<div id="root">/);
 const forced=await fetch(site.url+'/api/updates/latest?format=json',{headers:browser});
 assert.match(forced.headers.get('content-type')||'',/application\/json/);
 assert.equal((await fetch(site.url+'/api/updates/latest',{headers:{Accept:'*/*'}})).headers.get('content-type')?.includes('json'),true,'curl and other clients get JSON');
 const all=await site.request('/api/releases');
 assert.equal(all.status,200);
 assert.deepEqual(all.body.releases.slice(0,2).map((release:any)=>release.version),['0.1.1','0.1.0']);
 assert.equal(all.body.latest,'0.1.1');
 assert.equal(all.body.releases[1].title,'The closed beta','changelog/0.1.0.md is read from the app folder');
 for(const release of all.body.releases){assert.equal(release.downloads,undefined);assert.equal(release.publishedBy,undefined)}
 const one=await site.request('/api/releases/v0.1.0');
 assert.equal(one.status,200);assert.equal(one.body.newer,'0.1.1');assert.match(one.body.release.notes,/## New/);
 assert.equal((await site.request('/api/releases/latest')).body.release.version,'0.1.1');
 assert.equal((await site.request('/api/releases/9.9.9')).status,404);
 for(const route of ['/releases','/releases/0.1.0','/changelogs']) assert.equal((await fetch(site.url+route,{headers:browser})).status,200,route);
});
