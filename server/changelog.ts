// Release notes and the changelog: two separate things, both written as Markdown in the repository.
//
//   * releases/<version>.md — an app release: a version of SCOUT, its notes, and optionally where its
//     installer is and the installer's SHA-256. /releases lists these, and installed apps are offered
//     the newest one that has an installer (/api/updates/latest). Releases published from Operations
//     (server/operations.ts) are merged in by version; the file's words win.
//   * changelog/<anything>.md — a changelog post: a dated note about any change, with or without an
//     app release. A website security fix, a change to accounts, a docs rewrite. /changelogs shows the
//     posts and the app releases together, newest first.
//
// The files deploy with the website, so they survive a redeploy (Render's disk does not keep
// recordings/ops/releases.json between deploys).
//
// A release file's front matter (all optional):
//   draft: true (notes waiting for their installer: not shown anywhere yet)
//   version: 0.2.0   title: …   date: 2026-12-02   url: https://…/SCOUT-Setup-0.2.0.exe   sha256: <64 hex>   size: <bytes>
// A changelog post's front matter:
//   title: …   date: 2026-12-02 (both required)   tags: Website, Security   release: 0.2.0 (optional)
import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {VERSION_PATTERN,type ReleaseInfo} from './operations.js';
import {compareVersions} from './updates.js';

export interface ReleaseFile {
 version:string;title:string|null;date:number|null;
 url:string|null;sha256:string|null;sizeBytes:number|null;
 notes:string;file:string;
 /** Written ahead of its installer: loaded by nobody until the line is removed. */
 draft?:boolean;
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
export interface ChangelogPost {
 /** The file name without .md: the post's anchor on /changelogs. */
 id:string;title:string;date:number;tags:string[];
 /** The app release this post is about, if any: the release then is not listed a second time. */
 release:string|null;
 notes:string;file:string;
}
/** One item of /changelogs: a post, or an app release that no post already covers. */
export interface ChangelogEntry {
 id:string;kind:'post'|'release';title:string;date:number|null;tags:string[];
 notes:string;summary:string;
 /** The app version it belongs to (always set for a release). */
 version:string|null;
}

const MAX_NOTES=40_000;
export const RELEASE_TAG='App release';

type FrontMatter={fields:Record<string,string>;body:string}|{error:string};
function frontMatter(text:string,fileName:string):FrontMatter{
 const body=text.replace(/^﻿/,'').replace(/\r\n?/g,'\n');
 const fields:Record<string,string>={};
 const front=/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(body);
 if(!front) return {fields,body};
 for(const line of front[1].split('\n')){
  if(!line.trim()||line.trim().startsWith('#')) continue;
  const match=/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
  if(!match) return {error:`${fileName}: the front matter line "${line.trim()}" is not "key: value"`};
  const value=match[2].trim();
  fields[match[1].toLowerCase()]=/^(['"]).*\1$/.test(value)?value.slice(1,-1):value;
 }
 return {fields,body:body.slice(front[0].length)};
}
function parseDate(value:string|undefined,fileName:string):{date:number|null}|{error:string}{
 if(!value) return {date:null};
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+'T00:00:00Z'))) return {error:`${fileName}: the date must be YYYY-MM-DD`};
 return {date:Date.parse(value+'T00:00:00Z')};
}

/** Parses releases/<version>.md. Anything invalid is an error naming the file, never a silent guess. */
export function parseReleaseFile(text:string,fileName:string):{entry:ReleaseFile}|{error:string}{
 const parsed=frontMatter(text,fileName);
 if('error' in parsed) return parsed;
 const {fields,body}=parsed;
 const version=(fields.version||path.basename(fileName).replace(/\.md$/i,'')).replace(/^v/,'');
 if(!VERSION_PATTERN.test(version)) return {error:`${fileName}: "${version}" is not a version like 0.2.0`};
 const date=parseDate(fields.date,fileName);
 if('error' in date) return date;
 const url=fields.url||null;
 if(url&&!/^https?:\/\/[^\s]+$|^\/[^\s]*$/.test(url)) return {error:`${fileName}: the url must be http(s):// or start with /`};
 const sha256=fields.sha256?fields.sha256.toLowerCase():null;
 if(sha256&&!/^[0-9a-f]{64}$/.test(sha256)) return {error:`${fileName}: the sha256 must be 64 hexadecimal characters`};
 let sizeBytes:number|null=null;
 if(fields.size){
  if(!/^\d+$/.test(fields.size)) return {error:`${fileName}: the size is a number of bytes`};
  sizeBytes=Number(fields.size);
 }
 const draft=(fields.draft||'false').toLowerCase();
 if(draft!=='true'&&draft!=='false') return {error:`${fileName}: draft is true or false`};
 return {entry:{version,...(draft==='true'?{draft:true}:{}),title:fields.title?.slice(0,140)||null,date:date.date,url,sha256,sizeBytes,notes:body.trim().slice(0,MAX_NOTES),file:fileName}};
}

