// Release notes: what changed in each version of SCOUT, written as Markdown.
//
// Two sources, merged by version:
//   * changelog/<version>.md in the repository — the durable one. A file is reviewed in a pull request
//     and deployed with the website, so it survives a redeploy (Render's disk does not keep
//     recordings/ops/releases.json between deploys). It may also say where its installer is and the
//     installer's SHA-256, which makes it a release installed apps can update to.
//   * releases published from Operations (server/operations.ts) — quick, but only as durable as the
//     server's data folder.
//
// A file starts with an optional front matter block:
//
//   ---
//   version: 0.2.0            (defaults to the file name)
//   title: Radar and vMix      (optional headline)
//   date: 2026-12-02           (YYYY-MM-DD, optional)
//   url: https://…/SCOUT-Setup-0.2.0.exe   (optional: the installer)
//   sha256: <64 hex>          (optional: required before installed apps download it)
//   size: 48213504            (optional, bytes)
//   ---
//
// and the rest is the notes, in Markdown.
import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {VERSION_PATTERN,type ReleaseInfo} from './operations.js';
import {compareVersions} from './updates.js';

export interface ChangelogEntry {
 version:string;title:string|null;date:number|null;
 url:string|null;sha256:string|null;sizeBytes:number|null;
 notes:string;file:string;
}
/** What the website shows and serves for one version. Nothing private (no downloads, no publisher). */
export interface ReleaseView {
 version:string;title:string|null;date:number|null;
 /** Markdown. */
 notes:string;
 /** The first paragraph as plain text, at most 400 characters: what installed apps show. */
 summary:string;
 url:string|null;sha256:string|null;sizeBytes:number|null;
 /** Installed apps can update to it: it has an installer and its SHA-256. */
 verifiable:boolean;
}

const MAX_NOTES=40_000;

