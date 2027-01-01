import React from 'react';
import {createRoot} from 'react-dom/client';
import {loadPage} from './load-page';
import {isSiteRoute,releaseRouteFor,trimPath,pageFor,type SiteRoute} from './routes';
import './style.css';
import './landing.css';
import './platform-admin.css';
// The entry every address shares. It only works out which page was asked for and downloads that one:
// a page imported here with a plain `import` would be downloaded by every visitor and every OBS source.
// Three surfaces, deliberately separated:
//   * the website (src/site.tsx): landing, application, sign-in and the installer download, plus the
//     docs, the release notes and the owner's admin desk at /admin — public pages, no broadcast controls;
//   * the app (src/panel.tsx): /app is its dashboard, / and /panel are the operator's overlay settings.
//     The Tauri shell opens exactly these on the local host;
//   * the outputs (src/outputs.tsx): /obs, /game and /radar, public so an OBS browser source never
//     needs a token.
const trimmedPath=trimPath(location.pathname);
const pageName=pageFor(location.pathname);
const isOutputRoute=pageName==='outputs';
const siteRoute:SiteRoute|null=isSiteRoute(trimmedPath)?trimmedPath:null;
const releaseRoute=releaseRouteFor(location.pathname);
const isPlatformAdminRoute=pageName==='platform-admin';
// Opt-in browser-only aid: /obs?checker=1 draws a checkerboard behind the canvas so an operator can
// prove the page is transparent in a normal browser. Never add it to the OBS source URL.
const showChecker=isOutputRoute&&new URLSearchParams(location.search).get('checker')==='1';
// Tag the document transparent *before* the first paint. OBS composites the browser source over the
// game capture, so any html/body background (or one applied only after mount) shows up as black bars
// covering the whole frame. Doing this at module scope guarantees frame one is already transparent.
if(isOutputRoute){document.documentElement.classList.add('output-root');document.body?.classList.add('output-body')}
// Script errors on this host's own pages go to the host, which forwards them only when the owner has
// switched error reports on (server/reports.ts). Website pages never report. At most ten per page load.
if(!siteRoute&&!isPlatformAdminRoute&&typeof window!=='undefined'){
 let sent=0;
 const report=(message:string,stack:string)=>{if(!message||sent++>=10) return;fetch('/api/errors',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:isOutputRoute?'output':'panel',message:message.slice(0,500),stack:stack.slice(0,4000)})}).catch(()=>{})};
 addEventListener('error',event=>report(String(event.message||'Script error'),String((event as ErrorEvent).error?.stack||'')));
 addEventListener('unhandledrejection',event=>{const reason:any=event.reason;report(String(reason?.message||reason||'Unhandled rejection'),String(reason?.stack||''))});
}
async function page():Promise<React.ReactElement>{
 if(isOutputRoute){const {OutputPage}=await import('./outputs');return <OutputPage radarOnly={trimmedPath==='/radar'} showChecker={showChecker}/>}
 if(pageName==='panel'){const {PanelApp}=await import('./panel');return <PanelApp/>}
 if(pageName==='docs-page'){const {DocsPage}=await import('./docs-page');return <DocsPage/>}
 if(releaseRoute){const {ReleasesRouter}=await import('./releases-page');return <ReleasesRouter route={releaseRoute}/>}
 if(isPlatformAdminRoute){const {PlatformAdminPage}=await import('./platform-admin');return <PlatformAdminPage/>}
 const {SiteRouter,LoginPage,MovedDashboardPage}=await import('./site');
 if(siteRoute&&siteRoute!=='/docs') return <SiteRouter route={siteRoute}/>;
 // /dashboard was the website's account desk. It is the app's now; old bookmarks (and any launcher
 // that still prints the old verification link) get an explanation, or the code form they came for.
 const params=new URLSearchParams(location.search);
 const legacyCode=trimmedPath==='/dashboard'?params.get('link')||params.get('device'):null;
 return legacyCode?<LoginPage linkCode={legacyCode} next="/download"/>:<MovedDashboardPage/>;
}
const root=createRoot(document.getElementById('root')!);
const loadFailed=()=>root.render(<div className="unlock-screen"><div className="unlock-card">
 <h1>This page did not load</h1>
 <p className="unlock-lead">Part of SCOUT could not be downloaded. Check the connection to the host, then reload.</p>
 <button className="button primary wide" type="button" onClick={()=>location.reload()}>Reload</button>
</div></div>);
void loadPage(page,{unattended:isOutputRoute,onGiveUp:loadFailed}).then(element=>{if(element) root.render(element)});
