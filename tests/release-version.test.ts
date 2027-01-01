import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {loadReleaseFiles,parseReleaseFile} from '../server/changelog';
// @ts-expect-error a plain Node script without types
import {withInstaller} from '../scripts/record-release.mjs';

const read=(file:string)=>readFile(new URL('../'+file,import.meta.url),'utf8');

test('every file that names the app version names the same one',async()=>{
 const {version}=JSON.parse(await read('package.json'));
 const lock=JSON.parse(await read('package-lock.json'));
 assert.equal(lock.version,version);assert.equal(lock.packages[''].version,version);
 assert.equal(JSON.parse(await read('src-tauri/tauri.conf.json')).version,version);
 for(const file of ['src-tauri/Cargo.toml','src-tauri/core/Cargo.toml']) assert.equal(/^version = "(.+)"$/m.exec(await read(file))?.[1],version,file);
 for(const name of ['scout-shell','scout-shell-core']) assert.ok((await read('src-tauri/Cargo.lock')).includes(`name = "${name}"\nversion = "${version}"`),name);
 assert.match(await read('installer/scout.iss'),new RegExp(`#define AppVersion "${version.replaceAll('.','\\.')}"`));
});

test('draft notes are valid but shown nowhere; recording the installer publishes them',async()=>{
 const text='---\nversion: 9.9.0\ntitle: Nine\ndraft: true\n---\n\nSummary.\n\n## New\n- x\n';
 const draft=parseReleaseFile(text,'9.9.0.md');
 assert.ok('entry' in draft);assert.equal(draft.entry.draft,true);
 assert.ok('error' in parseReleaseFile('---\ndraft: maybe\n---\n','9.9.0.md'));
 const fields={version:'9.9.0',url:'https://x.test/SCOUT-Setup-9.9.0.exe',sha256:'ab'.repeat(32),size:4096,date:'2027-01-05'};
 const recorded=withInstaller(text,fields);
 const parsed=parseReleaseFile(recorded,'9.9.0.md');
 assert.ok('entry' in parsed);
 assert.deepEqual(parsed.entry,{version:'9.9.0',title:'Nine',date:Date.UTC(2027,0,5),url:fields.url,sha256:fields.sha256,sizeBytes:4096,notes:'Summary.\n\n## New\n- x',file:'9.9.0.md'});
 assert.equal(withInstaller(recorded,fields),recorded,'recording twice changes nothing');
});

test('the repository\'s release files all load, and a draft is left out',async()=>{
 const warnings:string[]=[];
 const loaded=await loadReleaseFiles('releases',message=>warnings.push(message));
 assert.deepEqual(warnings,[]);
 assert.ok(loaded.some(entry=>entry.version==='0.1.0'));
 assert.ok(loaded.every(entry=>!entry.draft));
});

test('the release scripts parse',()=>{
 for(const script of ['build-installer','record-release','rehearse-update']) assert.equal(spawnSync(process.execPath,['--check',`scripts/${script}.mjs`]).status,0,script);
});
