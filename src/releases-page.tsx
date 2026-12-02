import React, {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, ArrowUpRight, Check, Copy, Download, History, Package, Rss, ShieldCheck, ShieldAlert} from 'lucide-react';
import {SiteNav, SiteFooter, useDocumentMeta} from './site';
import {Markdown} from './markdown';

// scoutcs2.xyz/releases, /releases/<version>, /changelogs, and /api/updates/latest when a browser opens
// it. App releases are releases/<version>.md in the repository merged with the releases published from
// Operations; the changelog is changelog/*.md posts (a website fix needs no app release) plus those
// releases (server/changelog.ts). Everything is rendered as Markdown (src/markdown.tsx).
//
// The installer itself stays behind the closed-beta account: these pages link to /download, they do
// not hand out the file. They do show the SHA-256, so anyone can check the file they were given.

export interface ReleaseView {
 version:string;title:string|null;date:number|null;notes:string;summary:string;
 url:string|null;sha256:string|null;sizeBytes:number|null;verifiable:boolean;latest:boolean;
}
export interface UpdateOfferView {version:string;title?:string|null;url:string;notes:string;notesUrl?:string;sha256:string|null;sizeBytes:number|null;publishedAt:number|null}

export type ReleaseRoute={kind:'list'}|{kind:'changelog'}|{kind:'channel'}|{kind:'detail';version:string};
/** The release page a path asks for, or null when it is not one. */
export function releaseRouteFor(path:string):ReleaseRoute|null{
 const trimmed=path.replace(/\/+$/,'')||'/';
 if(trimmed==='/releases') return {kind:'list'};
 if(trimmed==='/changelogs'||trimmed==='/changelog') return {kind:'changelog'};
 if(trimmed==='/api/updates/latest') return {kind:'channel'};
 const detail=/^\/releases\/([^/]+)$/.exec(trimmed);
 if(detail){
  let version=detail[1];
  try{version=decodeURIComponent(version)}catch{}
  return {kind:'detail',version:version.replace(/^v/,'')};
 }
 return null;
}

export const formatDate=(ms:number|null)=>ms===null?null:new Date(ms).toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
export function formatSize(bytes:number|null){
 if(!bytes) return null;
 return bytes>=1024*1024?`${(bytes/1024/1024).toFixed(1)} MB`:`${Math.max(1,Math.round(bytes/1024))} KB`;
}
const releasePath=(version:string)=>`/releases/${encodeURIComponent(version)}`;

type Load<T>={state:'loading'}|{state:'ready';data:T}|{state:'missing'}|{state:'failed'};
function useJson<T>(url:string|null,pick:(body:any)=>T):Load<T>{
 const [load,setLoad]=useState<Load<T>>({state:'loading'});
 useEffect(()=>{
  if(!url) return;
  let live=true;
  setLoad({state:'loading'});
  fetch(url,{headers:{Accept:'application/json'}})
   .then(async response=>{
    if(!live) return;
    if(response.status===404){setLoad({state:'missing'});return}
    if(!response.ok) throw new Error(String(response.status));
    const body=await response.json();
    if(live) setLoad({state:'ready',data:pick(body)});
   })
   .catch(()=>{if(live) setLoad({state:'failed'})});
  return ()=>{live=false};
 },[url]);
 return load;
}