/** Parses changelog/<name>.md. A post needs a title and a date: the changelog is ordered by date. */
export function parseChangelogPost(text:string,fileName:string):{post:ChangelogPost}|{error:string}{
 const parsed=frontMatter(text,fileName);
 if('error' in parsed) return parsed;
 const {fields,body}=parsed;
 const id=path.basename(fileName).replace(/\.md$/i,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 if(!id) return {error:`${fileName}: the file name needs letters or digits`};
 const title=(fields.title||'').slice(0,140);
 if(!title) return {error:`${fileName}: a changelog post needs a title`};
 const date=parseDate(fields.date,fileName);
 if('error' in date) return date;
 if(date.date===null) return {error:`${fileName}: a changelog post needs a date (YYYY-MM-DD)`};
 const tags=[...new Set((fields.tags||fields.tag||'').split(',').map(tag=>tag.trim().replace(/\s+/g,' ').slice(0,24)).filter(Boolean))].slice(0,4);
 const release=fields.release?fields.release.replace(/^v/,''):null;
 if(release&&!VERSION_PATTERN.test(release)) return {error:`${fileName}: release "${release}" is not a version like 0.2.0`};
 return {post:{id,title,date:date.date,tags,release,notes:body.trim().slice(0,MAX_NOTES),file:fileName}};
}

async function markdownFiles(dir:string,warn:(message:string)=>void):Promise<{name:string;text:string}[]>{
 let names:string[];
 try{names=await readdir(dir)}catch(error:any){if(error?.code!=='ENOENT') warn(`${dir} is unreadable: ${error?.message}`);return []}
 const files:{name:string;text:string}[]=[];
 for(const name of names.filter(name=>/\.md$/i.test(name)&&!/^readme\.md$/i.test(name)).sort()){
  try{files.push({name,text:await readFile(path.join(dir,name),'utf8')})}catch(error:any){warn(`${name} is unreadable: ${error?.message}`)}
 }
 return files;
}
const defaultWarn=(message:string)=>console.warn(`[changelog] ${message}`);
/** Every releases/<version>.md. A bad file is logged and skipped; the others still show. */
export async function loadReleaseFiles(dir:string,warn:(message:string)=>void=defaultWarn):Promise<ReleaseFile[]>{
 const entries:ReleaseFile[]=[];
 for(const {name,text} of await markdownFiles(dir,warn)){
  const parsed=parseReleaseFile(text,name);
  if('error' in parsed){warn(parsed.error);continue}
  if(parsed.entry.draft) continue;
  if(entries.some(entry=>entry.version===parsed.entry.version)){warn(`${name}: version ${parsed.entry.version} is already in another file`);continue}
  entries.push(parsed.entry);
 }
 return entries;
}
/** Every changelog/<name>.md. A bad file is logged and skipped; the others still show. */
export async function loadChangelogPosts(dir:string,warn:(message:string)=>void=defaultWarn):Promise<ChangelogPost[]>{
 const posts:ChangelogPost[]=[];
 for(const {name,text} of await markdownFiles(dir,warn)){
  const parsed=parseChangelogPost(text,name);
  if('error' in parsed){warn(parsed.error);continue}
  if(posts.some(post=>post.id===parsed.post.id)){warn(`${name}: another post already has the address #${parsed.post.id}`);continue}
  posts.push(parsed.post);
 }
 return posts;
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
 * The app releases, newest version first. The release file wins for the words; the installer comes
 * from the file when it names one, otherwise from the release published in Operations.
 */
export function releaseCatalog(files:ReleaseFile[],published:ReleaseInfo[]):ReleaseView[]{
 const versions=new Set([...files.map(entry=>entry.version),...published.map(release=>release.version)]);
 const views:ReleaseView[]=[];
 for(const version of versions){
  const entry=files.find(item=>item.version===version);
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

export const releaseEntryId=(version:string)=>'v'+version.replace(/[^0-9A-Za-z]+/g,'-');
/**
 * /changelogs: every post, plus every app release no post is about, newest first. Undated releases go
 * last, in version order.
 */
export function changelogFeed(posts:ChangelogPost[],catalog:ReleaseView[]):ChangelogEntry[]{
 const covered=new Set(posts.map(post=>post.release).filter(Boolean));
 const entries:ChangelogEntry[]=[
  ...posts.map(post=>({id:post.id,kind:'post' as const,title:post.title,date:post.date,tags:post.tags,notes:post.notes,summary:summarize(post.notes),version:post.release})),
  ...catalog.filter(release=>!covered.has(release.version)).map(release=>({id:releaseEntryId(release.version),kind:'release' as const,title:release.title||`SCOUT ${release.version}`,date:release.date,tags:[RELEASE_TAG],notes:release.notes,summary:release.summary,version:release.version})),
 ];
 const order=new Map(entries.map((entry,index)=>[entry,index]));
 return entries.sort((a,b)=>{
  if(a.date!==b.date) return a.date===null?1:b.date===null?-1:b.date-a.date;
  if(a.kind==='release'&&b.kind==='release') return compareVersions(b.version!,a.version!);
  return order.get(a)!-order.get(b)!;
 });
}

/** Re-reads both folders at most every few seconds, so a new file shows without a restart. */
export class ReleaseNotes {
 private cache:{at:number;files:ReleaseFile[];posts:ChangelogPost[]}|null=null;
 constructor(private readonly dirs:{releases:string;changelog:string},private readonly published:()=>ReleaseInfo[],private readonly ttlMs=10_000,private readonly now:()=>number=Date.now){}
 private async load(){
  if(!this.cache||this.now()-this.cache.at>this.ttlMs){
   const [files,posts]=await Promise.all([loadReleaseFiles(this.dirs.releases),loadChangelogPosts(this.dirs.changelog)]);
   this.cache={at:this.now(),files,posts};
  }
  return this.cache;
 }
 async catalog():Promise<ReleaseView[]>{return releaseCatalog((await this.load()).files,this.published())}
 async feed():Promise<ChangelogEntry[]>{const {posts}=await this.load();return changelogFeed(posts,await this.catalog())}
}