function unquote(value:string){
 const trimmed=value.trim();
 return /^(['"]).*\1$/.test(trimmed)?trimmed.slice(1,-1):trimmed;
}
/** Parses one changelog file. Anything invalid is an error naming the file, never a silent guess. */
export function parseChangelogFile(text:string,fileName:string):{entry:ChangelogEntry}|{error:string}{
 const body=text.replace(/^﻿/,'').replace(/\r\n?/g,'\n');
 const fields:Record<string,string>={};
 let notes=body;
 const front=/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(body);
 if(front){
  notes=body.slice(front[0].length);
  for(const line of front[1].split('\n')){
   if(!line.trim()||line.trim().startsWith('#')) continue;
   const match=/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
   if(!match) return {error:`${fileName}: the front matter line "${line.trim()}" is not "key: value"`};
   fields[match[1].toLowerCase()]=unquote(match[2]);
  }
 }
 const version=(fields.version||path.basename(fileName).replace(/\.md$/i,'')).replace(/^v/,'');
 if(!VERSION_PATTERN.test(version)) return {error:`${fileName}: "${version}" is not a version like 0.2.0`};
 let date:number|null=null;
 if(fields.date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(fields.date)||!Number.isFinite(Date.parse(fields.date+'T00:00:00Z'))) return {error:`${fileName}: the date must be YYYY-MM-DD`};
  date=Date.parse(fields.date+'T00:00:00Z');
 }
 const url=fields.url||null;
 if(url&&!/^https?:\/\/[^\s]+$|^\/[^\s]*$/.test(url)) return {error:`${fileName}: the url must be http(s):// or start with /`};
 const sha256=fields.sha256?fields.sha256.toLowerCase():null;
 if(sha256&&!/^[0-9a-f]{64}$/.test(sha256)) return {error:`${fileName}: the sha256 must be 64 hexadecimal characters`};
 let sizeBytes:number|null=null;
 if(fields.size){
  if(!/^\d+$/.test(fields.size)) return {error:`${fileName}: the size is a number of bytes`};
  sizeBytes=Number(fields.size);
 }
 return {entry:{version,title:fields.title?.slice(0,140)||null,date,url,sha256,sizeBytes,notes:notes.trim().slice(0,MAX_NOTES),file:fileName}};
}

/** Every changelog/<version>.md. A bad file is logged and skipped; the others still show. */
export async function loadChangelog(dir:string,warn:(message:string)=>void=message=>console.warn(`[changelog] ${message}`)):Promise<ChangelogEntry[]>{
 let names:string[];
 try{names=await readdir(dir)}catch(error:any){if(error?.code!=='ENOENT') warn(`${dir} is unreadable: ${error?.message}`);return []}
 const entries:ChangelogEntry[]=[];
 for(const name of names.filter(name=>/\.md$/i.test(name)&&!/^readme\.md$/i.test(name)).sort()){
  try{
   const parsed=parseChangelogFile(await readFile(path.join(dir,name),'utf8'),name);
   if('error' in parsed){warn(parsed.error);continue}
   if(entries.some(entry=>entry.version===parsed.entry.version)){warn(`${name}: version ${parsed.entry.version} is already in another file`);continue}
   entries.push(parsed.entry);
  }catch(error:any){warn(`${name} is unreadable: ${error?.message}`)}
 }
 return entries;
}

/** The first paragraph of some Markdown, as plain text. */
export function summarize(markdown:string,limit=400):string{
 const paragraph=markdown.replace(/\r\n?/g,'\n').split(/\n\s*\n/).map(block=>block.trim())
  .find(block=>block&&!/^(#{1,6}\s|```|~~~|<!--|---\s*$|\|)/.test(block))||'';
 const plain=paragraph.split('\n').map(line=>line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/,'').replace(/^>\s?/,'')).join(' ')
  .replace(/!\[([^\]]*)\]\([^)]*\)/g,'$1').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1')
  .replace(/(\*\*|__|~~|`)/g,'').replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g,'$1$2')
  .replace(/\s+/g,' ').trim();
 return plain.length>limit?plain.slice(0,limit-1).trimEnd()+'…':plain;
}

/**
 * One list, newest version first. The changelog file wins for the words; the installer comes from the
 * file when it names one, otherwise from the release published in Operations.
 */
export function releaseCatalog(entries:ChangelogEntry[],published:ReleaseInfo[]):ReleaseView[]{
 const versions=new Set([...entries.map(entry=>entry.version),...published.map(release=>release.version)]);
 const views:ReleaseView[]=[];
 for(const version of versions){
  const entry=entries.find(item=>item.version===version);
  const release=published.find(item=>item.version===version);
  const fromFile=!!entry?.url;
  const url=fromFile?entry!.url:release?.url??null;
  const sha256=fromFile?entry!.sha256:release?.sha256??null;
  const sizeBytes=fromFile?entry!.sizeBytes:release?.sizeBytes??null;
  const notes=entry?.notes||release?.notes||'';
  views.push({version,title:entry?.title??null,date:entry?.date??release?.publishedAt??null,notes,summary:summarize(notes),url,sha256,sizeBytes,verifiable:!!(url&&sha256)});
 }
 return views.sort((a,b)=>compareVersions(b.version,a.version));
}
/** The release installed apps are offered: the newest one with an installer. */
export function latestInstallable(catalog:ReleaseView[]):ReleaseView|null{return catalog.find(release=>release.url)??null}

/** Re-reads the changelog folder at most every few seconds, so a new file shows without a restart. */
export class ReleaseNotes {
 private cache:{at:number;entries:ChangelogEntry[]}|null=null;
 constructor(private readonly dir:string,private readonly published:()=>ReleaseInfo[],private readonly ttlMs=10_000,private readonly now:()=>number=Date.now){}
 async catalog():Promise<ReleaseView[]>{
  if(!this.cache||this.now()-this.cache.at>this.ttlMs) this.cache={at:this.now(),entries:await loadChangelog(this.dir)};
  return releaseCatalog(this.cache.entries,this.published());
 }
}
