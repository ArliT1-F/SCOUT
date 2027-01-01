#!/usr/bin/env node
// Writes a published installer's address, SHA-256, size and date into releases/<version>.md and takes
// the notes out of draft. That change, once deployed, is what offers the version to installed apps.
//
//   node scripts/record-release.mjs 0.2.0
//
// The installer is downloaded from the published GitHub release and hashed here, and the result has to
// agree with the digest GitHub reports. A draft release is not public, so it is not found: publish first.
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const REPOSITORY='ArliT1-F/SCOUT';

/** The release file with its installer fields set and `draft` removed. Everything else is kept. */
export function withInstaller(text,{version,url,sha256,size,date}){
  const front=/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const owned=['version','url','sha256','size','date','draft'];
  const kept=front?front[1].split(/\r?\n/).filter(line=>!owned.includes(line.split(':')[0].trim().toLowerCase())):[];
  const body=front?text.slice(front[0].length):`\n${text}`;
  return ['---',`version: ${version}`,...kept,`date: ${date}`,`url: ${url}`,`sha256: ${sha256}`,`size: ${size}`,'---',body].join('\n');
}

async function main(){
  const version=(process.argv[2]||'').replace(/^v/,'');
  if(!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('Usage: node scripts/record-release.mjs <version>, e.g. 0.2.0');
  const file=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','releases',`${version}.md`);
  const text=await readFile(file,'utf8').catch(()=>{throw new Error(`Write the notes in releases/${version}.md first.`)});

  const answer=await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/tags/v${version}`,{headers:{Accept:'application/vnd.github+json','User-Agent':'scout-record-release'}});
  if(answer.status===404) throw new Error(`There is no published release v${version}. A draft does not count: publish it on GitHub first.`);
  if(!answer.ok) throw new Error(`GitHub answered ${answer.status} for release v${version}.`);
  const release=await answer.json();
  const name=`SCOUT-Setup-${version}.exe`;
  const asset=release.assets.find(item=>item.name===name);
  if(!asset) throw new Error(`Release v${version} has no ${name}.`);

  console.log(`Downloading ${asset.browser_download_url}`);
  const download=await fetch(asset.browser_download_url);
  if(!download.ok) throw new Error(`The installer download answered ${download.status}.`);
  const installer=Buffer.from(await download.arrayBuffer());
  const sha256=createHash('sha256').update(installer).digest('hex');
  if(installer.length!==asset.size||(asset.digest&&asset.digest!==`sha256:${sha256}`))
    throw new Error(`The downloaded installer is not the file GitHub lists (${installer.length} bytes, ${sha256}).`);

  await writeFile(file,withInstaller(text,{version,url:asset.browser_download_url,sha256,size:installer.length,date:release.published_at.slice(0,10)}));
  console.log(`releases/${version}.md: ${sha256}, ${installer.length} bytes. Commit it; deploying the website offers the update.`);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exit(1)});
