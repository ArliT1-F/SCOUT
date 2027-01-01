import React from 'react';
import {Download} from 'lucide-react';
import type {AccountView,BetaStatusView} from '../server/beta';
// The account pieces the website and the app both show. Anything only the app shows belongs in
// src/account-cards.tsx, so the website does not download it.
export const statusLabel=(status:string)=>status==='approved'?'APPROVED':status==='rejected'?'NOT APPROVED':status==='revoked'?'REVOKED':'IN REVIEW';
export const statusTone=(status:string)=>status==='approved'?'ok':status==='rejected'||status==='revoked'?'bad':'warn';
export function Notice({tone='bad',children}:{tone?:'bad'|'ok'|'warn';children:React.ReactNode}){return <p className={`site-notice ${tone}`} role="alert">{children}</p>}
// The download gate is the one thing the closed beta actually enforces, so it is its own component:
// what the download page shows depends only on the account's status, and a test can render both states.
export function DownloadCard({account,download}:{account:AccountView;download:BetaStatusView['download']}){
 return <section className={`site-card site-download ${account.status==='approved'?'':'locked'}`}>
  <span className="site-card-icon"><Download size={17}/></span>
  <h3>Download the launcher</h3>
  {account.status==='approved'?<>
   <p className="site-card-lead">The panel, the overlays and the CS2 setup in a single Windows installer. Nothing else to install.</p>
   <div className="site-download-meta">
    <span>WINDOWS 10/11 · x64</span><span>{download?.version||'SCOUT-Setup.exe'}</span><span>INSTALLS PER USER</span>
   </div>
   <a className="button primary wide" href={download?.url||'#'} target="_blank" rel="noreferrer"><Download size={15}/>Download for Windows</a>
   {download?.notes&&<p className="site-fineprint">{download.notes}</p>}
   {download?.releaseNotes&&<p className="site-fineprint"><a href={download.releaseNotes}>What’s new in this version</a> · <a href="/changelogs">Changelog</a></p>}
   <p className="site-fineprint">The installer finds your CS2 folder and sets it up for you. Your teams, uploads and recordings are kept separately, so updates never touch them.</p>
  </>:<>
   <p className="site-card-lead">{account.status==='rejected'?'The download opens for approved organisers. This application was not approved for the closed beta.':'The download unlocks as soon as your application is approved.'}</p>
   <div className="site-download-meta locked"><span>STATUS: {statusLabel(account.status)}</span></div>
   <button className="button wide" disabled><Download size={15}/>Available after approval</button>
  </>}
 </section>;
}