// ---------------------------------------------------------------- small parts
function CopyHash({value}:{value:string}){
 const [copied,setCopied]=useState(false);
 return <button type="button" className="rel-hash" title="Copy the SHA-256" onClick={()=>navigator.clipboard?.writeText(value).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1400)}).catch(()=>{})}>
  <code>{value}</code>{copied?<Check size={13}/>:<Copy size={13}/>}<span className="rel-sr">{copied?'Copied':'Copy'}</span>
 </button>;
}
function Badges({release}:{release:ReleaseView}){
 return <span className="rel-badges">
  {release.latest&&<span className="rel-badge latest">Latest</span>}
  {!release.url&&<span className="rel-badge">Notes only</span>}
 </span>;
}
function Facts({release}:{release:ReleaseView}){
 const size=formatSize(release.sizeBytes);
 return <dl className="rel-facts">
  <div><dt>Version</dt><dd>{release.version}</dd></div>
  <div><dt>Released</dt><dd>{formatDate(release.date)||'—'}</dd></div>
  <div><dt>Installer</dt><dd>{release.url?<>Windows 10/11 · x64{size&&<> · {size}</>}</>:'Not published'}</dd></div>
  <div><dt>In-app updates</dt><dd className={release.verifiable?'ok':''}>{release.verifiable?<><ShieldCheck size={14}/>Verified download</>:release.url?<><ShieldAlert size={14}/>Manual download</>:'—'}</dd></div>
  {release.sha256&&<div className="wide"><dt>SHA-256</dt><dd><CopyHash value={release.sha256}/></dd></div>}
 </dl>;
}
function Status({load,what}:{load:Load<unknown>;what:string}){
 if(load.state==='loading') return <p className="rel-status" aria-live="polite">Loading {what}…</p>;
 if(load.state==='failed') return <p className="rel-status bad" role="alert">The {what} could not be loaded. Check your connection and <a href="" onClick={event=>{event.preventDefault();location.reload()}}>try again</a>.</p>;
 return null;
}
function EmptyReleases(){
 return <section className="site-card rel-empty">
  <span className="site-card-icon"><Package size={17}/></span>
  <h2>No releases yet</h2>
  <p>The first release notes appear here as soon as a version of SCOUT is published.</p>
 </section>;
}
function Shell({children,wide=false}:{children:React.ReactNode;wide?:boolean}){
 return <div className="site landing site-inner rel-site">
  <SiteNav account={null}/>
  <main className={'site-main rel-main'+(wide?' wide':'')}>{children}</main>
  <SiteFooter/>
 </div>;
}

// ---------------------------------------------------------------- /releases
export function ReleaseList({releases}:{releases:ReleaseView[]}){
 if(!releases.length) return <EmptyReleases/>;
 const [first,...rest]=releases;
 return <>
  <article className="site-card rel-hero">
   <div className="rel-hero-top">
    <span className="rel-version-chip">v{first.version}</span><Badges release={first}/>
    {first.date!==null&&<time dateTime={new Date(first.date).toISOString().slice(0,10)}>{formatDate(first.date)}</time>}
   </div>
   <h2><a href={releasePath(first.version)}>{first.title||`SCOUT ${first.version}`}</a></h2>
   {first.summary&&<p className="rel-summary">{first.summary}</p>}
   <div className="site-cta">
    <a className="button primary" href={releasePath(first.version)}>Read the release notes<ArrowRight size={15}/></a>
    {first.url&&<a className="button" href="/download"><Download size={15}/>Get SCOUT</a>}
   </div>
  </article>
  {rest.length>0&&<section className="rel-older" aria-labelledby="older-releases">
   <h2 id="older-releases" className="rel-subhead">Earlier releases</h2>
   <ol className="rel-timeline">
    {rest.map(release=><li key={release.version}>
     <a href={releasePath(release.version)} className="rel-row">
      <span className="rel-row-version">v{release.version}</span>
      <span className="rel-row-body">
       <b>{release.title||`SCOUT ${release.version}`}<Badges release={release}/></b>
       {release.summary&&<small>{release.summary}</small>}
      </span>
      <span className="rel-row-date">{formatDate(release.date)}</span>
      <ArrowUpRight size={15} className="rel-row-arrow"/>
     </a>
    </li>)}
   </ol>
  </section>}
 </>;
}
function ReleasesIndexPage(){
 useDocumentMeta({title:'Releases — SCOUT',description:'Every version of SCOUT: release notes, dates and installer checksums for current and past releases.',robots:'index, follow'});
 const load=useJson('/api/releases',body=>(Array.isArray(body?.releases)?body.releases:[]) as ReleaseView[]);
 return <Shell>
  <div className="site-page-head">
   <span className="site-section-eyebrow">RELEASES</span>
   <h1>Every version of SCOUT</h1>
   <p>What changed, when it shipped, and the checksum of each installer. An installed SCOUT checks for the newest release by itself.</p>
   <div className="rel-head-links"><a href="/changelogs"><History size={14}/>Full changelog</a><a href="/api/updates/latest"><Rss size={14}/>Update channel</a></div>
  </div>
  <Status load={load} what="releases"/>
  {load.state==='ready'&&<ReleaseList releases={load.data}/>}
  {load.state==='missing'&&<EmptyReleases/>}
 </Shell>;
}

