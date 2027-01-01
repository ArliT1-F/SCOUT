import express from 'express';
import {surfaceFromEnv,websitePathAllowed} from './surface.js';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {readFile,writeFile,rename,mkdir,readdir,unlink} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';
import {MatchStore,FeedMonitor,DEFAULT_TOKEN_REMOTE,type TokenSource} from './state.js';
import {EventTracker} from './events.js';
import {SideTracker,configSides} from './sides.js';
import {seriesState} from './series.js';
import {configSchema,normalizeConfig,type ScoutConfig} from './config.js';
import {layoutSchema,type LayoutConfig} from './layout.js';
import {defaultOverlay,overlaySchema,type OverlayConfig} from './overlay.js';
import {OperatorDirectory} from './operators.js';
import {ControlLease,type LeasePrincipal} from './lease.js';
import {AuditTrail} from './audit.js';
import {GsiRecorder,MatchArchiveStore} from './recordings.js';
import {createEventPack,eventPackSchema,restoreEventPack,detectImageMime} from './packs.js';
import {fetchStartggEvent,parseEventSlug,StartggError} from './startgg.js';
import {cs2Connection,Cs2FolderError,DEFAULT_GSI_TOKEN} from './cs2.js';
import {StartggTokenStore} from './startgg-token.js';
import {radarsSchema} from './radars.js';
import {UPLOAD_DIRS,referencedUploads,isPrunable} from './uploads.js';
import {controlsSchema,defaultControls,SCENE_IDS,type Controls} from './controls.js';
import {ObsBridge} from './obs.js';
import {VmixBridge,vmixConfigSchema,type VmixConfig} from './vmix.js';
import {obsConfigSchema,defaultObsConfig,planObsToScout,type ObsConfig} from './obs-config.js';
import {PanelAuth,PANEL_COOKIE,cookieValue,isLoopbackAddress,originTrusted,requestIsSecure,clearedCookie,panelUrls,hasCapability,type PanelSessionView,type PanelCapability,type Principal,type PanelRole} from './auth.js';
import {appPath,resolveDistDir,readInstalledEnv} from './runtime.js';
import {hostname} from 'node:os';
import {createBetaService,Installation,ACCOUNT_COOKIE,CLIENT_ADDRESS_HEADER,ACCOUNT_TTL_MS,accountCookie,clearedAccountCookie,DEVICE_POLL_INTERVAL_MS,DEFAULT_DOWNLOAD_URL,DEFAULT_DOWNLOAD_VERSION,MAX_REVOKE_REASON,type BetaContext,type BetaResult,type BetaRuntime} from './beta.js';
import {LicenceMonitor} from './licensing.js';
import {PlatformStore,publicSettings,isPlatformOwner,platformOwnerEmail,normalizeEmail,METRIC_KINDS,type MetricKind,type MetricEvent,configHash} from './platform.js';
import {PlatformDeviceService,PlatformSyncAgent,SyncOutbox} from './platform-sync.js';
import {ReleaseRegistry,RequestLog,healthSnapshot} from './operations.js';
import {ReleaseNotes,latestInstallable,type ReleaseView} from './changelog.js';
import {loadEnvFile} from './env.js';
import {createAccountService} from './account-service.js';
import {supabaseConfiguration} from './supabase-store.js';
import {forwardAsyncErrors} from './async-routes.js';
import {Logbook,mask} from './logbook.js';
import {HighlightTracker} from './insights.js';
import {SkinTracker} from './skins.js';
import {ErrorReporter,ReportInbox,reportSchema,scrub,type ReportSource} from './reports.js';
import {writeFileSync} from 'node:fs';
import {UpdateManager,DEFAULT_UPDATE_URL} from './updates.js';
import {ShellControl,ShellSettingsError,SHELL_COMMANDS,type ShellCommand} from './shell.js';
// The host log the app's Host log panel shows (server/logbook.ts). Captured before anything else runs,
// so start-up lines are in it too; every secret the host knows is masked before a line is kept.
const extraSecrets:Array<()=>string>=[];
const SECRET_ENV=['SCOUT_PANEL_TOKEN','GSI_TOKEN','SCOUT_BETA_API_KEY','SCOUT_STARTGG_TOKEN','SUPABASE_SERVICE_ROLE_KEY','SCOUT_EMAIL_API_KEY','SCOUT_EMAIL_ENCRYPTION_KEY','OBS_WS_PASSWORD','DATABASE_URL'];
const logbook=new Logbook(()=>[...SECRET_ENV.map(name=>String(process.env[name]||'')),...extraSecrets.map(read=>{try{return read()}catch{return ''}})]).capture();
// Optional `.env` next to the working directory (copy .env.example). Real environment variables win;
// a missing file is silent. This runs before any setting below is read, so `npm start` needs no shell
// wrapper on Windows and systemd units can keep using EnvironmentFile=.
loadEnvFile();
const surface=surfaceFromEnv();
// A broadcast host must outlive one failed request: async route rejections go to the error handler
// (server/async-routes.ts), and a stray rejection elsewhere (a fire-and-forget OBS call, a timer) is
// logged instead of exiting the process, which is Node's default.
const app=forwardAsyncErrors(express());
// Error reports (server/reports.ts): off until the owner switches them on. `reportError` is replaced
// once the reporter exists; anything earlier is only logged.
let reportError:(source:ReportSource,error:unknown)=>void=()=>{};
const reportSecrets=()=>[...SECRET_ENV.map(name=>String(process.env[name]||'')),...extraSecrets.map(read=>{try{return read()}catch{return ''}})];
process.on('unhandledRejection',reason=>{console.error('[host] unhandled promise rejection — the host keeps running:',reason instanceof Error?reason.stack||reason.message:String(reason));reportError('host',reason)});
// The process ends right after an uncaught exception, so it is written down now and sent on the next start.
process.on('uncaughtExceptionMonitor',error=>{try{writeFileSync('config/last-crash.json',JSON.stringify({message:scrub(String(error?.message||error),reportSecrets()),stack:scrub(String(error?.stack||''),reportSecrets()),at:Date.now()}))}catch{}});
// Route matching is exact, including path case; configure before the first middleware initializes Express's router.
app.set('case sensitive routing',true);
// Behind a reverse proxy (Render, nginx, a tunnel) every visitor arrives from the proxy's own address,
// so the beta's per-visitor limits (sign-in failures, applications, password recovery) would count
// everybody together. SCOUT_TRUST_PROXY is the number of proxies in front of this host: their
// X-Forwarded-For entries name the visitor. Unset, the header is ignored, because anyone can write it.
// Panel authority never uses this — a request is "this machine" only by its own socket (server/auth.ts).
const trustedProxyHops=Math.max(0,Number.parseInt(process.env.SCOUT_TRUST_PROXY||'',10)||0);
if(trustedProxyHops) app.set('trust proxy',trustedProxyHops);
const clientAddress=(req:express.Request)=>(trustedProxyHops?req.ip:undefined)||req.socket.remoteAddress||'unknown';
// Give every HTTP response a server-generated correlation ID. Preserve all established response
// fields; error JSON gains only an additive requestId so existing local clients remain compatible.
app.use((req,res,next)=>{
 const requestId=randomUUID();
 res.setHeader('X-Request-Id',requestId);
 res.setHeader('Referrer-Policy','no-referrer');
 const sendJson=res.json.bind(res);
 res.json=((body:any)=>{
  if(res.statusCode>=400&&body&&typeof body==='object'&&!Array.isArray(body)&&'error'in body&&!('requestId'in body))
   body={...body,requestId};
  return sendJson(body);
 }) as typeof res.json;
 next();
});
// Routes are matched case-sensitively, like the gate below, so case aliases cannot route around it.
app.get('/api/surface',(_req,res)=>res.json({surface}));
if(surface==='site'){
 app.use((req,res,next)=>{
  if(!websitePathAllowed(req.path)){res.status(404).json({error:'Broadcast controls are available only on your SCOUT host.',code:'host-only'});return}
  if(req.path==='/'){res.redirect(302,'/welcome');return}
  next();
 });
}

