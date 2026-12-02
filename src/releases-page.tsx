import React, {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, ArrowUpRight, Check, Copy, Download, History, Package, Rss, ShieldCheck, ShieldAlert} from 'lucide-react';
import {SiteNav, SiteFooter, useDocumentMeta} from './site';
import {Markdown} from './markdown';

// scoutcs2.xyz/releases, /releases/<version>, /changelogs, and /api/updates/latest when a browser opens
// it. The notes are changelog/<version>.md in the repository (server/changelog.ts), merged with the
// releases published from Operations, and rendered as Markdown (src/markdown.tsx).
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
export const versionAnchor=(version:string)=>'v'+version.replace(/[^0-9A-Za-z]+/g,'-');
export function Changelog({releases}:{releases:ReleaseView[]}){
 const [active,setActive]=useState(releases[0]?.version||'');
 useEffect(()=>{
  if(typeof IntersectionObserver==='undefined'||!releases.length) return;
  const observer=new IntersectionObserver(entries=>{const visible=entries.filter(entry=>entry.isIntersecting).sort((a,b)=>a.boundingClientRect.top-b.boundingClientRect.top)[0];if(visible) setActive((visible.target as HTMLElement).dataset.version||'')},{rootMargin:'-15% 0px -75% 0px'});
  for(const release of releases){const node=document.getElementById(versionAnchor(release.version));if(node) observer.observe(node)}
  return ()=>observer.disconnect();
 },[releases]);
 if(!releases.length) return <EmptyReleases/>;
 return <div className="docs-main rel-changelog">
  <aside className="docs-toc" aria-label="Versions">
   <div className="docs-toc-title"><History size={15}/>Versions</div>
   <div className="docs-toc-group">
    {releases.map(release=><a key={release.version} href={`#${versionAnchor(release.version)}`} className={active===release.version?'active':''}>
     v{release.version}{release.latest&&<span className="rel-toc-latest">Latest</span>}
    </a>)}
   </div>
  </aside>
  <article className="docs-article">
   {releases.map(release=><section key={release.version} id={versionAnchor(release.version)} data-version={release.version} className="rel-log-entry">
    <div className="rel-hero-top"><span className="rel-version-chip">v{release.version}</span><Badges release={release}/>{release.date!==null&&<time dateTime={new Date(release.date).toISOString().slice(0,10)}>{formatDate(release.date)}</time>}</div>
    <h2><a href={`#${versionAnchor(release.version)}`}>{release.title||`SCOUT ${release.version}`}</a></h2>
    {release.notes?<Markdown source={release.notes} headingOffset={1} idPrefix={versionAnchor(release.version)+'-'} className="md rel-notes"/>:<p className="rel-status">No notes were written for this release.</p>}
    <a className="rel-permalink" href={releasePath(release.version)}>Release page for v{release.version}<ArrowRight size={13}/></a>
   </section>)}
  </article>
 </div>;
}
function ChangelogPage(){
 useDocumentMeta({title:'Changelog — SCOUT',description:'Everything that changed in SCOUT, version by version.',robots:'index, follow'});
 const load=useJson('/api/releases',body=>(Array.isArray(body?.releases)?body.releases:[]) as ReleaseView[]);
 useEffect(()=>{if(load.state==='ready'&&location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView()},[load.state]);
 return <Shell wide>
  <div className="site-page-head">
   <span className="site-section-eyebrow">CHANGELOG</span>
   <h1>What’s new in SCOUT</h1>
   <p>Every change, newest first. Each version also has its <a href="/releases">own release page</a> with the installer’s checksum.</p>
  </div>
  <Status load={load} what="changelog"/>
  {load.state==='ready'&&<Changelog releases={load.data}/>}
  {load.state==='missing'&&<EmptyReleases/>}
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