// ---------------------------------------------------------------- /releases/<version>
export function ReleaseDetail({release,newer,older}:{release:ReleaseView;newer:string|null;older:string|null}){
 return <div className="rel-detail">
  <article className="rel-article">
   <header className="rel-detail-head">
    <a className="rel-back" href="/releases"><ArrowLeft size={14}/>All releases</a>
    <div className="rel-hero-top"><span className="rel-version-chip">v{release.version}</span><Badges release={release}/>{release.date!==null&&<time dateTime={new Date(release.date).toISOString().slice(0,10)}>{formatDate(release.date)}</time>}</div>
    <h1>{release.title||`SCOUT ${release.version}`}</h1>
   </header>
   {release.notes?<Markdown source={release.notes} className="md rel-notes"/>:<p className="rel-status">No notes were written for this release.</p>}
   <nav className="rel-pager" aria-label="Other releases">
    {older?<a href={releasePath(older)}><ArrowLeft size={14}/><span><small>Older</small>v{older}</span></a>:<span/>}
    {newer?<a href={releasePath(newer)} className="next"><span><small>Newer</small>v{newer}</span><ArrowRight size={14}/></a>:<span/>}
   </nav>
  </article>
  <aside className="rel-aside" aria-label="Release details">
   <div className="site-card">
    <h2 className="rel-aside-title">Release details</h2>
    <Facts release={release}/>
    {release.url&&<a className="button primary wide" href="/download"><Download size={15}/>Get SCOUT</a>}
    <p className="site-fineprint">{release.verifiable
     ?'Installed apps download this version from Desktop app → Updates and install it only when its SHA-256 matches.'
     :release.url?'This release has no SHA-256, so installed apps will not install it by themselves: download it from your account.'
     :'Notes only: there is no installer for this version.'}</p>
   </div>
  </aside>
 </div>;
}
function ReleaseDetailPage({version}:{version:string}){
 const load=useJson(`/api/releases/${encodeURIComponent(version)}`,body=>body as {release:ReleaseView;newer:string|null;older:string|null});
 const release=load.state==='ready'?load.data.release:null;
 useDocumentMeta({
  title:release?`SCOUT ${release.version}${release.title?`: ${release.title}`:''} — Release notes`:`SCOUT ${version} — Release notes`,
  description:release?.summary||`Release notes for SCOUT ${version}.`,
  robots:load.state==='missing'?'noindex, follow':'index, follow',
 });
 // /releases/latest settles on the version's own address, which is the one worth sharing.
 useEffect(()=>{if(release&&version==='latest') history.replaceState(history.state,'',releasePath(release.version)+location.hash)},[release,version]);
 // Anchors inside the notes exist only once they are rendered.
 useEffect(()=>{if(release&&location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView()},[release]);
 return <Shell wide>
  <Status load={load} what="release notes"/>
  {load.state==='missing'&&<div className="site-page-head"><span className="site-section-eyebrow">RELEASES</span><h1>There is no SCOUT {version}</h1><p>That version has not been released. <a href="/releases">See every release</a>.</p></div>}
  {load.state==='ready'&&<ReleaseDetail release={load.data.release} newer={load.data.newer} older={load.data.older}/>}
 </Shell>;
}

// ---------------------------------------------------------------- /changelogs
// Posts about any change (changelog/*.md: a website fix needs no app release) and the app releases,
// newest first. A tag filter narrows it; the filter lives in the address (?tag=security) so it can be
// shared.
export interface ChangelogEntry {id:string;kind:'post'|'release';title:string;date:number|null;tags:string[];notes:string;summary:string;version:string|null}
export const RELEASE_TAG='App release';
const tagSlug=(tag:string)=>tag.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
/** The tags to filter by, most used first, app releases always last. */
export function changelogTags(entries:ChangelogEntry[]):string[]{
 const counts=new Map<string,number>();
 for(const entry of entries) for(const tag of entry.tags) if(tag!==RELEASE_TAG) counts.set(tag,(counts.get(tag)||0)+1);
 const tags=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([tag])=>tag);
 return entries.some(entry=>entry.kind==='release')?[...tags,RELEASE_TAG]:tags;
}
const monthOf=(ms:number|null)=>ms===null?'Undated':new Date(ms).toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'});
export function Changelog({entries,tag,onTag}:{entries:ChangelogEntry[];tag:string|null;onTag:(tag:string|null)=>void}){
 if(!entries.length) return <section className="site-card rel-empty">
  <span className="site-card-icon"><History size={17}/></span>
  <h2>Nothing in the changelog yet</h2>
  <p>Changes to SCOUT, the website and your account appear here as they ship.</p>
 </section>;
 const tags=changelogTags(entries);
 const shown=tag?entries.filter(entry=>entry.tags.some(item=>tagSlug(item)===tag)):entries;
 const months:{month:string;entries:ChangelogEntry[]}[]=[];
 for(const entry of shown){const month=monthOf(entry.date);const last=months[months.length-1];if(last?.month===month) last.entries.push(entry);else months.push({month,entries:[entry]})}
 return <div className="docs-main rel-changelog">
  <aside className="docs-toc rel-filter" aria-label="Filter the changelog">
   <div className="docs-toc-title"><History size={15}/>Show</div>
   <div className="docs-toc-group">
    <a href="/changelogs" className={tag===null?'active':''} aria-current={tag===null?'true':undefined} onClick={event=>{event.preventDefault();onTag(null)}}>Everything<span className="rel-count">{entries.length}</span></a>
    {tags.map(item=>{const slug=tagSlug(item);const count=entries.filter(entry=>entry.tags.includes(item)).length;return <a key={slug} href={`/changelogs?tag=${slug}`} className={tag===slug?'active':''} aria-current={tag===slug?'true':undefined} onClick={event=>{event.preventDefault();onTag(slug)}}>{item}<span className="rel-count">{count}</span></a>})}
   </div>
  </aside>
  <article className="docs-article">
   {!shown.length&&<p className="rel-status">Nothing is tagged like that. <a href="/changelogs" onClick={event=>{event.preventDefault();onTag(null)}}>Show everything</a>.</p>}
   {months.map(group=><section key={group.month} className="rel-month" aria-label={group.month}>
    <h2 className="rel-month-title">{group.month}</h2>
    {group.entries.map(entry=><section key={entry.id} id={entry.id} className={'rel-log-entry '+entry.kind}>
     <div className="rel-hero-top">
      {entry.date!==null&&<time dateTime={new Date(entry.date).toISOString().slice(0,10)}>{formatDate(entry.date)}</time>}
      {entry.kind==='release'&&<span className="rel-version-chip">v{entry.version}</span>}
      {entry.tags.map(item=><span key={item} className={'rel-tag'+(item===RELEASE_TAG?' release':'')}>{item}</span>)}
     </div>
     <h3><a href={`#${entry.id}`}>{entry.title}</a></h3>
     {entry.notes?<Markdown source={entry.notes} headingOffset={2} idPrefix={entry.id+'-'} className="md rel-notes"/>:<p className="rel-status">No notes were written for this release.</p>}
     {entry.version&&<a className="rel-permalink" href={releasePath(entry.version)}>{entry.kind==='release'?'Release page':'Release notes'} for v{entry.version}<ArrowRight size={13}/></a>}
    </section>)}
   </section>)}
  </article>
 </div>;
}
function ChangelogPage(){
 useDocumentMeta({title:'Changelog — SCOUT',description:'Everything that changes in SCOUT: the app, the website and accounts, newest first.',robots:'index, follow'});
 const load=useJson('/api/changelog',body=>(Array.isArray(body?.entries)?body.entries:[]) as ChangelogEntry[]);
 const [tag,setTag]=useState<string|null>(()=>new URLSearchParams(location.search).get('tag'));
 const choose=(next:string|null)=>{
  setTag(next);
  const params=new URLSearchParams(location.search);
  if(next) params.set('tag',next);else params.delete('tag');
  const query=params.toString();
  history.replaceState(history.state,'',location.pathname+(query?`?${query}`:''));
 };
 useEffect(()=>{if(load.state==='ready'&&location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView()},[load.state]);
 return <Shell wide>
  <div className="site-page-head">
   <span className="site-section-eyebrow">CHANGELOG</span>
   <h1>What’s new in SCOUT</h1>
   <p>Every change, newest first: the app, the website and your account. App versions also have their <a href="/releases">own release pages</a> with the installer’s checksum.</p>
  </div>
  <Status load={load} what="changelog"/>
  {load.state==='ready'&&<Changelog entries={load.data} tag={tag} onTag={choose}/>}
  {load.state==='missing'&&<Changelog entries={[]} tag={null} onTag={choose}/>}
 </Shell>;
}

// ---------------------------------------------------------------- /api/updates/latest
export function UpdateChannel({offer,release}:{offer:UpdateOfferView|null;release:ReleaseView|null}){
 if(!offer) return <>
  <div className="site-page-head">
   <span className="site-section-eyebrow">UPDATE CHANNEL</span>
   <h1>No update published yet</h1>
   <p>Installed copies of SCOUT check this address every few hours. Nothing is offered to them until a release with an installer is published.</p>
   <div className="rel-head-links"><a href="/releases"><Package size={14}/>Releases</a><a href="/changelogs"><History size={14}/>Changelog</a></div>
  </div>
  <ChannelJson/>
 </>;
 const view:ReleaseView=release??{version:offer.version,title:offer.title??null,date:offer.publishedAt,notes:'',summary:offer.notes,url:offer.url,sha256:offer.sha256,sizeBytes:offer.sizeBytes,verifiable:!!offer.sha256,latest:true};
 return <>
  <div className="site-page-head">
   <span className="site-section-eyebrow">UPDATE CHANNEL</span>
   <h1>SCOUT {offer.version} is the latest release</h1>
   <p>{offer.sha256
    ?'Installed copies of SCOUT see this release within a few hours, under Desktop app → Updates. They download it, check its SHA-256 and install it when you press Install & restart.'
    :'Installed copies of SCOUT see this release, but it has no SHA-256, so they will ask you to download it from your account instead of installing it themselves.'}</p>
  </div>
  <div className="rel-detail">
   <article className="rel-article">
    <div className="rel-hero-top"><span className="rel-version-chip">v{view.version}</span><Badges release={view}/>{view.date!==null&&<time>{formatDate(view.date)}</time>}</div>
    <h2 className="rel-channel-title">{view.title||'What’s new'}</h2>
    {view.notes?<Markdown source={view.notes} headingOffset={1} className="md rel-notes"/>:view.summary?<p className="rel-summary">{view.summary}</p>:<p className="rel-status">No notes were written for this release.</p>}
    <a className="rel-permalink" href={releasePath(view.version)}>Release page for v{view.version}<ArrowRight size={13}/></a>
   </article>
   <aside className="rel-aside" aria-label="Release details">
    <div className="site-card"><h2 className="rel-aside-title">What apps are offered</h2><Facts release={view}/><a className="button primary wide" href="/download"><Download size={15}/>Get SCOUT</a></div>
    <ChannelJson/>
   </aside>
  </div>
 </>;
}
function ChannelJson(){
 return <p className="site-fineprint rel-json">This address answers SCOUT apps in JSON. <a href="/api/updates/latest?format=json">View the JSON</a></p>;
}
function UpdateChannelPage(){
 useDocumentMeta({title:'Update channel — SCOUT',description:'The SCOUT release installed apps are offered right now.',robots:'noindex, follow'});
 const offer=useJson('/api/updates/latest?format=json',body=>(body?.release??null) as UpdateOfferView|null);
 const version=offer.state==='ready'&&offer.data?offer.data.version:null;
 const notes=useJson(version?`/api/releases/${encodeURIComponent(version)}`:null,body=>(body?.release??null) as ReleaseView|null);
 const ready=offer.state==='missing'||(offer.state==='ready'&&(!version||notes.state!=='loading'));
 return <Shell wide>
  {offer.state==='failed'?<Status load={offer} what="update channel"/>:!ready?<Status load={{state:'loading'}} what="update channel"/>
   :<UpdateChannel offer={offer.state==='ready'?offer.data:null} release={notes.state==='ready'?notes.data:null}/>}
 </Shell>;
}

export function ReleasesRouter({route}:{route:ReleaseRoute}){
 if(route.kind==='list') return <ReleasesIndexPage/>;
 if(route.kind==='changelog') return <ChangelogPage/>;
 if(route.kind==='channel') return <UpdateChannelPage/>;
 return <ReleaseDetailPage version={route.version}/>;
}