const server=createServer(app), store=new MatchStore(), events=new EventTracker(), sides=new SideTracker();
// Multi-kills and clutches (server/insights.ts), tracked here so every output shows the same callout.
const highlights=new HighlightTracker();
// The opt-in “most valuable skin” layer: Steam Market prices, looked up twice per map (server/skins.ts).
const skins=new SkinTracker({cacheFile:'config/skin-prices.json',mr:()=>Number((config as any)?.mr)||12,onChange:()=>broadcast(),log:message=>console.log(message)});
const port=Number(process.env.PORT)||8080;
// ---- Operator access from another machine (server/auth.ts). Reads stay open on purpose: the OBS
// browser source of a second machine has to load /obs and its WebSocket feed with no credentials, and
// so does a wall display. Everything that *changes* the broadcast needs authority: the operator at
// this machine, or a session unlocked with the panel token. With no SCOUT_PANEL_TOKEN the host
// generates one per run and prints it here — the console is the only place it is ever shown.
const panelToken=process.env.SCOUT_PANEL_TOKEN?.trim()||'';
let operatorStore=new OperatorDirectory();
try{operatorStore=new OperatorDirectory(JSON.parse(await readFile('config/operators.json','utf8')))}catch(error:any){if(error?.code!=='ENOENT')console.warn('[operators] config/operators.json is invalid — using an empty operator directory:',error.message)}
const panel=new PanelAuth({
 token:panelToken,operatorTokens:operatorStore.credentials,
 remoteEnabled:process.env.SCOUT_REMOTE?.toLowerCase()!=='off',
 requireLocalToken:process.env.SCOUT_REQUIRE_TOKEN==='1',
 allowedHosts:process.env.SCOUT_ALLOWED_HOSTS,
});
const lease=new ControlLease();
const audit=new AuditTrail('recordings');await audit.load();
if(surface==='host')await skins.load();
// The desktop shell's switches (server/shell.ts): the overlay on/off, its hotkeys, and the shell's own report.
const shell=await new ShellControl().load();
const recorder=new GsiRecorder('recordings');await recorder.initialize(process.env.LOG_GSI==='1');
const archives=new MatchArchiveStore('recordings/matches.json');await archives.load();
// ---- Closed beta (server/beta.ts): who may download the launcher, and which installation belongs
// to which website account. Local by default — the host *is* the beta, and applications, invites
// and launcher links live in config/beta/ next to the operator data. Point SCOUT_BETA_API_URL at a
// hosted account service to move all of that off the machine; the /api/beta/* paths stay the same,
// so the panel, the landing page and the launcher need no changes.
const betaDir=process.env.SCOUT_BETA_DIR||'config/beta';
let betaApiUrl=process.env.SCOUT_BETA_API_URL||readInstalledEnv('SCOUT_BETA_API_URL');
let betaApiKey=process.env.SCOUT_BETA_API_KEY||readInstalledEnv('SCOUT_BETA_API_KEY');
const requireLicence=process.env.SCOUT_REQUIRE_LICENCE||readInstalledEnv('SCOUT_REQUIRE_LICENCE');
const platformUrl=process.env.SCOUT_PLATFORM_URL||readInstalledEnv('SCOUT_PLATFORM_URL');
let embeddedAccountService:Awaited<ReturnType<typeof createAccountService>>|null=null;
if(!betaApiUrl&&(process.env.SCOUT_EMBED_ACCOUNT_SERVICE==='1'||Boolean(supabaseConfiguration()))){
 if(!betaApiKey){betaApiKey=randomUUID();process.env.SCOUT_BETA_API_KEY=betaApiKey}
 embeddedAccountService=await createAccountService({
  host:'127.0.0.1',
  port:0,
  apiKey:betaApiKey,
  download:{url:process.env.SCOUT_DOWNLOAD_URL||DEFAULT_DOWNLOAD_URL,version:process.env.SCOUT_DOWNLOAD_VERSION||DEFAULT_DOWNLOAD_VERSION,notes:process.env.SCOUT_DOWNLOAD_NOTES||''},
 });
 betaApiUrl=embeddedAccountService.url;
 console.log(`[accounts] embedded account service active on ${embeddedAccountService.url} (${supabaseConfiguration()?'Supabase PostgreSQL':'SQLite'})`);
}
const beta:BetaRuntime=createBetaService({
 dir:betaDir,
 apiUrl:betaApiUrl,
 apiKey:betaApiKey,
 autoApprove:process.env.SCOUT_BETA_AUTO_APPROVE==='1',
 host:hostname(),
 download:{url:process.env.SCOUT_DOWNLOAD_URL||DEFAULT_DOWNLOAD_URL,version:process.env.SCOUT_DOWNLOAD_VERSION||DEFAULT_DOWNLOAD_VERSION,notes:process.env.SCOUT_DOWNLOAD_NOTES||''},
});
if(beta.local){
 await beta.local.load();
 const localMailTimer=setInterval(()=>{void beta.local!.deliverPending()},30_000);localMailTimer.unref();
}
const installation=new Installation(path.join(betaDir,'installation.json'));await installation.load();
// Is this installation entitled to run? Local installs are their own authority; a hosted account
// service is asked at most every 15 minutes and its answer is cached (server/licensing.ts). The
// broadcast is never gated on it — see docs/BETA.md.
const platformFile=process.env.SCOUT_PLATFORM_FILE||'config/platform/store.json';
const platform=await new PlatformStore(platformFile).load();
let platformSync:PlatformSyncAgent|undefined;
async function refreshPlatformSettings(){
 if(!beta.launcher.settings)return;
 const result=await beta.launcher.settings();
 if(result.ok)await platform.setSettings(result.value.settings);
}
if(beta.mode==='hosted') await refreshPlatformSettings().catch(()=>{});
const devicePlatform=new PlatformDeviceService(platform,beta.launcher,'public/uploads',refreshPlatformSettings);
if(!platformOwnerEmail()) console.log('[platform] SCOUT_OWNER_EMAIL is not set — the /admin platform panel stays closed until it names the SCOUT owner account.');
const licence=new LicenceMonitor({
 mode:beta.mode,
 source:beta.mode==='hosted'?beta.launcher:undefined,
 enforced:requireLicence==='1',
});
// Launcher distribution and health (server/operations.ts). Releases are published by an owner from
// the Operations tab; the files themselves live in public/download/, which is gitignored.
const releases=await new ReleaseRegistry('recordings/ops/releases.json','public/download').load();
// App releases (releases/<version>.md merged with the releases above) for /releases and installed apps,
// and changelog posts (changelog/*.md) for /changelogs (server/changelog.ts).
const releaseNotes=new ReleaseNotes({releases:appPath('releases'),changelog:appPath('changelog')},()=>releases.list());
// The download the website hands an approved account: the newest release that has an installer.
const downloadOffer=async()=>{
 const latest=latestInstallable(await releaseNotes.catalog());
 return latest&&{url:latest.url!,version:`SCOUT-Setup-${latest.version}.exe`,notes:latest.summary||(latest.date?`Released ${new Date(latest.date).toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})}`:''),releaseNotes:`/releases/${encodeURIComponent(latest.version)}`};
};
const requests=new RequestLog();
const startedAt=Date.now();
// What /healthz and the operations tab report: the manifest next to the program. The installer writes
// the release version into it; a checkout reports the repository's own.
const hostVersion=await readFile(appPath('package.json'),'utf8').then(text=>String(JSON.parse(text).version||'unknown')).catch(()=>'unknown');
const betaContext=(req:express.Request):BetaContext=>({address:clientAddress(req),userAgent:req.get('user-agent')||'',origin:betaOrigin(req),secure:requestIsSecure(req.headers)});
// The origin an invite link or a launcher code points at: the address the operator actually used,
// so the link works on the observer machine and on the phone that approves a launcher.
function betaOrigin(req:express.Request){
 const forwarded=(req.get('x-forwarded-proto')||'').split(',')[0].trim();
 const scheme=forwarded||(requestIsSecure(req.headers)?'https':'http');
 return `${scheme}://${req.get('host')||'localhost:'+port}`;
}
function sendBetaResult<T>(res:express.Response,result:BetaResult<T>,onOk?:(value:T)=>void){
 if(!result.ok){res.status(result.status).json({error:result.message,code:result.code});return}
 (onOk||((value:T)=>res.json(value)))(result.value);
}
const accountCookieId=(req:express.Request)=>cookieValue(req.get('cookie'),ACCOUNT_COOKIE);
// The launcher polls its own code in the background once a link is started, so the panel card flips
// to "linked" without anybody refreshing it. Only one timer runs, and it stops itself on a decision,
// on expiry, or when the pending code is replaced.
let prevGrenadeIds=new Set<string>();
let linkPoll:ReturnType<typeof setInterval>|null=null;
function watchInstallationLink(){
 if(linkPoll) return;
 const pending=installation.view().pending;
 if(!pending) return;
 const deviceCode=pending.deviceCode;
 linkPoll=setInterval(()=>{
  void (async()=>{
   const current=installation.view().pending;
   if(!current||current.deviceCode!==deviceCode){if(linkPoll)clearInterval(linkPoll);linkPoll=null;return}
   const poll=await beta.launcher.devicePoll({deviceCode});
   if(!poll.ok||installation.view().pending?.deviceCode!==deviceCode)return;
   const state=poll.value.status;
   if(state==='pending') return;
   if(linkPoll)clearInterval(linkPoll);
   linkPoll=null;
   if(state==='approved'&&installation.completeLink(poll.value)){
    await installation.save();
    void platformSync?.tick();
    console.log(`[beta] this installation is now linked to ${installation.view().email}`);
   }else{
    installation.touch();
    await installation.save();
    console.log(`[beta] the launcher code was ${state} — start a new link from the panel when you are ready.`);
   }
   broadcast();
  })();
 },DEVICE_POLL_INTERVAL_MS);
 linkPoll.unref?.();
}
if(panelToken&&panelToken.length<16) console.warn(`[panel] SCOUT_PANEL_TOKEN is only ${panelToken.length} characters — use a long random token when the network is not yours alone.`);
if(panel.tokenSource==='generated') console.log('[panel] No SCOUT_PANEL_TOKEN set, so this run has its own token. Set the variable to keep one token across restarts.');
if(panel.remoteEnabled){
 const nearby=panelUrls(port);
 console.log('[panel] Remote control is ON — open one of these from the other machine. The link carries the token, once:');
 for(const base of nearby.length?nearby:[`http://localhost:${port}`]) console.log(`[panel]   ${base}/?token=${encodeURIComponent(panel.token)}`);
 if(!nearby.length) console.log('[panel]   (no LAN address found — connect to this machine through its own address)');
} else console.log('[panel] Remote control is OFF (SCOUT_REMOTE=off): only a request from this machine can change the broadcast.');
// The token source is reported in status. The value appears once in the intentional startup unlock link,
// but is not persisted or repeated in request and audit logs.
// gsi_token.txt in the data directory is where Connect CS2 keeps a generated token; the desktop app and
// the launcher pass it in as GSI_TOKEN, and a host started any other way reads it here.
if(!process.env.GSI_TOKEN?.trim()){const saved=readInstalledEnv('GSI_TOKEN');if(saved)process.env.GSI_TOKEN=saved}
if(!process.env.SCOUT_CS2_CFG_DIR?.trim()){const saved=readInstalledEnv('SCOUT_CS2_CFG_DIR');if(saved)process.env.SCOUT_CS2_CFG_DIR=saved}
let tokenSource:TokenSource=process.env.GSI_TOKEN?'env':'default';
const feed=new FeedMonitor(tokenSource,port);
const cs2=cs2Connection({
 port,installed:Boolean(process.env.SCOUT_APP_ROOT),
 token:()=>process.env.GSI_TOKEN||DEFAULT_GSI_TOKEN,
 setToken:token=>{process.env.GSI_TOKEN=token;tokenSource='env';feed.tokenSource='env'},
});
// Operator configuration (teams, rosters, map series, tournament tree) is loaded through the same
// schema the panel saves with, so a hand-edited file is normalized exactly like a panel edit.
let config:ScoutConfig;
try{config=normalizeConfig(JSON.parse(await readFile('config/teams.json','utf8')))}
catch(error:any){console.error('[config] config/teams.json is invalid:',error.message);throw error}
// Radar calibration is operator data: pos_x/pos_y/scale from resource/overviews/<map>.txt, plus an
// optional image under public/radars/. A map without an entry has no radar, never a made-up one.
let radars:any={}; try {radars=JSON.parse(await readFile('config/radars.json','utf8'))} catch (error:any) {console.warn('[radars] config/radars.json unreadable — the radar stays off:',error.message)}
let controls:Controls=defaultControls;
try {controls=controlsSchema.parse(JSON.parse(await readFile('config/operator.json','utf8')))} catch{}
// Optional OBS Studio integration. config/obs.json is per-machine (gitignored); with no file the integration is off
// unless OBS_WS_URL is set. The password is never part of it — it only ever comes from OBS_WS_PASSWORD.
let obsConfig:ObsConfig=defaultObsConfig();
try {obsConfig=obsConfigSchema.parse({...defaultObsConfig(),...JSON.parse(await readFile('config/obs.json','utf8'))})} catch (error:any) {if(error?.code!=='ENOENT') console.warn('[obs] config/obs.json is invalid — using the defaults:',error.message)}
// Overlay element positions (event header, scoreboard, radar, killfeed, rosters, lower-third,
// economy bar, footer) are edited by dragging in the admin preview and saved to
// config/layout.json (gitignored — defaults live in the CSS). Missing file = CSS defaults.
let layout:LayoutConfig={elements:{}};
// A missing file is the normal first-run state (the file is gitignored and the CSS defaults apply),
// so only a file that exists but cannot be parsed is worth a warning.
try {layout=layoutSchema.parse(JSON.parse(await readFile('config/layout.json','utf8')))} catch (error:any) {try{await readFile('config/layout.json');console.warn('[layout] config/layout.json is invalid — the CSS defaults stay in use:',error.message)}catch{}}
// Overlay Studio state is versioned independently from the legacy position-only layout, so saved
// themes, layers and custom graphics can evolve without breaking older layout.json files.
let overlay:OverlayConfig=defaultOverlay();
try{overlay=overlaySchema.parse(JSON.parse(await readFile('config/overlay.json','utf8')))}catch(error:any){if(error?.code!=='ENOENT')console.warn('[overlay] config/overlay.json is invalid — using the production defaults:',error.message)}
// Team logos, map pictures, player portraits and radar images are operator uploads. They live under
// public/uploads/ (gitignored) and are stored as plain image files referenced by path from
// config/teams.json or config/radars.json.
const UPLOAD_ROOT='public/uploads';
const IMAGE_EXTS:Record<string,string>={'image/png':'png','image/jpeg':'jpg','image/jpg':'jpg','image/gif':'gif','image/webp':'webp','image/svg+xml':'svg'};
const UPLOAD_KINDS:Record<string,{dir:string;exts:Record<string,string>}>={
 logo:{dir:'logos',exts:IMAGE_EXTS},
 map:{dir:'maps',exts:IMAGE_EXTS},
 radar:{dir:'radars',exts:IMAGE_EXTS},
 player:{dir:'players',exts:IMAGE_EXTS},
 overlay:{dir:'overlays',exts:IMAGE_EXTS},
 sponsor:{dir:'sponsors',exts:IMAGE_EXTS},
};
for(const dir of UPLOAD_DIRS) await mkdir(path.join(UPLOAD_ROOT,dir),{recursive:true});
// Panel saves, imports, activations and remote applies share one atomic commit lane. The remote
// apply rechecks the live hash inside it so a save during slow artwork restoration is never lost.
let matchWrites:Promise<unknown>=Promise.resolve();
function matchWrite<T>(fn:()=>Promise<T>){const write=matchWrites.then(fn);matchWrites=write.catch(()=>{});return write}
async function writeMatchConfig(next:ScoutConfig){
 await writeFile('config/teams.json.tmp',JSON.stringify(next,null,2));
 await rename('config/teams.json.tmp','config/teams.json');config=next;
}
async function saveTournamentConfig(next:ScoutConfig){
 await platform.saveActiveConfig(next);
 await platformSync?.saveBack(next);
}
// ---- The gate in front of every mutation. It is deliberately path/method based rather than a list of
// routes: a route added later is protected by construction, whichever operator feature it belongs to.
// POST /gsi is CS2's own feed and authenticates with the GSI token inside its body, and POST/DELETE
// /api/session is the way in and the way out.
const PUBLIC_BETA_PATHS=new Set([
 '/api/beta/apply','/api/beta/login','/api/beta/logout','/api/beta/activate','/api/beta/password-recovery','/api/beta/password-recovery/complete',
 '/api/beta/device/start','/api/beta/device/poll','/api/beta/device/approve','/api/beta/device/deny',
 '/api/beta/devices/revoke',
]);
function isProtected(req:express.Request){
 const routePath=req.path.toLowerCase();
 if(!routePath.startsWith('/api/')) return false;
 if(req.method==='GET'||req.method==='HEAD'||req.method==='OPTIONS') return false;
 if(routePath==='/api/session') return false;
 // The desktop shell's check-in has its own gate (loopback socket, no browser Origin): see the route.
 if(routePath==='/api/shell/heartbeat') return false;
 // Error reports: browser errors from this host's own pages (outputs have no session), and the
 // website's inbox for reports from venue hosts. Both carry their own checks and limits.
 if(routePath==='/api/errors'||routePath==='/api/reports') return false;
 // The closed beta's public doors (server/beta.ts). An applicant has no panel authority by
 // definition, and an account session is its own credential — on a hosted deployment there is no
 // panel session at all. These routes carry their own same-origin check and their own throttles.
 // Everything else under /api/beta (the owner's application list, the launcher link) stays behind
 // the panel gate like every other mutation.
 if(routePath.startsWith('/api/platform/')) return false; // own account-session auth (above)
 if(req.method==='POST'&&routePath.startsWith('/api/beta/applications/'))return false; // account reviewer auth is enforced by the route
 return !PUBLIC_BETA_PATHS.has(routePath);
}
// Same-origin as well as token: a browser page on another site must not be able to drive the panel,
// and a name the operator listed (a proxy that rewrites Host) is treated as the operator's own.
function sameOrigin(req:express.Request){return originTrusted(req.get('origin'),req.get('host'),panel.allowedHosts)}
function panelRequest(req:express.Request){return {address:req.socket.remoteAddress,host:req.get('host'),cookie:req.get('cookie'),headers:req.headers}}
// Operator data that is not a capability of its own (recordings, match archives, OBS settings): any signed-in
// panel role may read it, a request from another site or without a session may not.
function signedInRead(req:express.Request,res:express.Response){
 if(!sameOrigin(req)){res.status(403).json({error:'Cross-site operator requests are refused.',code:'untrusted-origin'});return false}
 const decision=panel.authorize(panelRequest(req));
 if(!decision.ok){res.status(decision.status).json({error:decision.message,code:decision.code});return false}
 res.locals.access=decision;return true;
}
function privateRead(req:express.Request,res:express.Response,capability:PanelCapability){
 if(!sameOrigin(req)){res.status(403).json({error:'Cross-site operator requests are refused.',code:'untrusted-origin'});return false}
 const decision=panel.authorize(panelRequest(req));
 if(!decision.ok){res.status(decision.status).json({error:decision.message,code:decision.code});return false}
 res.locals.access=decision;return permit(res,capability);
}
// Every request, counted (server/operations.ts). Deliberately before the gate and before the
// static routes, so the operations tab sees refusals and asset loads too — those are exactly the
// rows an operator needs when something is wrong.
app.use((req:express.Request,res:express.Response,next:express.NextFunction)=>{
 const at=Date.now();
 const downloaded=req.path.startsWith('/download/')?req.path.slice('/download/'.length):'';
 res.on('finish',()=>{
  requests.record({at,method:req.method,path:req.path,status:res.statusCode,ms:Date.now()-at,address:req.socket.remoteAddress||''});
  // Counted once the answer is known: before routing the status is always the default 200, so a
  // missing file (404) counted as a download, and so did every 206 slice a download manager or a
  // resumed transfer asks for. Only a whole file served counts.
  if(downloaded&&req.method==='GET'&&res.statusCode===200) void releases.noteDownload(downloaded);
 });
 next();
});
app.use((req:express.Request,res:express.Response,next:express.NextFunction)=>{
 if(!isProtected(req)) return next();
 if(!sameOrigin(req)){res.status(403).json({error:'Cross-site operator requests are refused. Open the panel itself.'});return}
 const decision=panel.authorize(panelRequest(req));
 if(decision.ok){res.locals.access=decision;return next()}
 res.status(decision.status).json({error:decision.message,code:decision.code,attemptsLeft:decision.attemptsLeft});
});
function accessPrincipal(res:express.Response):Principal{return res.locals.access?.principal||{id:'system',name:'SCOUT system',role:'owner'}};
function permit(res:express.Response,capability:PanelCapability){
 const principal=accessPrincipal(res);
 if(hasCapability(principal.role,capability))return true;
 res.status(403).json({error:`${capability} permission is required. Your role is ${principal.role}.`,code:'insufficient-role',capability,role:principal.role});return false;
}
function ownerOnly(res:express.Response){
 if(accessPrincipal(res).role==='owner')return true;
 res.status(403).json({error:'Owner access is required for this operation.',code:'insufficient-role',role:accessPrincipal(res).role});return false;
}
function leaseControl(req:express.Request,res:express.Response,force=false){
 const principal=accessPrincipal(res);const result=lease.claim(principal,force);
 if(!result.ok){res.status(result.code==='control-role-required'?403:423).json({error:result.error,code:result.code,lease:result.lease});return false}
 audit.record(principal,'control.lease.claim',force?'owner takeover':'broadcast control claimed');
 broadcast();return true;
}
function requireControl(req:express.Request,res:express.Response){
 const principal=accessPrincipal(res);const result=lease.renew(principal);
 if(!result.ok){res.status(result.code==='control-role-required'?403:423).json({error:result.error,code:result.code,lease:result.lease});return false}
 return true;
}
function releaseControl(req:express.Request,res:express.Response,force=false){
 const principal=accessPrincipal(res);const result=lease.release(principal,force);
 if(!result.ok){res.status(423).json({error:result.error,code:result.code,lease:result.lease});return false}
 audit.record(principal,'control.lease.release',force?'owner released active controller':'broadcast control released');broadcast();res.json({lease:result.lease});return true;
}
async function saveOperatorDirectory(){
 await mkdir('config',{recursive:true});await writeFile('config/operators.json.tmp',operatorStore.serialize());await rename('config/operators.json.tmp','config/operators.json');panel.setOperatorTokens(operatorStore.credentials);
}
// `?token=…` is the link the host prints: it becomes a cookie and a redirect, so the token never
// stays in the address bar, in the browser history or in a Referer sent to another origin (the
// panel loads its fonts from one).
app.use((req:express.Request,res:express.Response,next:express.NextFunction)=>{
 const raw=req.query?.token;
 if(req.method!=='GET'||req.path.startsWith('/api/')||typeof raw!=='string'||!raw) return next();
 const attempt=panel.unlock({token:raw,address:req.socket.remoteAddress,host:req.get('host'),userAgent:req.get('user-agent'),secure:requestIsSecure(req.headers)});
 if(!attempt.ok){
  if(attempt.retryAfterMs) res.setHeader('Retry-After',String(Math.ceil(attempt.retryAfterMs/1000)));
  // The refusal page is plain HTML written by hand, so the message is escaped rather than trusted:
  // it can name the address the request came from.
  const escape=(value:string)=>value.replace(/[&<>]/g,character=>character==='&'?'&amp;':character==='<'?'&lt;':'&gt;');
  res.status(attempt.status).type('html').send(`<!doctype html><meta charset="utf-8"><title>SCOUT — panel locked</title><body style="font:14px system-ui;background:#0b0a0d;color:#efeaf2;padding:48px"><h1 style="font-size:18px">${attempt.code==='throttled'?'Too many wrong tokens':'That link is not valid'}</h1><p style="color:#ab9fb5;max-width:520px">${escape(attempt.message)}</p><p style="color:#7e7289">The token is printed on the host console when it starts.</p>`);
  console.warn(`[panel] refused a token link from ${req.socket.remoteAddress||'unknown'} — ${attempt.code}`);
  return;
 }
 console.log(`[panel] remote session opened from ${attempt.session.address} (${attempt.session.userAgent||'unknown client'}) — ${panel.sessionCount} active`);
 res.setHeader('Set-Cookie',attempt.cookie);
 const query:Record<string,string>={};
 for(const [key,value] of Object.entries(req.query)) if(key!=='token'&&typeof value==='string') query[key]=value;
 const search=new URLSearchParams(query).toString();
 res.redirect(302,req.path+(search?'?'+search:''));
});
// The upload body is a base64 data URL, so this route gets its own larger JSON parser before the
// 1 mb global limit applies to the GSI hot path.
const uploadSchema=z.object({kind:z.enum(['logo','map','radar','player','overlay','sponsor']),name:z.string().trim().max(120).optional().default(''),data:z.string().max(14*1024*1024)});
app.post('/api/upload',express.json({limit:'12mb'}),async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'design'))return;
 const parsed=uploadSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Expected {kind, name, data} with a base64 image data URL'});return}
 const {kind,name,data}=parsed.data;
 const match=/^data:(image\/(?:png|jpeg|jpg|gif|webp|svg\+xml));base64,([A-Za-z0-9+/=]+)$/.exec(data);
 const spec=UPLOAD_KINDS[kind];
 if(!match||!spec){res.status(400).json({error:'Unsupported image — upload a PNG, JPEG, GIF, WEBP or SVG'});return}
 const buffer=Buffer.from(match[2],'base64');
 if(buffer.length<8||buffer.length>5*1024*1024){res.status(400).json({error:'Image must be between 8 bytes and 5 MB'});return}
 const mime=match[1].toLowerCase(), ext=spec.exts[mime];
 // The label in the data URL is the uploader's claim; the bytes decide. An SVG is accepted only when
 // it cannot run script or load anything (server/packs.ts), the same rule event packs follow.
 if(detectImageMime(buffer)!==(mime==='image/jpg'?'image/jpeg':mime)){
  res.status(400).json({error:mime==='image/svg+xml'?'That SVG contains scripts, event handlers or external links. Export it as a plain SVG, or upload a PNG.':'The file is not the image type it claims to be — upload a PNG, JPEG, GIF, WEBP or SVG'});return;
 }
 const slug=(name.replace(/\.[a-z0-9]+$/i,'').replace(/[^a-z0-9-_]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,48)||'image').toLowerCase();
 const file=`${Date.now()}-${slug}.${ext}`, dir=path.join(UPLOAD_ROOT,spec.dir);
 await mkdir(dir,{recursive:true});
 await writeFile(path.join(dir,file),buffer);
 audit.record(accessPrincipal(res),'asset.upload',`uploads/${spec.dir}/${file} · ${buffer.length} bytes`);
 res.json({path:`uploads/${spec.dir}/${file}`});
});
// Operator artwork is served from this origin, so a file opened directly (a link to /uploads/x.svg)
// becomes a document of this origin, able to act with the viewer's panel or account session. The
// sandboxing CSP gives such a document no script and an opaque origin, and nosniff stops a browser
// second-guessing the type. Images drawn with <img> or CSS never run script, so they are unaffected.
const ASSET_HEADERS={'Content-Security-Policy':"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",'X-Content-Type-Options':'nosniff'};
app.use(['/uploads','/radars','/thumbs'],(_req,res,next)=>{res.set(ASSET_HEADERS);next()});
// Uploaded assets must be reachable in production too, where the Vite public/ copy in dist/ is a
// build-time snapshot and would miss anything the admin uploads later.
app.use('/uploads',express.static(UPLOAD_ROOT,{immutable:true,maxAge:'7d'}));
// Drop-in radar images (public/radars/<map>.png) get the same treatment: dist/ only knows the
// files that existed at build time, but operators replace these while a tournament is running.
app.use('/radars',express.static('public/radars'));
// Scene thumbnails (public/thumbs/<map>.png) are replaced the same way — dropped in mid-event —
// so they get a route of their own instead of relying on the build-time copy in dist/.
app.use('/thumbs',express.static('public/thumbs'));
// Installer drop folder: `npm run package:windows` writes SCOUT-Setup-<version>.exe, an operator
// copies it here and publishes it from the Operations tab. Kept out of git like the recordings.
// `/download` itself is the website's download page (src/site.tsx), so the folder is served without
// an index or a directory redirect: the bare page falls through to the SPA, a missing file is 404.
app.use('/download',express.static('public/download',{index:false,redirect:false}));
app.use('/download',(req,res,next)=>{
 if(req.path==='/'||req.path===''){next();return}
 res.status(404).type('text/plain').send('Not found');
});
// A licence check needs no panel session: it is about a file this machine already holds, and the
// launcher (src-tauri) asks for it before it draws anything over the game.
app.get('/api/beta/license',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 const view=await licence.view(installation,req.query.refresh==='1');
 res.json(view);
});
// Machine-readable liveness for a supervisor: no panel session, no match data, no secrets.
// The release channel installed apps update from (server/updates.ts). Public: it names a version and a
// download address the /download folder already serves, plus the installer's SHA-256.
// A browser asking for it (Accept: text/html) gets the page that shows the same release instead
// (src/releases-page.tsx); ?format=json forces the JSON. Installed apps ask for application/json.
const wantsPage=(req:express.Request)=>req.query.format!=='json'&&req.accepts(['json','html'])==='html';
app.get('/api/updates/latest',async(req,res,next)=>{
 res.vary('Accept');
 if(wantsPage(req)){next();return}
 res.set('Cache-Control','no-store');
 const latest=latestInstallable(await releaseNotes.catalog());
 if(!latest){res.status(404).json({error:'No release has been published yet.',releases:'/releases'});return}
 res.json({release:{version:latest.version,title:latest.title,url:latest.url,notes:latest.summary,notesUrl:`/releases/${encodeURIComponent(latest.version)}`,sha256:latest.sha256,sizeBytes:latest.sizeBytes,publishedAt:latest.date}});
});
// Every app release and its notes, newest first: /releases reads these. Public, like the notes.
const releaseJson=(release:ReleaseView,latest:ReleaseView|null)=>({...release,latest:release.version===latest?.version});
app.get('/api/releases',async(_req,res)=>{
 const catalog=await releaseNotes.catalog();
 const latest=latestInstallable(catalog);
 res.set('Cache-Control','public, max-age=60');
 res.json({releases:catalog.map(release=>releaseJson(release,latest)),latest:latest?.version??null});
});
// The changelog: posts about any change (a website fix needs no app release) and the app releases.
app.get('/api/changelog',async(_req,res)=>{
 res.set('Cache-Control','public, max-age=60');
 res.json({entries:await releaseNotes.feed()});
});
app.get('/api/releases/:version',async(req,res)=>{
 const catalog=await releaseNotes.catalog();
 const latest=latestInstallable(catalog);
 const wanted=String(req.params.version).replace(/^v/,'');
 const index=wanted==='latest'?catalog.findIndex(release=>release.version===(latest??catalog[0])?.version):catalog.findIndex(release=>release.version===wanted);
 if(index<0){res.status(404).json({error:`There is no release ${wanted}.`});return}
 res.set('Cache-Control','public, max-age=60');
 res.json({release:releaseJson(catalog[index],latest),newer:catalog[index-1]?.version??null,older:catalog[index+1]?.version??null});
});
app.get(['/healthz','/api/healthz'],(_req,res)=>{
 const gsi=feed.snapshot();
 const age=gsi.lastPacketAt?Date.now()-gsi.lastPacketAt:null;
 res.json({ok:true,uptimeMs:Date.now()-startedAt,version:hostVersion,gsi:Boolean(gsi.accepted&&age!==null&&age<5000),outputs:wss.clients.size});
});
// Event packs include locally uploaded, validated artwork; only this route gets a larger parser.
app.use('/api/pack/import',express.json({limit:'70mb'}));
// Config-push outbox events embed the same bounded event pack, never arbitrary upload URLs.
app.use('/api/platform/device/metrics',express.json({limit:'70mb'}));
app.use(express.json({limit:'1mb'}));
// The WebSocket carries the same snapshot the public overlay renders, so it stays readable — but a
// handshake from another site is refused: no legitimate cross-site client exists, and a rebound
// domain reaching this host is exactly what it looks like. A browser sends Origin, a native client
// does not, and a proxy keeps the public name in Host; those are the cases that pass.
const wss=new WebSocketServer({noServer:true});
server.on('upgrade',(req,socket,head)=>{
 let pathname='';
 try {pathname=new URL(req.url||'/','http://localhost').pathname} catch {}
 if(surface==='site'||pathname!=='/ws'){socket.destroy();return}
 if(!originTrusted(req.headers.origin,req.headers.host,panel.allowedHosts)){
  console.warn(`[panel] refused a WebSocket handshake with Origin ${req.headers.origin} (host ${req.headers.host}) — add that name to SCOUT_ALLOWED_HOSTS if it is your own panel address.`);
  socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  socket.destroy();return;
 }
 wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
});
// Parts of the snapshot that are created further down this file. The broadcast timer can tick while
// startup is still awaiting, before they exist; that tick sends them as absent instead of throwing.
function lateView<T>(read:()=>T):T|undefined {try{return read()}catch{return undefined}}
function snapshot(session?:PanelSessionView){const active=archives.active;return {state:store.state,lastSeen:store.lastSeen,revision:store.revision,serverTime:Date.now(),config,controls,layout,overlay,lease:lease.view(session?.principalId||undefined),recording:recorder.status,archive:active?{id:active.id,name:active.name,startedAt:active.startedAt,eventCount:active.events.length}:null,gsi:feed.snapshot(),events:events.snapshot(),highlights:highlights.recent(),skins:skins.view(),sides:store.revision?sides.resolve(store.state,config):configSides(config),series:seriesState(store.state,config),radars,obs:{config:obsConfig,status:obs.status()},vmix:lateView(()=>({config:vmixConfig,status:vmix.status()})),updates:lateView(()=>updates.view()),...(session?{session}:{}),platform:{settings:publicSettings(platform.settings),activeTournamentId:platform.data.activeTournamentId},shell:shell.view()}}
function broadcast(){const data=JSON.stringify(snapshot()); for(const client of wss.clients) if(client.readyState===WebSocket.OPEN){if(client.bufferedAmount>1e6) client.terminate(); else client.send(data)}}
// The first snapshot of a connection carries *that* connection's session view, so the panel knows
// whether it is local, remote, authenticated and when its session expires without a second request.
wss.on('connection',(ws,req)=>ws.send(JSON.stringify(snapshot(req?panel.view({address:req.socket.remoteAddress,host:req.headers.host,cookie:req.headers.cookie,headers:req.headers}):undefined))));
setInterval(broadcast,1000).unref();
// Opt-in only: a normal local host never creates an outbox, sync state or polling timer.
if(surface==='host'&&platformUrl){
 try{
  const directory=path.dirname(platformFile);
  const outbox=await new SyncOutbox(path.join(directory,'outbox.json')).load();
  platformSync=await new PlatformSyncAgent({url:platformUrl,installation,platform,outbox,file:path.join(directory,'sync.json'),uploadRoot:UPLOAD_ROOT,readConfig:()=>config,changed:broadcast,
   writeConfig:(next,tournament,expectedHash,deviceId)=>matchWrite(async()=>{
    if(installation.credentials().deviceId!==deviceId||configHash(config)!==expectedHash)return false;
    if(configHash(next)!==expectedHash)await writeMatchConfig(next);
    await platform.adopt(tournament,deviceId,installation.view().email||'',next);return true;
   }),
  }).load();
 }catch(error:any){console.warn('[platform-sync] sync disabled; local broadcast is unaffected:',error.message)}
}
for(const route of ['sync','metrics'] as const){
 app.post('/api/platform/device/'+route,async(req,res)=>{
  if(!sameOrigin(req)){res.status(403).json({error:'Cross-site requests are refused.',code:'untrusted-origin'});return}
  try{sendBetaResult(res,await devicePlatform[route](req.body))}
  catch{res.status(503).json({error:'Platform sync could not be completed. Retry this batch.',code:'sync-unavailable'})}
 });
}
// ---- Hosted multi-tenancy (server/platform.ts): approved (whitelisted) accounts own independent
// tournaments; only the SCOUT owner (SCOUT_OWNER_EMAIL) administers the platform at /admin.
async function currentAccount(req:express.Request){
 if(beta.site){const v=await beta.site.status(accountCookieId(req));return v.account}
 try{const r=await fetch((betaApiUrl||'').replace(/\/$/,'')+'/status',{signal:AbortSignal.timeout(30_000),headers:{...(req.get('cookie')?{Cookie:req.get('cookie') as string}:{})}});const v:any=await r.json().catch(()=>null);return v?.account??null}catch{return null}
}
async function betaReviewAccess(req:express.Request,res:express.Response):Promise<{id:string;email:string}|null>{
 if(!sameOrigin(req)){res.status(403).json({error:'Cross-site reviewer requests are refused.',code:'untrusted-origin'});return null}
 const account:any=await currentAccount(req).catch(()=>null);
 const email=account?.status==='approved'?normalizeEmail(String(account.email||'')):'';
 if(email&&(isPlatformOwner(email)||platform.settings.betaReviewers.includes(email))){
  res.locals.betaReviewer={id:String(account.id),email};
  return res.locals.betaReviewer;
 }
 // Preserve the per-machine owner workflow for local/hosted installations. The public website has
 // no panel-token authority: it requires a signed-in, explicitly configured account reviewer.
 if(surface==='host'){
  const decision=panel.authorize(panelRequest(req));
  if(decision.ok&&decision.principal.role==='owner'){
   res.locals.access=decision;
   return {id:decision.principal.id,email:decision.principal.name};
  }
 }
 res.status(account?403:401).json({error:account?'Only an authorized SCOUT beta reviewer may review applications.':'Sign in with an authorized SCOUT reviewer account.',code:account?'not-beta-reviewer':'no-account'});
 return null;
}
async function requireAccount(req:express.Request,res:express.Response){
 if(!sameOrigin(req)){res.status(403).json({error:'Cross-site requests are refused.',code:'untrusted-origin'});return null}
 const account:any=await currentAccount(req);
 if(!account){res.status(401).json({error:'Sign in with your SCOUT account first.',code:'no-account'});return null}
 if(account.status!=='approved'){res.status(403).json({error:'Your SCOUT account is not whitelisted (approved) yet.',code:'not-whitelisted'});return null}
 return account;
}
async function requirePlatformOwner(req:express.Request,res:express.Response){
 const account=await requireAccount(req,res); if(!account) return null;
 if(!isPlatformOwner(account.email)){res.status(403).json({error:'Only the SCOUT owner may use the platform admin panel.',code:'not-platform-owner',ownerConfigured:Boolean(platformOwnerEmail())});return null}
 return account;
}
function sendPlatform<T>(res:express.Response,r:{ok:true;value:T}|{ok:false;status:number;code:string;message:string},map:(v:T)=>unknown=(v)=>v){if(!r.ok){res.status(r.status).json({error:r.message,code:r.code});return}res.json(map(r.value))}
const tournamentInput=z.object({name:z.string().trim().max(80).optional(),config:z.unknown().optional()});
function checkedConfig(raw:unknown,res:express.Response){
 if(raw===undefined) return undefined;
 const parsed=configSchema.safeParse(raw);
 if(!parsed.success){res.status(400).json({error:'Invalid tournament configuration: '+parsed.error.issues.map(i=>`${i.path.join('.')||'config'} ${i.message}`).slice(0,4).join('; '),code:'invalid-config'});return null}
 return normalizeConfig(parsed.data);
}
app.get('/api/platform/status',async(req,res)=>{
 await refreshPlatformSettings();
 const account:any=await currentAccount(req).catch(()=>null);
 res.json({ownerConfigured:Boolean(platformOwnerEmail()),isOwner:isPlatformOwner(account?.email),account:account?{id:account.id,email:account.email,status:account.status}:null,settings:publicSettings(platform.settings),activeTournamentId:platform.data.activeTournamentId,tournaments:account?platform.listFor(account.id):[],publicStats:platform.settings.publicStatsEnabled?platform.adminSummary([]).totals:null});
});
app.get('/api/platform/stats',async(_req,res)=>{
 await refreshPlatformSettings(); // public aggregates for /welcome (owner enables them in /admin)
 if(!platform.settings.publicStatsEnabled){res.json({enabled:false,totals:null});return}
 res.json({enabled:true,totals:platform.adminSummary([]).totals,tournaments:platform.data.tournaments.length});
});
app.get('/api/platform/tournaments',async(req,res)=>{await refreshPlatformSettings();const a=await requireAccount(req,res);if(a)res.json({tournaments:platform.listFor(a.id),limit:platform.settings.maxTournamentsPerUser,activeTournamentId:platform.data.activeTournamentId})});
app.post('/api/platform/tournaments',async(req,res)=>{
 await refreshPlatformSettings();
 const a=await requireAccount(req,res); if(!a) return;
 const parsed=tournamentInput.safeParse(req.body||{}); if(!parsed.success){res.status(400).json({error:'Give the tournament a name.',code:'invalid-tournament'});return}
 const cfg=checkedConfig(parsed.data.config,res); if(cfg===null) return;
 sendPlatform(res,await platform.create(a.id,a.email,parsed.data.name||'My tournament',cfg??config),t=>({tournament:{...t,config:undefined,hasConfig:t.config!==null}}));
});
app.put('/api/platform/tournaments/:id',async(req,res)=>{
 const a=await requireAccount(req,res); if(!a) return;
 const parsed=tournamentInput.safeParse(req.body||{}); if(!parsed.success){res.status(400).json({error:'Invalid tournament.',code:'invalid-tournament'});return}
 const cfg=checkedConfig(parsed.data.config,res); if(cfg===null) return;
 sendPlatform(res,await platform.update(String(req.params.id),a.id,{name:parsed.data.name,config:cfg}),t=>({tournament:{...t,config:undefined,hasConfig:t.config!==null}}));
});
app.delete('/api/platform/tournaments/:id',async(req,res)=>{const a=await requireAccount(req,res);if(!a)return;sendPlatform(res,await platform.remove(String(req.params.id),a.id))});
app.get('/api/platform/tournaments/:id',async(req,res)=>{const a=await requireAccount(req,res);if(!a)return;const t=platform.ownedBy(String(req.params.id),a.id);if(!t){res.status(404).json({error:'That tournament is not yours (or does not exist).',code:'not-found'});return}res.json({tournament:t})});
app.post('/api/platform/tournaments/:id/activate',async(req,res)=>{
 const a=await requireAccount(req,res); if(!a) return;
 await matchWrite(async()=>{
  const r=await platform.activate(String(req.params.id),a.id);if(!r.ok){sendPlatform(res,r);return}
  if(r.value.config)await writeMatchConfig(normalizeConfig(r.value.config));
  audit.record({id:a.id,name:a.email,role:'owner'},'platform.tournament.activate',r.value.name);broadcast();
  res.json({tournament:{...r.value,config:undefined,hasConfig:r.value.config!==null},activeTournamentId:platform.data.activeTournamentId});
 });
});
app.post('/api/platform/tournaments/:id/metrics',async(req,res)=>{
 const a=await requireAccount(req,res); if(!a) return;
 const t=platform.ownedBy(String(req.params.id),a.id); if(!t){res.status(404).json({error:'That tournament is not yours (or does not exist).',code:'not-found'});return}
 const list=Array.isArray(req.body?.events)?req.body.events.slice(0,100):[];
 const events=list.filter((e:any)=>e&&METRIC_KINDS.includes(e.kind)).map((e:any)=>({kind:e.kind as MetricKind,count:e.count,map:typeof e.map==='string'?e.map:undefined,detail:typeof e.detail==='string'?e.detail:undefined}));
 sendPlatform(res,await platform.record(t.id,events),totals=>({totals}));
});
// Owner-only platform admin: whitelist decisions stay on /api/beta/applications*, this aggregates
// them with per-user tournaments, match logs and the real-time settings.
app.get('/api/platform/admin',async(req,res)=>{
 const a=await requirePlatformOwner(req,res); if(!a) return;
 await refreshPlatformSettings();
 const accounts=await beta.launcher.applications().catch(()=>[]);
 res.json(platform.adminSummary(accounts.map(x=>({id:x.id,email:x.email,status:x.status}))));
});
app.put('/api/platform/admin/settings',async(req,res)=>{
 const a=await requirePlatformOwner(req,res); if(!a) return;
 let settings;
 if(beta.launcher.updateSettings){
  const result=await beta.launcher.updateSettings(req.body||{},req.get('cookie')||'');
  if(!result.ok){sendBetaResult(res,result);return}
  settings=result.value.settings;await platform.setSettings(settings);
 }else settings=await platform.updateSettings(req.body||{},a.email);
 audit.record({id:a.id,name:a.email,role:'owner'},'platform.settings.update',`v${settings.version} · maxTournaments=${settings.maxTournamentsPerUser}`);
 broadcast(); // open panels receive the new settings in their next snapshot (<=1s heartbeat too)
 res.json({settings});
});
// ---- Panel session: unlock with the token the host printed, keep the cookie, or send the token as
// `X-Scout-Token` / `Authorization: Bearer` on each mutation (that is the path for a script, and for a
// browser that refuses the cookie). Neither endpoint ever returns the token.
app.get('/api/session',(req,res)=>res.json(panel.view(panelRequest(req))));
const unlockSchema=z.object({token:z.string().trim().min(1).max(256)});
app.post('/api/session',(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 const parsed=unlockSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Enter the panel token printed by the host.',code:'no-session'});return}
 const attempt=panel.unlock({token:parsed.data.token,address:req.socket.remoteAddress,host:req.get('host'),userAgent:req.get('user-agent'),secure:requestIsSecure(req.headers)});
 if(!attempt.ok){
  if(attempt.retryAfterMs) res.setHeader('Retry-After',String(Math.ceil(attempt.retryAfterMs/1000)));
  // The address and the reason are logged; the token that was tried never is.
  console.warn(`[panel] refused an unlock from ${req.socket.remoteAddress||'unknown'} — ${attempt.code}${attempt.attemptsLeft!==undefined?` (${attempt.attemptsLeft} attempt(s) left)`:''}`);
  res.status(attempt.status).json({error:attempt.message,code:attempt.code,attemptsLeft:attempt.attemptsLeft});
  return;
 }
 console.log(`[panel] remote session opened from ${attempt.session.address} (${attempt.session.userAgent||'unknown client'}) — ${panel.sessionCount} active`);
 audit.record(attempt.session.principal,'session.unlock',`${attempt.session.address} · ${attempt.session.principal.role}`);
 res.setHeader('Set-Cookie',attempt.cookie);
 res.json(panel.view({...panelRequest(req),headers:{},cookie:`${PANEL_COOKIE}=${attempt.session.id}`}));
});
app.delete('/api/session',(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 const current=panel.view(panelRequest(req));
 // Signing out hands back broadcast control whoever held it: a producer's lease used to outlive their
 // session and lock everyone else out of the scene controls until it expired. release() only ever
 // drops a lease this principal holds.
 if(current.principalId&&current.role){const principal={id:current.principalId,name:current.operator,role:current.role};if(lease.view(principal.id).mine){lease.release(principal);broadcast()}audit.record(principal,'session.logout',`${current.address} · ${current.via||'session'}`)}
 if(panel.logout(cookieValue(req.get('cookie'),PANEL_COOKIE))) console.log(`[panel] a remote session ended — ${panel.sessionCount} active`);
 res.setHeader('Set-Cookie',clearedCookie(requestIsSecure(req.headers)));
 res.json(panel.view({...panelRequest(req),headers:{},cookie:''}));
});
// ---- Closed beta (server/beta.ts): accounts, applications and the launcher link. The launcher
// half is always this host's own concern; the site half is served here in local mode and proxied to
// SCOUT_BETA_API_URL in hosted mode (the proxy sits at the end of this file), so every path the
// landing page, the login page and the dashboard use is identical in both.
const linkStartSchema=z.object({label:z.string().trim().max(60).optional().default('')}).strip();
app.post('/api/beta/link/start',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const current=installation.view();
 if(current.linked){res.status(409).json({error:`This installation is already linked to ${current.email}. Unlink it first to move it to another account.`,code:'already-linked'});return}
 const parsed=linkStartSchema.safeParse(req.body||{});
 const started=await beta.launcher.deviceStart({label:parsed.success&&parsed.data.label?parsed.data.label:hostname(),platform:process.platform},betaContext(req));
 if(!started.ok){sendBetaResult(res,started);return}
 // Awaited in the handler itself, so a failed save reaches the error handler instead of leaving the
 // request without an answer.
 const value=started.value;
 installation.beginLink(value);
 await installation.save();
 watchInstallationLink();
 console.log(`[beta] launcher link started — approve ${value.userCode} while signed in at ${value.verificationUrl}`);
 res.json({link:installation.view(),code:value.userCode,expiresAt:value.expiresAt,verificationUrl:value.verificationUrl,interval:value.interval});
});
app.post('/api/beta/link/unlink',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const view=installation.view();
 await matchWrite(async()=>{installation.unlink();await installation.save()});
 if(linkPoll){clearInterval(linkPoll);linkPoll=null}
 audit.record(accessPrincipal(res),'beta.installation.unlink',view.email||view.installationId);
 res.json({link:installation.view()});
});
// What the panel card and an installer script read. This is the machine's own link state, so it
// needs a panel session — but no particular capability: a producer may look, only an owner links.
app.get('/api/beta/link',(req,res)=>{
 const decision=panel.authorize(panelRequest(req));
 if(!decision.ok){res.status(decision.status).json({error:decision.message,code:decision.code});return}
 res.json({mode:beta.mode,link:installation.view(),...(platformSync?{sync:platformSync.view()}:{})});
});
app.post('/api/beta/link/apply',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'match-edit'))return;
 if(!platformSync){res.status(409).json({error:'Launcher sync is not configured.',code:'sync-disabled'});return}
 const sync=await platformSync.applyUpdate();
 if(sync.state!=='synced'){res.status(409).json({error:sync.message,code:sync.state,sync});return}
 audit.record(accessPrincipal(res),'platform.config.apply',sync.tournament?.name||'');res.json({sync});
});
// Reviewer-only application desk. Invite secrets are delivered by the account service's encrypted
// outbox; they are never returned to the browser, printed, or copied into the operator console.
app.get('/api/beta/applications',async(req,res)=>{
 await refreshPlatformSettings();
 const reviewer=await betaReviewAccess(req,res);if(!reviewer)return;
 const review=beta.launcher.applicationReview?await beta.launcher.applicationReview().catch(()=>null):null;
 const applications=review?.applications||await beta.launcher.applications().catch(()=>[]);
 res.json({mode:beta.mode,applications,invitations:review?.invitations||{},link:installation.view(),download:{url:process.env.SCOUT_DOWNLOAD_URL||DEFAULT_DOWNLOAD_URL,version:process.env.SCOUT_DOWNLOAD_VERSION||DEFAULT_DOWNLOAD_VERSION}});
});
app.post('/api/beta/applications/:id',async(req,res)=>{
 await refreshPlatformSettings();
 const reviewer=await betaReviewAccess(req,res);if(!reviewer)return;
 const decision=req.body?.decision==='approve'?'approve':req.body?.decision==='reject'?'reject':req.body?.decision==='revoke'?'revoke':req.body?.decision==='reinstate'?'reinstate':null;
 if(!decision){res.status(400).json({error:'Choose approve, reject, revoke or reinstate.',code:'invalid-decision'});return}
 const reason=typeof req.body?.reason==='string'?req.body.reason.trim():'';
 if(reason.length>MAX_REVOKE_REASON){res.status(400).json({error:`A revocation reason is at most ${MAX_REVOKE_REASON} characters.`,code:'invalid-reason'});return}
 const result=await beta.launcher.decide(String(req.params.id),decision,reviewer.email,reason);
 sendBetaResult(res,result,value=>{
  audit.record({id:reviewer.id,name:reviewer.email,role:'owner'},decision==='revoke'?'beta.account.revoked':decision==='reinstate'?'beta.account.reinstated':`beta.application.${decision}`,reason?`${value.account.email} — ${reason}`:value.account.email);
  res.json({application:value.account,inviteUrl:null,invitationDelivery:(value as any).invitationDelivery||{status:decision==='approve'?'sent':'none'}});
 });
});
app.post('/api/beta/applications/:id/resend-invitation',async(req,res)=>{
 await refreshPlatformSettings();
 const reviewer=await betaReviewAccess(req,res);if(!reviewer)return;
 const result=beta.launcher.resendInvitation
  ?await beta.launcher.resendInvitation(String(req.params.id),reviewer.email)
  :await beta.launcher.decide(String(req.params.id),'approve',reviewer.email);
 sendBetaResult(res,result,value=>{
  audit.record({id:reviewer.id,name:reviewer.email,role:'owner'},'beta.invitation.resend',value.account.email);
  res.json({application:value.account,invitationDelivery:(value as any).invitationDelivery||{status:'sent'}});
 });
});
// ---- Operations (server/operations.ts): the deployment's own desk. Owner-only, because publishing
// an installer and reading traffic counters is running the beta, not broadcasting a match.
// An async handler, not a fire-and-forget block inside a sync one: a failure here (an unreadable
// store, an account service that throws) reaches the error handler instead of leaving the request
// open forever.
app.get('/api/ops/health',async(req,res)=>{
 if(!privateRead(req,res,'view-audit'))return;
 const [applications,licenceView]=await Promise.all([beta.launcher.applications(),licence.view(installation,false)]);
 const gsi=feed.snapshot();
 const list=releases.list();
 const snapshot=healthSnapshot({
  startedAt,version:hostVersion,pid:process.pid,
  beta:{mode:beta.mode,applications:{pending:applications.filter(entry=>entry.status==='pending').length,approved:applications.filter(entry=>entry.status==='approved').length,rejected:applications.filter(entry=>entry.status==='rejected').length,revoked:applications.filter(entry=>entry.status==='revoked').length},devices:applications.reduce((sum,entry)=>sum+entry.devices.length,0)},
  licence:{state:licenceView.state,enforced:licenceView.enforced,email:licenceView.email},
  releases:{published:list.length,latest:list[0]?.version??null,downloads:list.reduce((sum,entry)=>sum+entry.downloads,0)},
  requests:requests.summary(),
  output:{clients:wss.clients.size,gsiPackets:gsi.accepted,gsiAgeMs:gsi.lastPacketAt?Date.now()-gsi.lastPacketAt:null,gsiRejected:gsi.rejectedAuth+gsi.rejectedShape+gsi.rejectedLate,recording:recorder.status.enabled},
 });
 res.json({health:snapshot,releases:list,licence:licenceView,link:installation.view(),download:{folder:'public/download',defaultUrl:process.env.SCOUT_DOWNLOAD_URL||DEFAULT_DOWNLOAD_URL,defaultVersion:process.env.SCOUT_DOWNLOAD_VERSION||DEFAULT_DOWNLOAD_VERSION}});
});
const releaseSchema=z.object({version:z.string().trim().min(1).max(40),file:z.string().trim().max(160).optional(),url:z.string().trim().max(500).optional(),notes:z.string().max(20000).optional(),sha256:z.string().trim().max(64).optional()}).strip();
app.post('/api/ops/releases',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const parsed=releaseSchema.safeParse(req.body||{});
 if(!parsed.success){res.status(400).json({error:'Give the release a version number.',code:'invalid-release'});return}
 const decision=await releases.publish({...parsed.data,by:accessPrincipal(res).name});
 if(!decision.ok){res.status(400).json({error:decision.message,code:'invalid-release'});return}
 audit.record(accessPrincipal(res),'ops.release.publish',`${decision.release.version} · ${decision.release.file||decision.release.url}`);
 console.log(`[ops] launcher ${decision.release.version} published (${decision.release.file||decision.release.url}) — approved dashboards now point at it`);
 res.json({release:decision.release,releases:releases.list()});
});
app.delete('/api/ops/releases/:version',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const removed=await releases.retire(String(req.params.version));
 audit.record(accessPrincipal(res),'ops.release.retire',String(req.params.version));
 res.json({removed,releases:releases.list()});
});
app.get('/api/ops/requests',(req,res)=>{
 if(!privateRead(req,res,'view-audit'))return;
 res.json(requests.summary());
});
if(beta.site){
 const site=beta.site,local=beta.local!;
 const applicationSchema=z.object({name:z.string().trim().min(2).max(80),email:z.string().trim().min(5).max(160),
  organisation:z.string().trim().max(120).optional().default(''),country:z.string().trim().max(60).optional().default(''),
  useCase:z.string().trim().max(600).optional().default(''),events:z.string().trim().max(80).optional().default('')});
 const credentialsSchema=z.object({email:z.string().trim().min(5).max(160),password:z.string().min(1).max(200)}).strip();
 const activateSchema=z.object({invite:z.string().trim().min(10).max(200),password:z.string().min(1).max(200)}).strip();
 const recoverySchema=z.object({email:z.string().trim().max(254)}).strip();
 const recoveryCompleteSchema=z.object({token:z.string().trim().min(10).max(200),password:z.string().min(1).max(200)}).strip();
 const raiseSchema=z.object({userCode:z.string().trim().min(4).max(16)}).strip();
 const deviceStartSchema=z.object({deviceCode:z.string().trim().min(10).max(200)}).strip();
 app.get('/api/beta/status',async(req,res)=>{
  const view=await site.status(accountCookieId(req));
  view.applicationsOpen=platform.settings.applicationsOpen;view.reviewNote=platform.settings.reviewNote;
  const latest=await downloadOffer();
  // A published release wins over the configured default: it is the file this host actually holds.
  if(view.download&&latest) view.download=latest;
  res.json(view);
 });
 app.post('/api/beta/apply',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  if(!platform.settings.applicationsOpen){res.status(403).json({error:'The closed beta is not taking new applications right now.',code:'applications-closed'});return}
  const parsed=applicationSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Tell us your name and an email address we can reach you at.',code:'invalid-application'});return}
  const result=await site.apply(parsed.data,betaContext(req));
  sendBetaResult(res,result,value=>{
   res.json({application:value.account,inviteUrl:null});
  });
 });
 app.post('/api/beta/login',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=credentialsSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Enter the email address and password of your SCOUT account.',code:'invalid-credentials'});return}
  const result=await site.signIn(parsed.data,betaContext(req));
  sendBetaResult(res,result,value=>{
   res.setHeader('Set-Cookie',accountCookie(value.cookieId,ACCOUNT_TTL_MS,requestIsSecure(req.headers)));
   res.json({account:value.account});
  });
 });
 app.post('/api/beta/logout',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  await site.signOut(accountCookieId(req));
  res.setHeader('Set-Cookie',clearedAccountCookie(requestIsSecure(req.headers)));
  res.json({ok:true});
 });
 // An invite link is the only way a password is ever set, so the applicant chooses it in their own
 // browser — the operator never sees it, and the invite stops working the moment it is used.
 app.post('/api/beta/activate',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=activateSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:`Choose a password of at least 10 characters.`,code:'invalid-invite'});return}
  const result=await site.activate(parsed.data,betaContext(req));
  sendBetaResult(res,result,value=>{
   console.log(`[beta] ${value.account.email} activated their account and set a password`);
   res.setHeader('Set-Cookie',accountCookie(value.cookieId,ACCOUNT_TTL_MS,requestIsSecure(req.headers)));
   res.json({account:value.account});
  });
 });
 app.post('/api/beta/password-recovery',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=recoverySchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Enter the email address on your SCOUT account.',code:'invalid-email'});return}
  sendBetaResult(res,await site.requestPasswordRecovery(parsed.data.email,betaContext(req)),()=>res.json({ok:true,message:'If the address belongs to an activated SCOUT account, a password reset email will be sent.'}));
 });
 app.post('/api/beta/password-recovery/complete',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=recoveryCompleteSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Choose a password of at least 10 characters and use a valid reset link.',code:'invalid-recovery'});return}
  sendBetaResult(res,await site.completePasswordRecovery(parsed.data,betaContext(req)),()=>res.json({ok:true,message:'Your password has been reset. Sign in with your new password.'}));
 });
 // Launcher side of the device flow: the installer shows a code (start), then waits (poll) until the
 // account owner approves it in a browser. Both are rate limited in server/beta.ts.
 app.post('/api/beta/device/start',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=linkStartSchema.safeParse(req.body||{});
  sendBetaResult(res,await beta.launcher.deviceStart({label:parsed.success&&parsed.data.label?parsed.data.label:hostname(),platform:parsed.success?String((req.body||{}).platform||process.platform):process.platform},betaContext(req)));
 });
 app.post('/api/beta/device/poll',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=deviceStartSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Send the device code the launcher was given.',code:'invalid-code'});return}
  sendBetaResult(res,await beta.launcher.devicePoll(parsed.data));
 });
 app.post('/api/beta/device/approve',async(req,res)=>deviceDecision(req,res,true));
 app.post('/api/beta/device/deny',async(req,res)=>deviceDecision(req,res,false));
 async function deviceDecision(req:express.Request,res:express.Response,approve:boolean){
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const parsed=raiseSchema.safeParse(req.body);
  if(!parsed.success){res.status(400).json({error:'Enter the code shown in the launcher window.',code:'invalid-code'});return}
  const result=await local.deviceDecide(accountCookieId(req),parsed.data.userCode,approve);
  sendBetaResult(res,result,value=>{
   if(approve) console.log(`[beta] ${value.account.email} linked a launcher`);
   res.json({account:value.account});
  });
 }
 app.post('/api/beta/devices/revoke',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const deviceId=typeof req.body?.deviceId==='string'?req.body.deviceId.trim():'';
  if(!deviceId){res.status(400).json({error:'Choose the launcher to unlink.',code:'invalid-device'});return}
  const result=await local.revokeDevice(accountCookieId(req),deviceId);
  sendBetaResult(res,result,value=>{
   console.log(`[beta] ${value.account.email} unlinked a launcher`);
   res.json({account:value.account});
  });
 });
 console.log(`[beta] Closed beta accounts are stored in ${betaDir}/store.json (local mode). Approve an application in the panel, or set SCOUT_BETA_API_URL to use a hosted account service.`);
}else{
 // Hosted accounts: the browser keeps the same account routes, cookies and bodies. The host
 // owns only settings/download presentation; service-only routes are never exposed by this proxy.
 const upstream=(betaApiUrl||'').replace(/\/$/,'');
 app.use('/api/beta',async(req,res)=>{
  if(!sameOrigin(req)){res.sendStatus(403);return}
  const route=req.originalUrl.replace(/^\/api\/beta/,'').split('?')[0];
  // Never proxy service-only identity/settings routes with the host's service key for a browser.
  if(!new Set(['/status','/apply','/login','/logout','/activate','/password-recovery','/password-recovery/complete','/device/start','/device/poll','/device/approve','/device/deny','/devices/revoke']).has(route)){res.status(404).json({error:'Unknown account route.',code:'not-found'});return}
  try{
   if(route==='/status'||route==='/apply')await refreshPlatformSettings();
   if(route==='/apply'&&!platform.settings.applicationsOpen){res.status(403).json({error:'The closed beta is not taking new applications right now.',code:'applications-closed'});return}
   const response=await fetch(upstream+req.originalUrl.replace(/^\/api\/beta/,''),{
    method:req.method,signal:AbortSignal.timeout(30_000),
    headers:{
     'Content-Type':'application/json',
     ...(req.get('cookie')?{Cookie:req.get('cookie') as string}:{}),
     ...(req.get('user-agent')?{'User-Agent':req.get('user-agent') as string}:{}),
     ...(requestIsSecure(req.headers)?{'X-Forwarded-Proto':'https'}:{}),
     ...(betaApiKey?{Authorization:`Bearer ${betaApiKey}`}:{}),
     // This proxy presents the service key, so the service limits by the browser named here instead of
     // by this host's own address. The browser's own copy of the header is never forwarded.
     [CLIENT_ADDRESS_HEADER]:clientAddress(req),
    },
    body:req.method==='GET'||req.method==='HEAD'?undefined:JSON.stringify(req.body??{}),
   });
   let text=await response.text();
   const cookies=typeof response.headers.getSetCookie==='function'?response.headers.getSetCookie():[];
   if(cookies.length) res.setHeader('Set-Cookie',cookies);
   // The authoritative desk drives applications-open/review-note, and a published release
   // overrides the service's default download. Account and launcher answers otherwise stay upstream's.
   if(req.method==='GET'&&route==='/status'&&response.ok){
    const latest=await downloadOffer();
    try{
     const view=JSON.parse(text);view.applicationsOpen=platform.settings.applicationsOpen;view.reviewNote=platform.settings.reviewNote;
     if(view.download&&latest)view.download=latest;
     text=JSON.stringify(view);
    }catch{}
   }
   res.status(response.status).type(response.headers.get('content-type')||'application/json').send(text);
  }catch(error:any){
   res.status(503).json({error:`The SCOUT account service could not be reached (${error?.message||'network error'}).`,code:'upstream-unreachable'});
  }
 });
 if(embeddedAccountService){
  const bareAccountRoute=(method:string,route:string)=>{
   if(method==='GET'&&(route==='/status'||route==='/settings'||route==='/applications'))return true;
   if(method==='PUT'&&route==='/settings')return true;
   if(method==='POST'){
    if(new Set(['/license/check','/apply','/login','/logout','/activate','/password-recovery','/password-recovery/complete','/device/start','/device/poll','/device/approve','/device/deny','/devices/revoke']).has(route))return true;
    if(/^\/applications\/[^/]+(\/resend-invitation)?$/.test(route))return true;
   }
   return false;
  };
  app.use(async(req,res,next)=>{
   const route=req.path.replace(/\/+$/,'')||'/';
   if(!bareAccountRoute(req.method,route)){next();return}
   try{
    const response=await fetch(upstream+req.originalUrl,{
     method:req.method,signal:AbortSignal.timeout(30_000),
     headers:{
      'Content-Type':'application/json',
      ...(req.get('cookie')?{Cookie:req.get('cookie') as string}:{}),
      ...(req.get('authorization')?{Authorization:req.get('authorization') as string}:{}),
      ...(req.get('origin')?{Origin:req.get('origin') as string}:{}),
      ...(req.get('host')?{Host:req.get('host') as string}:{}),
      ...(req.get('user-agent')?{'User-Agent':req.get('user-agent') as string}:{}),
      ...(requestIsSecure(req.headers)?{'X-Forwarded-Proto':'https'}:{}),
      // A venue host proxying its own browsers names them here alongside its service key; the service
      // honours the header only together with that key, so a browser cannot pick its own bucket.
      [CLIENT_ADDRESS_HEADER]:req.get(CLIENT_ADDRESS_HEADER)||clientAddress(req),
     },
     body:req.method==='GET'||req.method==='HEAD'?undefined:JSON.stringify(req.body??{}),
    });
    const text=await response.text();
    const cookies=typeof response.headers.getSetCookie==='function'?response.headers.getSetCookie():[];
    if(cookies.length) res.setHeader('Set-Cookie',cookies);
    if(req.method==='PUT'&&route==='/settings'&&response.ok) await refreshPlatformSettings().catch(()=>{});
    res.status(response.status).type(response.headers.get('content-type')||'application/json').send(text);
   }catch(error:any){
    res.status(503).json({error:`The SCOUT account service could not be reached (${error?.message||'network error'}).`,code:'upstream-unreachable'});
   }
  });
 }
 console.log(`[beta] Closed beta accounts are served by ${upstream||'(no SCOUT_BETA_API_URL set)'} — the host proxies /api/beta to it.`);
}
const operatorInput=z.object({label:z.string().trim().min(1).max(64),role:z.enum(['producer','designer','viewer'])}).strip();
app.get('/api/operators',(req,res)=>{
 if(!privateRead(req,res,'manage-operators'))return;
 res.json({operators:operatorStore.list(),sessions:panel.activeSessions()});
});
app.post('/api/operators',async(req,res)=>{
 if(!permit(res,'manage-operators'))return;
 const parsed=operatorInput.safeParse(req.body);if(!parsed.success){res.status(400).json({error:'Provide an operator name and role (producer, designer, or viewer).'});return}
 try{const created=operatorStore.issue(parsed.data);await saveOperatorDirectory();audit.record(accessPrincipal(res),'operators.issue',`${created.operator.label} · ${created.operator.role}`);res.json(created)}catch(error:any){res.status(400).json({error:error.message||'Could not issue operator access'})}
});
app.delete('/api/operators/:id',async(req,res)=>{
 if(!permit(res,'manage-operators'))return;
 const id=String(req.params.id||'');if(!operatorStore.revoke(id)){res.status(404).json({error:'Active operator not found'});return}
 try{await saveOperatorDirectory();audit.record(accessPrincipal(res),'operators.revoke',id);res.json({ok:true,operators:operatorStore.list()})}catch{res.status(500).json({error:'Could not persist operator revocation'})}
});
app.get('/api/lease',(req,res)=>{
 const current=panel.view(panelRequest(req));res.json({lease:lease.view(current.principalId||undefined)});
});
app.post('/api/lease',(req,res)=>{
 if(!permit(res,'control'))return;
 const parsed=z.object({force:z.boolean().optional().default(false)}).safeParse(req.body||{});if(!parsed.success){res.status(400).json({error:'Invalid lease request'});return}
 if(parsed.data.force&&accessPrincipal(res).role!=='owner'){res.status(403).json({error:'Only an owner can take over an active control lease.',code:'insufficient-role'});return}
 if(!leaseControl(req,res,parsed.data.force))return;res.json({lease:lease.view(accessPrincipal(res).id)});
});
app.delete('/api/lease',(req,res)=>{
 if(!permit(res,'control'))return;
 const force=req.query.force==='1';if(force&&accessPrincipal(res).role!=='owner'){res.status(403).json({error:'Only an owner can release another operator’s lease.',code:'insufficient-role'});return}
 releaseControl(req,res,force);
});
app.get('/api/audit',(req,res)=>{
 if(!privateRead(req,res,'view-audit'))return;
 const count=Math.min(1000,Math.max(1,Number(req.query.limit)||200));res.json({entries:audit.list(count)});
});
// ---- Optional OBS Studio bridge (server/obs.ts). Nothing here can affect GSI ingest or the overlay: the bridge only
// connects outward, every failure stays inside its own status, and with it off no socket is ever opened.
async function saveControls(next:Controls){
 await writeFile('config/operator.json.tmp',JSON.stringify(next,null,2));
 await rename('config/operator.json.tmp','config/operator.json');
 controls=next;broadcast();
}
const obs=new ObsBridge({
 password:()=>process.env.OBS_WS_PASSWORD||undefined,
 onChange:()=>broadcast(),
 log:message=>console.log(message),
 // OBS changed scene (a hotkey, a Stream Deck) or echoed SCOUT's own switch. Two-way sync follows the former; the
 // planner returns nothing for the latter, and this path never asks OBS to switch back, so it cannot loop.
 onProgramScene:name=>{const next=planObsToScout(obsConfig,name,controls.scene);if(next) saveControls({...controls,scene:next}).catch(()=>{})},
});
if(surface==='host')obs.configure(obsConfig);
// Optional vMix bridge (server/vmix.ts): the same idea over vMix's Web API. config/vmix.json is per
// machine (gitignored); the Web Controller login comes from VMIX_USER / VMIX_PASSWORD, never the file.
let vmixConfig:VmixConfig=vmixConfigSchema.parse({});
try {vmixConfig=vmixConfigSchema.parse(JSON.parse(await readFile('config/vmix.json','utf8')))} catch (error:any) {if(error?.code!=='ENOENT') console.warn('[vmix] config/vmix.json unreadable — vMix stays off:',error.message)}
const vmix=new VmixBridge({credentials:()=>({user:process.env.VMIX_USER,password:process.env.VMIX_PASSWORD}),changed:()=>broadcast()});
if(surface==='host')vmix.configure(vmixConfig);
app.post('/gsi',(req,res)=>{
 if(req.body?.auth?.token!==(process.env.GSI_TOKEN||'CHANGE_ME')){
  // ~20 Hz of rejects would flood the console, so the reason is logged at most once per 10 s.
  const {log}=feed.reject('auth','invalid token');
  // Only the last four characters of each token are shown: enough to tell which connection file CS2
  // read (compare with the CS2 folder report from Connect CS2), not enough to reuse either token.
  const sent=typeof req.body?.auth?.token==='string'?req.body.auth.token:'';
  if(log) console.warn(`[gsi] rejected a packet: CS2 sent ${sent?`a token ending ${mask(sent)}`:'no token at all'}, this host expects ${mask(process.env.GSI_TOKEN||'CHANGE_ME')} (${tokenSource} token; ${feed.rejectedAuth} rejected${feed.accepted?', '+feed.accepted+' accepted':''}). CS2 is reading a connection file with another token: press Connect CS2, then fully restart CS2.`);
  res.status(401).json({error:'Invalid GSI token'});return
 }
 // The built-in token is printed in this repository and in every default cfg, so it proves nothing.
 // The host listens on every interface, so without this anyone on the venue network could push a
 // made-up score to air. With the built-in token only CS2 on this machine may feed the overlay; the
 // installer and GSI_TOKEN set a private token, which is accepted from anywhere as before.
 if(tokenSource==='default'&&!isLoopbackAddress(req.socket.remoteAddress)){
  const {log}=feed.reject('auth',DEFAULT_TOKEN_REMOTE);
  if(log) console.warn(`[gsi] refused a packet from ${req.socket.remoteAddress||'another machine'} carrying the built-in CHANGE_ME token. Only CS2 on this machine may use it — to feed the host from another PC, set GSI_TOKEN to a private token here and put the same token in that PC's cfg.`);
  res.status(403).json({error:'The built-in GSI token is only accepted from this machine. Set GSI_TOKEN on the host and the same token in the cfg.'});return
 }
 if(!req.body || typeof req.body!=='object' || Array.isArray(req.body) || !req.body.provider || typeof req.body.provider!=='object'){
  const {log}=feed.reject('shape','missing provider block');
  if(log) console.warn(`[gsi] rejected a packet without a provider block (${feed.rejectedShape} shape-rejected). Confirm the cfg is not saved as .cfg.txt and that CS2 was fully restarted.`);
  res.status(400).json({error:'Expected GSI object with provider'});return
 }
 const {auth,...payload}=req.body;
 const report=feed.accept(payload);
 if(report.first) console.log(`[gsi] first packet accepted — blocks: ${Object.keys(feed.blocks).join(', ')||'(none)'}${feed.provider?', provider '+feed.provider:''}`);
 if(report.firstAllplayers) console.log(`[gsi] allplayers block received (${feed.allplayers} player${feed.allplayers===1?'':'s'}) — observer mode confirmed`);
 if(report.observerGap) console.warn(`[gsi] ${feed.accepted} packets accepted but no allplayers block yet — CS2 is playing, not spectating. Scoreboard and clock will work; rosters and killfeed stay empty until you join as observer or GOTV.`);
 recorder.write(Date.now(),payload);
 const ingested=store.ingest(payload);
 // Recovered subtrees are normal (CS2 empties fields between rounds), so they are counted and logged
 // at most once per 10 s instead of once per packet.
 if(ingested){if(ingested.reset) highlights.reset();highlights.observe(store.state,Date.now());skins.observe(store.state);const derived=events.observe(store.state,Date.now(),ingested.reset);
  const activeTournament=platform.active();
  const metrics:MetricEvent[]=[...derived.kills.flatMap(kill=>kill.headshot?[{kind:'kill' as const,map:kill.map,detail:`${kill.killerName||'unknown'} > ${kill.victimName}`},{kind:'headshot' as const,map:kill.map}]:[{kind:'kill' as const,map:kill.map,detail:`${kill.killerName||'unknown'} > ${kill.victimName}`}]),...(derived.ended?[{kind:'round' as const,map:derived.ended.map,detail:`${derived.ended.winner||'—'} ${derived.ended.ctScore}:${derived.ended.tScore}`}]:[])];
  const grenadeIds=new Set(Object.keys(store.state.grenades||{}));
  if(prevGrenadeIds.size){const gone=[...prevGrenadeIds].filter(id=>!grenadeIds.has(id));metrics.push(...gone.map(()=>({kind:'grenade' as const,map:store.state.map?.name})))}
  if(activeTournament&&metrics.length)void (async()=>{
   let localEvents=metrics;
   try{if(platformSync)localEvents=await platformSync.appendMetrics(activeTournament.id,metrics)}catch(error:any){console.warn('[platform-sync] could not append metrics to the outbox:',error.message)}
   await platform.record(activeTournament.id,localEvents);
  })().catch(error=>console.warn('[platform] could not record metrics:',error.message));
  prevGrenadeIds=grenadeIds;
  for(const kill of derived.kills){archives.addKill(kill);console.log(`[events] round ${kill.round+1}: ${kill.killerName||'unknown'} killed ${kill.victimName}${kill.headshot?' (headshot)':''}`)}
  if(derived.ended){archives.addRound(derived.ended);console.log(`[events] round ${derived.ended.round+1} won by ${derived.ended.winner||'unknown'} (${derived.ended.reason}) — ${derived.ended.ctScore}:${derived.ended.tScore}`)}
  const issues=feed.issues(ingested.issues); if(issues.log) console.warn(`[gsi] repaired ${issues.count} invalid field${issues.count===1?'':'s'} (${feed.subtreeIssues} total) — last: ${issues.last.path} ${issues.last.reason}`)}
 else if(feed.late().log) console.warn(`[gsi] ignoring a packet older than the current state (${feed.rejectedLate} ignored). Expected when a recording is replayed while a live feed is still arriving, or when a second observer pushes with an older clock.`);
 res.sendStatus(200); broadcast();
});
app.get('/api/status',(req,res)=>res.json(snapshot(panel.view(panelRequest(req)))));
app.get('/api/pack/export',async(req,res)=>{
 if(!privateRead(req,res,'design'))return;
 try{const pack=await createEventPack(config,radars,layout,overlay,UPLOAD_ROOT);const slug=(config.event.name||'SCOUT-event').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,48)||'scout-event';audit.record(accessPrincipal(res),'event-pack.export',`${slug} · ${pack.assets.length} assets`);res.setHeader('Content-Disposition',`attachment; filename="${slug}.scoutpack.json"`);res.json(pack)}catch(error:any){res.status(500).json({error:error.message||'Could not build event pack'})}
});
app.post('/api/pack/import',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'design'))return;
 const checked=eventPackSchema.safeParse(req.body);if(!checked.success){res.status(400).json({error:'Invalid event pack: '+checked.error.issues.slice(0,6).map(issue=>`${issue.path.join('.')||'pack'} ${issue.message}`).join('; ')});return}
 try{
  await matchWrite(async()=>{
   const restored=await restoreEventPack(checked.data,UPLOAD_ROOT);
   const files:[string,unknown][]=[['config/teams.json',restored.config],['config/radars.json',restored.radars],['config/layout.json',restored.layout],['config/overlay.json',restored.overlay]];
   for(const [file,value] of files)await writeFile(file+'.tmp',JSON.stringify(value,null,2));
   for(const [file] of files)await rename(file+'.tmp',file);
   config=restored.config;radars=restored.radars;layout=restored.layout;overlay=restored.overlay;
   await saveTournamentConfig(config);
   await pruneUploads(config,radars,overlay);audit.record(accessPrincipal(res),'event-pack.import',`${config.event.name||'event'} · ${restored.assets} assets`);broadcast();res.json({ok:true,assets:restored.assets,assetBytes:restored.assetBytes,config,radars,layout,overlay});
  });
 }catch(error:any){res.status(400).json({error:error.message||'Could not import event pack'})}
});
app.get('/api/recordings',async(req,res)=>{if(!signedInRead(req,res))return;res.json({files:await recorder.list(),status:recorder.status})});
app.get('/api/recordings/:name',async(req,res)=>{
 if(!signedInRead(req,res))return;
 try{const body=await recorder.read(String(req.params.name));res.type('text/plain').send(body)}catch(error:any){res.status(error.code==='ENOENT'?404:400).json({error:error.message||'Could not read recording'})}
});
app.post('/api/recordings',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const parsed=z.object({enabled:z.boolean()}).safeParse(req.body);if(!parsed.success){res.status(400).json({error:'Choose whether GSI recording is enabled.'});return}
 try{const status=await recorder.setEnabled(parsed.data.enabled);audit.record(accessPrincipal(res),status.enabled?'recording.start':'recording.stop',status.file||'');broadcast();res.json({status,files:await recorder.list()})}catch(error:any){res.status(500).json({error:error.message||'Could not change recording state'})}
});
app.get('/api/archive',(req,res)=>{if(!signedInRead(req,res))return;res.json({archives:archives.list(),active:archives.active?.id||null})});
app.get('/api/archive/:id',(req,res)=>{if(!signedInRead(req,res))return;const item=archives.detail(String(req.params.id));if(!item){res.status(404).json({error:'Match archive not found'});return}res.json(item)});
app.post('/api/archive/start',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const parsed=z.object({name:z.string().trim().max(100).optional().default('')}).safeParse(req.body||{});if(!parsed.success){res.status(400).json({error:'Match name is too long.'});return}
 try{const item=archives.start(parsed.data.name,config);audit.record(accessPrincipal(res),'archive.start',item.name);broadcast();res.json(item)}catch(error:any){res.status(409).json({error:error.message||'Could not start match archive'})}
});
app.post('/api/archive/finish',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const item=archives.finish();if(!item){res.status(409).json({error:'No match archive is active.'});return}
 await archives.flush();audit.record(accessPrincipal(res),'archive.finish',item.name);broadcast();res.json(item);
});
app.get('/api/remote/state',(req,res)=>{if(!privateRead(req,res,'control'))return;const principal=accessPrincipal(res),currentLease=lease.view(principal.id);res.json({controls,lease:currentLease,canControl:!currentLease.holder||currentLease.mine,recording:recorder.status,archive:archives.active?{id:archives.active.id,name:archives.active.name,eventCount:archives.active.events.length}:null,scenes:SCENE_IDS,shell:{overlay:shell.current.overlay,radarWindow:shell.current.radarWindow,connected:shell.connected()},serverTime:Date.now()})});
const remoteActionSchema=z.object({action:z.string().trim().min(1).max(80),minutes:z.number().int().min(1).max(600).optional()}).strip();
// The on/off switches a remote (Touch remote, Companion, the Stream Deck plugin) may flip.
const REMOTE_TOGGLES=['radar','killfeed','lowerThird','economy','winProbability','roundHistory','callouts','techPause','swapped'];
app.post('/api/remote/action',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const parsed=remoteActionSchema.safeParse(req.body);if(!parsed.success){res.status(400).json({error:'Invalid remote action'});return}
 const action=parsed.data.action;let patch:Partial<Controls>|undefined;
 if(action.startsWith('scene:')&&SCENE_IDS.includes(action.slice(6) as any))patch={scene:action.slice(6) as Controls['scene']};
 else if(action.startsWith('toggle:')&&REMOTE_TOGGLES.includes(action.slice(7))){const key=action.slice(7) as keyof Controls;patch={[key]:!controls[key]} as Partial<Controls>}
 // The desktop app's switches (server/shell.ts): the overlay over CS2 and the radar window.
 else if(action==='desktop:overlay'||action==='desktop:radar'){
  const field=action==='desktop:overlay'?'overlay':'radarWindow';
  const view=await shell.update({[field]:!shell.current[field]});
  audit.record(accessPrincipal(res),'remote.action',action);broadcast();
  res.json({ok:true,controls,shell:view.settings,lease:lease.view(accessPrincipal(res).id)});return;
 }
 else if(action==='break.start')patch={scene:'break',breakEndsAt:Date.now()+(parsed.data.minutes||5)*60_000};
 else if(action==='break.stop')patch={scene:controls.scene==='break'?'live':controls.scene,breakEndsAt:null};
 else{res.status(400).json({error:'Unsupported action. Use scene:<id>, toggle:<control>, desktop:overlay, desktop:radar, break.start, or break.stop.'});return}
 const before=controls.scene;await saveControls({...controls,...patch});audit.record(accessPrincipal(res),'remote.action',action);if(controls.scene!==before){void obs.onScoutScene(controls.scene);void vmix.onScoutScene(controls.scene)}res.json({ok:true,controls,lease:lease.view(accessPrincipal(res).id)});
});
// Connect CS2 (server/cs2.ts): find CS2's cfg folders and write the Game State Integration file with
// this host's token and port, generating a private token first if the host still has the built-in one.
// Full folder paths are shown only to a signed-in operator on this host; the website has no such route.
// One line per CS2 folder and per connection file in it, so a mismatch can be read straight off the
// Host log: CS2 sends to every gamestate_integration_*.cfg it finds when it starts.
async function logCs2Report(){
 try{
  const folders=await cs2.report();
  if(!folders.length){console.warn('[cs2] No CS2 folder found on this PC. If CS2 is installed, press Connect CS2 and paste its folder.');return}
  const expected=mask(process.env.GSI_TOKEN||'CHANGE_ME');
  for(const folder of folders){
   console.log(`[cs2] CS2 folder: ${folder.dir}`);
   if(!folder.files.length) console.warn('[cs2]   no connection files here: CS2 will not send anything to SCOUT from this install');
   for(const file of folder.files) console[file.aimedHere&&!file.matches?'warn':'log'](`[cs2]   ${file.name} → ${file.uri} · token ending ${file.tokenEnd}${file.aimedHere?(file.matches?' · matches this host ✓':` · DOES NOT match this host (${expected})`):' · not for SCOUT'}`);
  }
 }catch{}
}
// The Host log panel. Audit access, because the log names accounts and addresses as they come and go.
app.get('/api/logs',(req,res)=>{
 if(!privateRead(req,res,'view-audit'))return;
 const after=Number(req.query.after)||0;
 res.json({entries:logbook.since(after)});
});
// ---- The desktop shell (server/shell.ts). The app switches the overlay and sets its hotkeys here;
// the shell picks the change up on its next check-in, within a second.
app.get('/api/shell',(req,res)=>{if(!signedInRead(req,res))return;res.json(shell.view())});
app.put('/api/shell',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control'))return;
 const before=shell.current;
 try{
  const view=await shell.update(req.body);
  const after=view.settings;
  const what=before.overlay!==after.overlay?`overlay ${after.overlay?'on':'off'}`:before.closeToTray!==after.closeToTray?`closing the window now ${after.closeToTray?'hides SCOUT to the tray':'quits SCOUT'}`:'desktop shortcuts changed';
  audit.record(accessPrincipal(res),'shell.update',what);
  console.log(`[shell] ${what} (from the app)`);
  broadcast();res.json(view);
 }catch(error:any){
  if(error instanceof ShellSettingsError){res.status(400).json({error:error.message,code:'invalid-shell-settings'});return}
  res.status(500).json({error:`The desktop settings could not be saved: ${error?.message||'unknown error'}.`});
 }
});
app.post('/api/shell/command',(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 const command=String(req.body?.command||'') as ShellCommand;
 if(!SHELL_COMMANDS.includes(command)){res.status(400).json({error:'Unknown desktop command.',code:'invalid-command'});return}
 if(command==='quit'?!ownerOnly(res):!permit(res,'control'))return;
 if(!shell.connected()){res.status(409).json({error:'The SCOUT desktop app is not running on this host, so there is nothing to send that to.',code:'shell-offline'});return}
 shell.queue(command);
 audit.record(accessPrincipal(res),'shell.command',command);
 res.json({queued:command});
});
// Only the shell on this very machine checks in: a loopback socket, and no Origin header — every
// browser sends one with a POST, so no web page (not even one on this PC) can pose as the shell.
app.post('/api/shell/heartbeat',async(req,res)=>{
 if(!isLoopbackAddress(req.socket.remoteAddress)||req.get('origin')){res.status(403).json({error:'Only the SCOUT desktop app on this machine checks in here.',code:'not-the-shell'});return}
 const wasConnected=shell.connected();
 const {reply,changed,actions}=await shell.heartbeat(req.body);
 // A radar shortcut pressed in the desktop app: autozoom is a radar setting every output shares.
 if(actions.includes('toggle-autozoom')){
  try{
   const next=radarsSchema.parse({...radars,display:{...(radars?.display||{}),autozoom:!radars?.display?.autozoom}});
   await writeFile('config/radars.json.tmp',JSON.stringify(next,null,2));
   await rename('config/radars.json.tmp','config/radars.json');
   radars=next;
   console.log(`[shell] radar autozoom ${next.display.autozoom?'on':'off'} (shortcut)`);
   broadcast();
  }catch(error:any){console.warn(`[shell] could not toggle the radar autozoom: ${error?.message}`)}
 }
 if(!wasConnected) console.log(`[shell] the SCOUT desktop app connected (version ${shell.view().report?.version||'unknown'})`);
 if(changed) broadcast();
 res.type('text/plain').send(reply);
});
app.get('/api/cs2',async(req,res)=>{
 if(!signedInRead(req,res))return;
 try{res.json(await cs2.status())}catch{res.status(500).json({error:'CS2 could not be looked for on this PC.'})}
});
app.post('/api/cs2/connect',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 try{
  const dir=typeof req.body?.dir==='string'?req.body.dir.slice(0,500):undefined;
  const result=await cs2.connect({newToken:req.body?.newToken===true,dir});
  audit.record(accessPrincipal(res),req.body?.newToken===true?'cs2.token.regenerate':'cs2.connect',`${result.written.length} CS2 folder(s) written`);
  console.log(result.written.length?`[cs2] Connect CS2 wrote the connection file (token ${mask(process.env.GSI_TOKEN||'')}, port ${port}) to: ${result.written.join(' | ')}${result.disabled.length?` · switched off: ${result.disabled.join(', ')}`:''}. Fully restart CS2 now.`:'[cs2] Connect CS2 found no CS2 folder on this PC. Paste CS2\'s folder into the Connect CS2 card.');
  await logCs2Report();
  broadcast();
  res.json(result);
 }catch(error:any){
  if(error instanceof Cs2FolderError){res.status(400).json({error:error.message,code:'not-cs2'});return}
  res.status(500).json({error:`The CS2 connection file could not be written: ${error?.message||'unknown error'}.`});
 }
});
// start.gg import (server/startgg.ts). The host only fetches and reduces the event; the panel applies it
// to its draft, so nothing changes on air until the operator saves. The token is one pasted into the form
// for a single request, else the one the owner saved from the panel (config/startgg.json, see
// server/startgg-token.ts), else SCOUT_STARTGG_TOKEN. It is never logged or echoed back.
const startggTokens=await new StartggTokenStore().load();
extraSecrets.push(()=>startggTokens.tokenFor());
app.get('/api/startgg',(req,res)=>{if(!signedInRead(req,res))return;res.json(startggTokens.view())});
const startggTokenSchema=z.object({token:z.string().trim().min(1).max(400)});
app.put('/api/startgg/token',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const parsed=startggTokenSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Paste a start.gg API token.'});return}
 try{
  const view=await startggTokens.save(parsed.data.token);
  audit.record(accessPrincipal(res),'startgg.token.save',view.hint?`ending ${view.hint}`:'');
  res.json(view);
 }catch(error:any){res.status(400).json({error:error?.message||'The token could not be saved.'})}
});
app.delete('/api/startgg/token',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 try{const view=await startggTokens.clear();audit.record(accessPrincipal(res),'startgg.token.remove');res.json(view)}
 catch{res.status(500).json({error:'The saved token could not be removed.'})}
});
const startggEventSchema=z.object({event:z.string().trim().min(1).max(400),token:z.string().trim().max(400).optional().default('')});
app.post('/api/startgg/event',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'match-edit'))return;
 const parsed=startggEventSchema.safeParse(req.body);
 const slug=parsed.success?parseEventSlug(parsed.data.event):null;
 if(!parsed.success||!slug){res.status(400).json({error:'Paste the link of a start.gg event, like https://www.start.gg/tournament/<name>/event/<event>.'});return}
 try{
  const event=await fetchStartggEvent(slug,startggTokens.tokenFor(parsed.data.token));
  audit.record(accessPrincipal(res),'startgg.event.load',`${slug} · ${event.entrants.length} entrants · ${event.sets.length} sets`);
  res.json(event);
 }catch(error){
  if(error instanceof StartggError){res.status(error.status).json({error:error.message});return}
  res.status(502).json({error:'The start.gg event could not be loaded.'});
 }
});
// Team logos live on start.gg's image host. The host downloads one into uploads/logos/ so the overlay
// never depends on another site while on air. Only start.gg's own hosts are fetched, and the bytes
// get the same checks as an upload.
const startggLogoSchema=z.object({url:z.string().trim().url().max(600),name:z.string().trim().max(64).optional().default('')});
const isStartggImage=(value:string)=>{try{const url=new URL(value);return url.protocol==='https:'&&(url.hostname==='start.gg'||url.hostname.endsWith('.start.gg'))&&!url.username&&!url.password}catch{return false}};
app.post('/api/startgg/logo',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'match-edit'))return;
 const parsed=startggLogoSchema.safeParse(req.body);
 if(!parsed.success||!isStartggImage(parsed.data.url)){res.status(400).json({error:'Only start.gg image links can be imported.'});return}
 try{
  const remote=await fetch(parsed.data.url,{redirect:'error',signal:AbortSignal.timeout(15_000)});
  if(!remote.ok) throw new Error(`start.gg answered ${remote.status}`);
  const declared=Number(remote.headers.get('content-length')||0);
  if(declared>5*1024*1024) throw new Error('the logo is larger than 5 MB');
  const buffer=Buffer.from(await remote.arrayBuffer());
  if(buffer.length<8||buffer.length>5*1024*1024) throw new Error('the logo is empty or larger than 5 MB');
  const mime=detectImageMime(buffer);const ext=mime?IMAGE_EXTS[mime]:undefined;
  if(!ext) throw new Error('the file is not a PNG, JPEG, GIF, WEBP or plain SVG');
  const slug=(parsed.data.name.replace(/[^a-z0-9-_]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,48)||'team').toLowerCase();
  const file=`${Date.now()}-startgg-${slug}.${ext}`;
  await writeFile(path.join(UPLOAD_ROOT,'logos',file),buffer);
  audit.record(accessPrincipal(res),'asset.upload',`uploads/logos/${file} · ${buffer.length} bytes · start.gg`);
  res.json({path:`uploads/logos/${file}`});
 }catch(error:any){res.status(502).json({error:`The team logo could not be imported: ${error?.message||'download failed'}.`})}
});
app.get('/api/config',(_req,res)=>res.json(config));
// Saving the operator configuration replaces config/teams.json atomically and broadcasts it to
// every connected view, so the HUD picks up teams, rosters, maps and the bracket without a restart.
app.put('/api/config',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'match-edit'))return;
 const parsed=configSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid configuration: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'config'} ${issue.message}`).slice(0,6).join('; ')});return}
 const next=normalizeConfig(parsed.data);
 try {
  await matchWrite(async()=>{await writeMatchConfig(next);await saveTournamentConfig(next)});
  await pruneUploads(next,radars);
  audit.record(accessPrincipal(res),'match.config.update',`${config.teams.map(team=>team.name).join(' vs ')} · ${config.maps.length} maps`);
  broadcast();res.json(config);
 }catch{res.status(500).json({error:'Could not save configuration'})}
});
// Uploaded logos, map pictures, portraits and radar images are replaced freely; anything no longer
// referenced by the saved configuration is deleted so public/uploads/ cannot grow without bound across
// a long tournament. Recent uploads are spared (see server/uploads.ts) because they may be waiting for
// their Save click. Drop-in files under public/radars/ are operator-managed and never pruned.
async function pruneUploads(current:ScoutConfig,radarsConfig:any,overlayConfig:OverlayConfig=overlay){
 const referenced=referencedUploads(current,radarsConfig,overlayConfig);
 // Saved inactive workspaces must keep their artwork for future launcher packs too.
 for(const t of platform.data.tournaments)if(t.config)for(const reference of referencedUploads(normalizeConfig(t.config)))referenced.add(reference);
 for(const kind of UPLOAD_DIRS){
  const dir=path.join(UPLOAD_ROOT,kind);
  let files:string[]=[];try{files=await readdir(dir)}catch{continue}
  for(const file of files) if(isPrunable(file,referenced,kind)){try{await unlink(path.join(dir,file))}catch{}}
 }
}
app.put('/api/controls',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const parsed=controlsSchema.safeParse(req.body);if(!parsed.success){res.status(400).json({error:'Invalid controls'});return}
 const before=controls.scene;
 try {await saveControls(parsed.data);audit.record(accessPrincipal(res),'controls.update',`${before} → ${parsed.data.scene}`);res.json(controls)}catch{res.status(500).json({error:'Could not save controls'});return}
 // Fire and forget: OBS being slow or absent must never delay the operator's scene change.
 if(controls.scene!==before){void obs.onScoutScene(controls.scene);void vmix.onScoutScene(controls.scene)}
});
// Radar calibration + custom images are operator data: the admin panel's Custom radars editor PUTs
// here, the file is replaced atomically, and every output view re-renders with the new radar.
app.put('/api/radars',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'design'))return;
 const parsed=radarsSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid radar configuration: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'radars'} ${issue.message}`).slice(0,6).join('; ')});return}
 const next=parsed.data;
 try {
  await writeFile('config/radars.json.tmp',JSON.stringify(next,null,2));
  await rename('config/radars.json.tmp','config/radars.json');
  radars=next;
  await pruneUploads(config,next);
  audit.record(accessPrincipal(res),'radars.update',`${Object.keys(radars.maps).length} calibrated maps`);
  broadcast();res.json(radars);
 }catch{res.status(500).json({error:'Could not save radar configuration'})}
});
// Overlay element positions from the admin's Arrange mode. Saved as top-left coordinates on the
// 1920×1080 canvas; an empty elements map is the shipped CSS default layout.
app.put('/api/layout',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'design'))return;
 const parsed=layoutSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid layout: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'layout'} ${issue.message}`).slice(0,6).join('; ')});return}
 try {
  await writeFile('config/layout.json.tmp',JSON.stringify(parsed.data,null,2));
  await rename('config/layout.json.tmp','config/layout.json');
  layout=parsed.data;audit.record(accessPrincipal(res),'layout.update','legacy position layout');
  broadcast();res.json(layout);
 }catch{res.status(500).json({error:'Could not save layout'})}
});
app.get('/api/overlay',(_req,res)=>res.json(overlay));
app.put('/api/overlay',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'design'))return;
 const parsed=overlaySchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid overlay studio configuration: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'overlay'} ${issue.message}`).slice(0,8).join('; ')});return}
 try{
  await writeFile('config/overlay.json.tmp',JSON.stringify(parsed.data,null,2));
  await rename('config/overlay.json.tmp','config/overlay.json');
  overlay=parsed.data;await pruneUploads(config,radars,overlay);
  audit.record(accessPrincipal(res),'overlay.update',`${overlay.widgets.length} layers · ${overlay.theme.name}`);
  broadcast();res.json(overlay);
 }catch{res.status(500).json({error:'Could not save overlay studio configuration'})}
});
// OBS integration API. Every mutation is same-origin only, like the rest of the operator API, and none of it can
// return or store the OBS password.
const obsView=()=>({config:obsConfig,status:obs.status()});
app.get('/api/obs',(req,res)=>{if(!signedInRead(req,res))return;res.json(obsView())});
app.put('/api/obs',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const parsed=obsConfigSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid OBS settings: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'settings'} ${issue.message}`).slice(0,4).join('; ')});return}
 try {
  await writeFile('config/obs.json.tmp',JSON.stringify(parsed.data,null,2));
  await rename('config/obs.json.tmp','config/obs.json');
  obsConfig=parsed.data;obs.configure(obsConfig);audit.record(accessPrincipal(res),'obs.settings.update',`${obsConfig.enabled?'enabled':'disabled'} · ${Object.values(obsConfig.sceneMap).filter(Boolean).length} scene mappings`);broadcast();res.json(obsView());
 }catch{res.status(500).json({error:'Could not save the OBS settings'})}
});
app.post('/api/obs/reconnect',(req,res)=>{if(!sameOrigin(req)){res.sendStatus(403);return}if(!ownerOnly(res))return;obs.reconnect();audit.record(accessPrincipal(res),'obs.reconnect');res.json(obsView())});
const obsSwitchSchema=z.object({scene:z.string().trim().min(1).max(200)});
app.post('/api/obs/switch',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const parsed=obsSwitchSchema.safeParse(req.body);if(!parsed.success){res.status(400).json({error:'Choose an OBS scene'});return}
 try {await obs.switchScene(parsed.data.scene);audit.record(accessPrincipal(res),'obs.scene.switch',parsed.data.scene);res.json({ok:true,...obsView()})}catch(error:any){res.status(502).json({error:error.message})}
});
app.post('/api/obs/refresh-overlay',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 try {const refreshed=await obs.refreshOverlay();audit.record(accessPrincipal(res),'obs.overlay.refresh',refreshed.join(', '));res.json({refreshed})}catch(error:any){res.status(502).json({error:error.message})}
});
// ---- Error reports (server/reports.ts) ----
const reportEndpoint=process.env.SCOUT_REPORTS_URL||(platformUrl?platformUrl.replace(/\/+$/,'')+'/api/reports':'https://scoutcs2.xyz/api/reports');
const reporter=await new ErrorReporter({endpoint:reportEndpoint,version:hostVersion,platform:process.platform,settingsFile:path.join('config','reports.json'),secrets:reportSecrets}).load();
if(surface==='host') reportError=(source,error)=>reporter.capture(source,error);
try{
 const crash=JSON.parse(await readFile('config/last-crash.json','utf8'));
 await unlink('config/last-crash.json').catch(()=>{});
 const crashed=new Error(`[previous run crashed] ${crash.message}`);crashed.stack=crash.stack||crashed.message;
 reportError('host',crashed);
 console.warn(`[reports] the previous run of the host stopped with an error: ${crash.message}`);
}catch{}
app.get('/api/reports/settings',(req,res)=>{if(!signedInRead(req,res))return;res.json(reporter.view())});
app.put('/api/reports/settings',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 if(typeof req.body?.enabled!=='boolean'){res.status(400).json({error:'enabled must be true or false'});return}
 await reporter.setEnabled(req.body.enabled);
 audit.record(accessPrincipal(res),'reports.settings',req.body.enabled?'error reports on':'error reports off');
 console.log(`[reports] error reports ${req.body.enabled?'on — sent to '+reportEndpoint:'off'}`);
 res.json(reporter.view());
});
// Script errors from this host's panel and overlay pages. Same origin only, a few per minute per address.
const clientErrorTimes=new Map<string,number[]>();
app.post('/api/errors',(req,res)=>{
 if(!req.get('origin')||!sameOrigin(req)){res.sendStatus(403);return}
 const address=req.socket.remoteAddress||'unknown',now=Date.now();
 const times=(clientErrorTimes.get(address)||[]).filter(at=>at>now-60_000);
 if(times.length>=20){res.sendStatus(429);return}
 times.push(now);clientErrorTimes.set(address,times);if(clientErrorTimes.size>200) clientErrorTimes.clear();
 const source=req.body?.source==='output'?'output':'panel';
 const message=typeof req.body?.message==='string'?req.body.message.slice(0,500):'';
 if(!message){res.sendStatus(400);return}
 const error=new Error(message);error.stack=typeof req.body?.stack==='string'?req.body.stack.slice(0,4000):message;
 reportError(source,error);
 res.sendStatus(204);
});
// The website's inbox: reports from venue hosts that switched them on. Public, so it is bounded:
// ten reports per request, sixty requests an hour per address, and a fixed number kept.
const inbox=new ReportInbox(path.join('recordings','reports','reports.jsonl'));
const inboxTimes=new Map<string,number[]>();
app.post('/api/reports',async(req,res)=>{
 const address=clientAddress(req),now=Date.now();
 const times=(inboxTimes.get(address)||[]).filter(at=>at>now-60*60_000);
 if(times.length>=60){res.sendStatus(429);return}
 times.push(now);inboxTimes.set(address,times);if(inboxTimes.size>2000) inboxTimes.clear();
 const list=Array.isArray(req.body?.reports)?req.body.reports.slice(0,10):[];
 const reports=list.map((item:unknown)=>reportSchema.safeParse(item)).filter((parsed:any)=>parsed.success).map((parsed:any)=>({...parsed.data,firstAt:parsed.data.firstAt??now,lastAt:parsed.data.lastAt??now}));
 if(!reports.length){res.status(400).json({error:'No valid reports'});return}
 await inbox.add(reports.map((report:any)=>({...report,message:scrub(report.message),stack:scrub(report.stack)})),now);
 res.status(202).json({received:reports.length});
});
app.get('/api/reports',async(req,res)=>{const owner=await requirePlatformOwner(req,res);if(!owner)return;res.json({reports:await inbox.list()})});
// ---- Updates (server/updates.ts): check the website's release channel, download and verify the
// installer, and have the desktop app run it. Only on a local host: the website is the channel.
const updateSource=process.env.SCOUT_UPDATE_URL||(platformUrl?platformUrl.replace(/\/+$/,'')+'/api/updates/latest':DEFAULT_UPDATE_URL);
const updates=await new UpdateManager({current:hostVersion,source:updateSource,dir:path.join('config','updates'),settingsFile:path.join('config','updates.json'),changed:()=>broadcast()}).load();
if(surface==='host'&&process.env.SCOUT_UPDATES!=='off') updates.start();
app.get('/api/updates',(req,res)=>{if(!signedInRead(req,res))return;res.json(updates.view())});
app.post('/api/updates/check',async(req,res)=>{if(!sameOrigin(req)){res.sendStatus(403);return}if(!ownerOnly(res))return;res.json(await updates.check())});
app.put('/api/updates/settings',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 if(typeof req.body?.autoCheck!=='boolean'){res.status(400).json({error:'autoCheck must be true or false'});return}
 await updates.setAutoCheck(req.body.autoCheck);audit.record(accessPrincipal(res),'updates.settings',req.body.autoCheck?'automatic checks on':'automatic checks off');res.json(updates.view());
});
app.post('/api/updates/download',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 try{const view=await updates.fetchInstaller();audit.record(accessPrincipal(res),'updates.download',`${view.download.version} · ${view.download.state}`);res.status(view.download.state==='failed'?502:200).json(view)}
 catch(error:any){res.status(409).json({error:error.message})}
});
app.post('/api/updates/install',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const file=await updates.readyInstaller();
 if(!file){res.status(409).json({error:'Download and verify the update first.'});return}
 const absolute=path.resolve(file);
 if(!shell.connected()){res.status(409).json({error:`The SCOUT desktop app is not running, so it cannot install the update. Run ${absolute} yourself.`,file:absolute});return}
 shell.queueInstall(absolute);
 audit.record(accessPrincipal(res),'updates.install',updates.view().download.version||'');
 console.log(`[updates] installing ${updates.view().download.version}: the desktop app runs the installer and SCOUT restarts`);
 res.json({installing:true,file:absolute});
});
const vmixView=()=>({config:vmixConfig,status:vmix.status()});
app.get('/api/vmix',(req,res)=>{if(!signedInRead(req,res))return;res.json(vmixView())});
app.put('/api/vmix',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!ownerOnly(res))return;
 const parsed=vmixConfigSchema.safeParse(req.body);
 if(!parsed.success){res.status(400).json({error:'Invalid vMix settings: '+parsed.error.issues.map(issue=>`${issue.path.join('.')||'settings'} ${issue.message}`).slice(0,4).join('; ')});return}
 try {
  await mkdir('config',{recursive:true});
  await writeFile('config/vmix.json.tmp',JSON.stringify(parsed.data,null,2));
  await rename('config/vmix.json.tmp','config/vmix.json');
  vmixConfig=parsed.data;vmix.configure(vmixConfig);
  audit.record(accessPrincipal(res),'vmix.settings.update',`${vmixConfig.enabled?'enabled':'disabled'} · ${Object.values(vmixConfig.sceneMap).filter(Boolean).length} scene mappings`);
  broadcast();res.json(vmixView());
 }catch{res.status(500).json({error:'Could not save the vMix settings'})}
});
app.post('/api/vmix/switch',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 const input=typeof req.body?.input==='string'?req.body.input.trim().slice(0,200):'';
 if(!input){res.status(400).json({error:'Choose a vMix input'});return}
 try {const done=await vmix.switchTo(input);audit.record(accessPrincipal(res),'vmix.input.switch',done.title||done.number);res.json({ok:true,...vmixView()})}catch(error:any){res.status(502).json({error:error.message})}
});
app.post('/api/vmix/refresh-overlay',async(req,res)=>{
 if(!sameOrigin(req)){res.sendStatus(403);return}
 if(!permit(res,'control')||!requireControl(req,res))return;
 try {const refreshed=await vmix.refreshOverlay();audit.record(accessPrincipal(res),'vmix.overlay.refresh',refreshed.join(', '));res.json({refreshed})}catch(error:any){res.status(502).json({error:error.message})}
});
if(process.env.NODE_ENV==='production'){
  const distDir=resolveDistDir();
  // Log once so a mis-configured SCOUT_APP_ROOT is diagnosable from the host log
  // without opening the browser — the previous generic 500 hid the cause.
  const { existsSync: _exists } = await import('node:fs');
  if(!_exists(distDir)) console.error(`[host] panel assets not found — looked in ${appPath('dist')} and ${appPath('host','dist')} (SCOUT_APP_ROOT=${process.env.SCOUT_APP_ROOT||'(cwd)'} cwd=${process.cwd()})`);
  else console.log(`[host] serving panel from ${distDir}`);
  // No directory redirects: `dist/download` is the build-time copy of the installer folder, and a
  // redirect would turn the website's `/download` page into `/download/`. The SPA catch-all below
  // serves the page for both spellings; a real file is served by the `/download` mount above.
  app.use(express.static(distDir,{redirect:false}));
  app.get('*',(_req,res)=>{
    const indexFile=path.join(distDir,'index.html');
    res.sendFile(indexFile,err=>{
      if(err){
        console.error(`[host] failed to serve ${indexFile}: ${err.message}`);
        if(!res.headersSent) res.status(500).json({error:`Panel assets missing at ${indexFile} — reinstall SCOUT or check SCOUT_APP_ROOT`});
      }
    });
  });
}else{const {createServer}=await import('vite');const vite=await createServer({server:{middlewareMode:true,allowedHosts:true},appType:'spa'});app.use(vite.middlewares)}
app.use((err:any,req:any,res:any,next:any)=>{
  // Log the real cause — the previous generic message hid missing-dist and JSON errors.
  console.error(`[host] request error: ${req.method} ${req.path} ${err?.message||err} status=${err?.status||500} stack=${err?.stack||''}`);
  if(!(Number(err?.status)>=400&&Number(err?.status)<500)) reportError('host',err);
  // A handler that failed after it began answering cannot be given a second response; Express's own
  // final handler closes that connection.
  if(res.headersSent){next(err);return}
  const status=Number(err?.status)>=400&&Number(err?.status)<600?Number(err.status):500;
  res.status(status).json({error:status===400?'Invalid JSON':status===413?'Request body is too large':'Request failed'});
});
// A packaged install starts the host from a launcher (installer/README.md). Recording the process id
// lets scout-stop.cmd - and the uninstaller - stop this host instead of guessing among node
// processes; the value is only ever used after checking it is really a node.exe. A checkout never
// sets the variable, so nothing is written next to the sources.
if(process.env.SCOUT_PID_FILE) await writeFile(process.env.SCOUT_PID_FILE,String(process.pid)).catch(()=>{});
// Render stops the website with SIGTERM on every deploy and spin-down; an operator stops the host with
// Ctrl+C. Queued match-archive writes and the embedded account service's unsynced Supabase changes are
// saved first, within a bounded time so a stuck write cannot keep a stopped host alive. A second
// signal exits at once.
let stopping=false;
for(const signal of ['SIGTERM','SIGINT'] as const) process.on(signal,()=>{
 if(stopping) process.exit(1);
 stopping=true;
 console.log(`[host] ${signal} — saving and shutting down`);
 const forced=setTimeout(()=>process.exit(0),8000);forced.unref();
 void (async()=>{
  await archives.flush().catch(()=>{});
  await embeddedAccountService?.close().catch(()=>{});
 })().finally(()=>process.exit(0));
});
platformSync?.start();
// Settings also refresh without a browser open. Keep the last persisted copy during outages.
if(surface==='host'&&beta.mode==='hosted'){
 const refresh=()=>refreshPlatformSettings().then(()=>broadcast()).catch(()=>{});
 void refresh();setInterval(()=>void refresh(),15_000).unref();
}
server.listen(port,'0.0.0.0',()=>{console.log('SCOUT host ready on port '+port+'\n[gsi] expecting CS2 pushes at '+feed.uri+' · token source: '+tokenSource+(tokenSource==='default'?' (built-in CHANGE_ME — set GSI_TOKEN before using a changed cfg token)':'')+` · token ending ${mask(process.env.GSI_TOKEN||'CHANGE_ME')}`);if(surface==='host')void logCs2Report()});
