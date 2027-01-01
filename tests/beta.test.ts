import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {
 LocalBetaService,Installation,createBetaService,newUserCode,normalizeUserCode,normalizeEmail,
 digestSecret,secretMatches,hashToken,accountView,ACCOUNT_TTL_MS,DEVICE_CODE_TTL_MS,MAX_APPLICATIONS_PER_HOUR,MAX_LOGIN_FAILURES,MIN_PASSWORD,
 type AccountView,BetaContext,
} from '../server/beta';
import {DownloadCard} from '../src/account-ui';
import {isSiteRoute} from '../src/routes';
import {LandingPage,ApplyPage,LoginPage,SiteNav} from '../src/site';
import {AppHome} from '../src/launcher-gui';

// The closed beta as it behaves, not as it is described: a stranger may apply and nothing else, an
// approved account sets its own password through a one-time invite, and a launcher only becomes
// "linked" when the account owner approves the code the launcher is showing. Every test that writes
// gets its own temporary directory — the real config/beta/ is never touched by the suite.
const HOME='127.0.0.1';
const STRANGER='203.0.113.9';
const context=(address=HOME):BetaContext=>({address,userAgent:'node-test',origin:'http://127.0.0.1:8080',secure:false});
let dir='';
let service:LocalBetaService;
let clock:number;
async function fresh(){dir=await mkdtemp(path.join(tmpdir(),'scout-beta-'));clock=1_700_000_000_000;service=await new LocalBetaService({dir,emailBaseUrl:'https://scout.example.test',emailEncryptionKey:Buffer.alloc(32,7),emailTransport:async()=>{},download:{url:'https://example.test/Setup.exe',version:'SCOUT-Setup-9.9.9.exe',notes:'test build'},now:()=>clock}).load();return service}
const application={name:'Ada Operator',email:'Ada@Example.com',organisation:'Durres LAN',country:'AL',useCase:'weekly cups',events:'Every week'};

test('a stranger can apply, and only apply',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 assert.equal(created.ok,true,JSON.stringify(created));
 if(!created.ok) return;
 assert.equal(created.value.account.status,'pending','an application is not an approval');
 assert.equal(created.value.account.email,'ada@example.com','the address is normalized, so a second application cannot shadow the first');
 assert.equal(created.value.invite,null,'nothing is handed out before a human decides');
 const duplicate=await service.apply(application,context(STRANGER));
 assert.equal(duplicate.ok,false);
 if(!duplicate.ok) assert.equal(duplicate.code,'already-applied');
 const status=await service.status(undefined);
 assert.equal(status.signedIn,false);
 assert.equal(status.account,null,'an anonymous caller learns nothing about an applicant');
 assert.equal(status.download,null,'and certainly not the download');
});

test('an application is rate limited per address',async()=>{
 await fresh();
 for(let index=0;index<MAX_APPLICATIONS_PER_HOUR;index++){
  const result=await service.apply({...application,email:`operator${index}@example.com`},context(STRANGER));
  assert.equal(result.ok,true);
 }
 const blocked=await service.apply({...application,email:'one-too-many@example.com'},context(STRANGER));
 assert.equal(blocked.ok,false);
 if(!blocked.ok){assert.equal(blocked.status,429);assert.equal(blocked.code,'throttled')}
 assert.equal((await service.apply({...application,email:'other@example.com'},context(HOME))).ok,true,'another address is unaffected');
});

test('only an approval mints an invite, and only the invite sets a password',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 assert.equal(created.ok,true);
 const id=created.ok?created.value.account.id:'';
 const early=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(early.ok,false,'a password cannot be chosen before the account exists');
 const pending=await service.decide(id,'reject','owner');
 assert.equal(pending.ok,true);
 if(pending.ok){assert.equal(pending.value.account.status,'rejected');assert.equal(pending.value.invite,null)}
 assert.equal((await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME))).ok,false);
 const cannotReopen=await service.decide(id,'approve','owner');
 assert.equal(cannotReopen.ok,false,'rejected is a terminal decision');
 if(!cannotReopen.ok)assert.equal(cannotReopen.code,'already-decided');
 const replacement=await service.apply({...application,email:'replacement@example.com'},context('192.0.2.44'));
 assert.equal(replacement.ok,true);
 const approved=await service.decide(replacement.ok?replacement.value.account.id:'','approve','owner');
 assert.equal(approved.ok,true,JSON.stringify(approved));
 const invite=approved.ok?approved.value.invite:'';
 assert.ok(invite&&invite.length>20,'an approval returns the one-time invite');
 assert.equal(JSON.stringify(await service.applications()).includes(invite!),false,'the invite value is never part of a listing');
 const weak=await service.activate({invite:invite!,password:'short'},context(HOME));
 assert.equal(weak.ok,false);
 if(!weak.ok) assert.equal(weak.code,'weak-password');
 const activated=await service.activate({invite:invite!,password:'a-long-enough-password'},context(HOME));
 assert.equal(activated.ok,true,JSON.stringify(activated));
 if(activated.ok) assert.equal(activated.value.account.status,'approved');
 const reused=await service.activate({invite:invite!,password:'another-long-password'},context(HOME));
 assert.equal(reused.ok,false,'an invite works exactly once');
 if(!reused.ok) assert.equal(reused.code,'bad-invite');
});

test('signing in hands out a session, and a wrong password is throttled',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 const invite=approved.ok?approved.value.invite:'';
 await service.activate({invite:invite!,password:'a-long-enough-password'},context(HOME));
 const wrong=await service.signIn({email:'ada@example.com',password:'not-the-password'},context(STRANGER));
 assert.equal(wrong.ok,false);
 if(!wrong.ok){assert.equal(wrong.status,401);assert.equal(wrong.code,'bad-credentials')}
 for(let attempt=0;attempt<MAX_LOGIN_FAILURES+2;attempt++) await service.signIn({email:'ada@example.com',password:'not-the-password'},context(STRANGER));
 const throttled=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(STRANGER));
 assert.equal(throttled.ok,false);
 if(!throttled.ok){assert.equal(throttled.status,429);assert.equal(throttled.code,'throttled')}
 const signedIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signedIn.ok,true);
 if(!signedIn.ok) return;
 const status=await service.status(signedIn.value.cookieId);
 assert.equal(status.signedIn,true);
 assert.equal(status.download?.url,'https://example.test/Setup.exe','an approved account is offered the launcher');
 await service.signOut(signedIn.value.cookieId);
 assert.equal((await service.status(signedIn.value.cookieId)).signedIn,false,'signing out ends the session');
});

test('the launcher flow needs the account owner, not just the code',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 await service.activate({invite:approved.ok?approved.value.invite!:'',password:'a-long-enough-password'},context(HOME));
 const signedIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signedIn.ok,true);
 const start=await service.deviceStart({label:'observer-pc',platform:'win32'},context(HOME));
 assert.equal(start.ok,true);
 if(!start.ok) return;
 assert.match(start.value.userCode,/^[A-Z2-9]{4}-[A-Z2-9]{4}$/,'the code is short, typo-resistant and readable aloud');
 assert.match(start.value.verificationUrl,/\/login\?link=/,'the launcher tells the operator where to approve it');
 const pending=await service.devicePoll({deviceCode:start.value.deviceCode});
 assert.equal(pending.ok&&pending.value.status,'pending');
 const noSession=await service.deviceDecide(undefined,start.value.userCode,true);
 assert.equal(noSession.ok,false,'a code is useless without a signed-in account');
 if(!noSession.ok) assert.equal(noSession.code,'no-session');
 const strangerSession=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(STRANGER));
 assert.equal(strangerSession.ok,true);
 const approved2=await service.deviceDecide(strangerSession.ok?strangerSession.value.cookieId:undefined,start.value.userCode,true);
 assert.equal(approved2.ok,true);
 if(approved2.ok) assert.equal(approved2.value.account.devices.length,1,'the device shows up on the account');
 const decided=await service.devicePoll({deviceCode:start.value.deviceCode});
 assert.equal(decided.ok&&decided.value.status,'approved');
 assert.ok(decided.ok&&decided.value.installationToken&&decided.value.installationToken.length>20,'the launcher receives its own token');
 const again=await service.deviceDecide(strangerSession.ok?strangerSession.value.cookieId:undefined,start.value.userCode,true);
 assert.equal(again.ok,false);
 if(!again.ok) assert.equal(again.code,'already-decided');
 const deviceId=decided.ok?decided.value.deviceId!:'';
 const revoked=await service.revokeDevice(strangerSession.ok?strangerSession.value.cookieId:undefined,deviceId);
 assert.equal(revoked.ok,true);
 if(revoked.ok) assert.equal(revoked.value.account.devices.length,0,'unlinking removes it from the account');
 const unknown=await service.deviceDecide(strangerSession.ok?strangerSession.value.cookieId:undefined,'ZZZZ-ZZZZ',true);
 assert.equal(unknown.ok,false);
 if(!unknown.ok) assert.equal(unknown.code,'unknown-code');
});

test('an expired code stops working',async()=>{
 await fresh();
 const start=await service.deviceStart({label:'pc',platform:'win32'},context(HOME));
 assert.equal(start.ok,true);
 if(!start.ok) return;
 clock+=DEVICE_CODE_TTL_MS+1000;
 const poll=await service.devicePoll({deviceCode:start.value.deviceCode});
 assert.equal(poll.ok,true);
 if(poll.ok) assert.equal(poll.value.status,'expired');
});

test('passwords are stored as scrypt digests and tokens as digests, never as values',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 const invite=approved.ok?approved.value.invite!:'';
 const password='a-long-enough-password';
 const activated=await service.activate({invite,password},context(HOME));
 const cookieId=activated.ok?activated.value.cookieId:'';
 const start=await service.deviceStart({label:'pc',platform:'win32'},context(HOME));
 if(!start.ok) throw Error('no grant');
 const session=await service.signIn({email:'ada@example.com',password},context(HOME));
 await service.deviceDecide(session.ok?session.value.cookieId:undefined,start.value.userCode,true);
 const poll=await service.devicePoll({deviceCode:start.value.deviceCode});
 const raw=await readFile(path.join(dir,'store.json'),'utf8');
 assert.equal(raw.includes(password),false,'the password itself is never written');
 assert.equal(raw.includes(invite),false,'the invite is only stored as a digest');
 assert.equal(raw.includes(start.value.deviceCode),false,'neither is the device code');
 if(poll.ok&&poll.value.installationToken) assert.equal(raw.includes(poll.value.installationToken),false,'the installation token is stored as a digest');
 assert.equal(raw.includes(cookieId),false,'and so is the session id');
 const mode=(await stat(path.join(dir,'store.json'))).mode&0o777;
 assert.equal(mode,0o600,'the account store is not world-readable');
 assert.equal(secretMatches(password,digestSecret(password)),true);
 assert.equal(secretMatches('another-password',digestSecret(password)),false);
});

test('the store survives a restart, sessions included',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 await service.activate({invite:approved.ok?approved.value.invite!:'',password:'a-long-enough-password'},context(HOME));
 const signedIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signedIn.ok,true);
 if(!signedIn.ok) return;
 const reopened=await new LocalBetaService({dir,now:()=>clock}).load();
 const status=await reopened.status(signedIn.value.cookieId);
 assert.equal(status.signedIn,true,'a restart does not sign anybody out');
 assert.equal(status.account?.status,'approved');
 clock+=ACCOUNT_TTL_MS+1000;
 assert.equal((await reopened.status(signedIn.value.cookieId)).signedIn,false,'an abandoned session does expire');
});

test('one account is one account: a second application for an approved address is refused',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 await service.decide(id,'approve','owner');
 const again=await service.apply({...application,name:'Someone Else'},context(STRANGER));
 assert.equal(again.ok,false);
 if(!again.ok) assert.equal(again.code,'already-approved');
});

test('auto-approval is opt-in and hands back the invite',async()=>{
 const dirAuto=await mkdtemp(path.join(tmpdir(),'scout-beta-auto-'));
 const auto=await new LocalBetaService({dir:dirAuto,autoApprove:true,emailBaseUrl:'https://scout.example.test',emailEncryptionKey:Buffer.alloc(32,7),emailTransport:async()=>{}}).load();
 const created=await auto.apply(application,context(STRANGER));
 assert.equal(created.ok,true);
 if(created.ok){assert.equal(created.value.account.status,'approved');assert.ok(created.value.invite)}
 await rm(dirAuto,{recursive:true,force:true});
});

test('the factory picks the hosted service from the environment, and never both',()=>{
 const local=createBetaService({dir:'/tmp/scout-beta-factory-test'});
 assert.equal(local.mode,'local');
 assert.ok(local.site&&local.local,'local mode serves the site itself');
 const hosted=createBetaService({apiUrl:'https://accounts.example.test/api/beta'});
 assert.equal(hosted.mode,'hosted');
 assert.equal(hosted.site,null,'hosted mode proxies the site calls instead of answering them here');
 assert.equal(hosted.local,null);
 assert.ok(hosted.launcher,'the launcher half is always real');
});

test('the installation file keeps the launcher identity, and can be unlinked',async()=>{
 const dirInstall=await mkdtemp(path.join(tmpdir(),'scout-install-'));
 const file=path.join(dirInstall,'installation.json');
 const installation=await new Installation(file,()=>clock).load();
 assert.equal(installation.view().linked,false);
 installation.beginLink({userCode:'ABCD-EFGH',deviceCode:'device-code',expiresAt:clock+DEVICE_CODE_TTL_MS});
 assert.equal(installation.view().pending?.userCode,'ABCD-EFGH');
 assert.equal(installation.completeLink({installationToken:'token-value',deviceId:'device-1',account:{email:'ada@example.com',displayName:'Ada'}}),true);
 await installation.save();
 assert.equal(installation.view().linked,true);
 assert.equal(installation.view().email,'ada@example.com');
 const mode=(await stat(file)).mode&0o777;
 assert.equal(mode,0o600,'the launcher token file is not world-readable');
 const reopened=await new Installation(file,()=>clock).load();
 assert.equal(reopened.view().linked,true,'a restart keeps the link');
 reopened.unlink();
 assert.equal(reopened.view().linked,false);
 await rm(dirInstall,{recursive:true,force:true});
});

test('a user code is unambiguous when it is read out loud',()=>{
 for(let index=0;index<200;index++){
  const code=newUserCode();
  assert.match(code,/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/,code);
  assert.equal(/[0O1IL]/.test(code),false,code);
  assert.equal(normalizeUserCode(code.toLowerCase().replace('-',' ')),code.replace('-',''));
 }
 assert.equal(normalizeEmail('  Ada@Example.COM '),'ada@example.com');
});

// ---------------------------------------------------------------- the pages themselves
const clean=(html:string)=>html.replace(/<!-- -->/g,'');
const approvedAccount:AccountView={id:'a1',email:'ada@example.com',displayName:'Ada Operator',organisation:'Durres LAN',country:'AL',status:'approved',useCase:'weekly cups',events:'Every week',createdAt:1_700_000_000_000,decidedAt:1_700_000_100_000,devices:[],revokedReason:null};
const pendingAccount:AccountView={...approvedAccount,status:'pending',decidedAt:null};

test('the website is access only: landing, apply, sign-in, download and the owner admin',()=>{
 for(const route of ['/welcome','/login','/apply','/download']) assert.equal(isSiteRoute(route),true,route);
 // The dashboard, the operator panel and the outputs are app surfaces, not website pages.
 for(const route of ['/','/app','/panel','/dashboard','/admin','/obs','/game','/api/beta/status','']) assert.equal(isSiteRoute(route),false,route);
});

test('the landing page sells the product without inventing a session',()=>{
 const html=clean(renderToString(createElement(LandingPage)));
 assert.match(html,/CLOSED BETA/);
 assert.match(html,/Apply for the closed beta/);
 assert.equal(/No injection|memory reading/i.test(html),false,'safety claims live on the privacy page, not the landing page');
 assert.match(html,/Game State Integration/);
 assert.match(html,/href="\/apply"/);
 assert.match(html,/href="\/login"/);
 const nav=html.slice(html.indexOf('<header'),html.indexOf('</header>'));
 assert.equal(nav.includes('href="/dashboard"'),false,'a visitor is not shown a dashboard they do not have');
 assert.equal(nav.includes('href="/app"'),false,'the app dashboard is never linked from the website');
 assert.equal(nav.includes('href="/download"'),false,'a visitor sees sign-in and apply, not a download they cannot use');
 const signedIn=clean(renderToString(createElement(SiteNav,{account:approvedAccount})));
 assert.match(signedIn,/href="\/download"/,'a signed-in visitor is pointed at the installer');
 assert.equal(signedIn.includes('href="/app"'),false,'the app surface is never linked from the website');
});

test('the app dashboard points at the panel, not at a website dashboard',()=>{
 // /app is the .exe's own GUI: the launcher lands here once the host answers. Server-rendered, so
 // only the static shell is checked — the cards themselves arrive from the host's APIs.
 const previous=(globalThis as any).location;
 (globalThis as any).location={origin:'http://127.0.0.1:8080',search:''};
 try{
  const html=clean(renderToString(createElement(AppHome)));
  assert.match(html,/Dashboard/,'the app says what surface this is');
  assert.match(html,/Launcher link/,'linking this installation is an app surface');
  assert.match(html,/Open control panel/);
  assert.match(html,/href="\/"/,'the panel lives in the same app');
  assert.match(html,/href="\/login\?next=\/app"/,'sign-in comes back to the app dashboard');
  assert.match(html,/href="\/obs\?checker=1"/,'the OBS output is untouched');
  assert.equal(html.includes('href="/dashboard"'),false,'the old website dashboard is gone');
 } finally {
  if(previous===undefined) delete (globalThis as any).location;
  else (globalThis as any).location=previous;
 }
});

test('the application form asks for what a review needs',()=>{
 const html=clean(renderToString(createElement(ApplyPage)));
 for(const field of ['YOUR NAME','EMAIL','TEAM OR ORGANISATION','COUNTRY','WHAT WILL YOU BROADCAST?']) assert.match(html,new RegExp(field),field);
 assert.match(html,/HOW OFTEN DO YOU BROADCAST\?/);
 assert.match(html,/Send application/);
});

test('the website login stays account-only until a local host is verified, and carries launcher codes',()=>{
 const html=clean(renderToString(createElement(LoginPage,{})));
 assert.match(html,/Welcome back/);
 assert.match(html,/Sign in/);
 assert.doesNotMatch(html,/PANEL TOKEN/,'the public website must not offer host controls');
 assert.match(html,/No account yet\?/,'a visitor is pointed at the application form');
 const waiting=clean(renderToString(createElement(LoginPage,{linkCode:'ABCD-EFGH'})));
 assert.match(waiting,/Approve a launcher/);
 assert.match(waiting,/ABCD-EFGH/);
 assert.match(waiting,/Link launcher ABCD-EFGH/,'the code travels with the sign-in, so it can be approved right after');
 const invite=clean(renderToString(createElement(LoginPage,{invite:'an-invite-token'})));
 assert.match(invite,/Set your password/);
 assert.match(invite,/REPEAT PASSWORD/);
});

test('the download page is gated on approval',()=>{
 const pending=clean(renderToString(createElement(DownloadCard,{account:pendingAccount,download:null})));
 assert.match(pending,/Available after approval/);
 assert.match(pending,/IN REVIEW/);
 assert.equal(pending.includes('Download for Windows'),false,'a pending applicant cannot download the launcher');
 const approved=clean(renderToString(createElement(DownloadCard,{account:approvedAccount,download:{url:'https://example.test/SCOUT-Setup-9.9.9.exe',version:'SCOUT-Setup-9.9.9.exe',notes:'beta 4'}})));
 assert.match(approved,/Download for Windows/);
 assert.match(approved,/https:\/\/example\.test\/SCOUT-Setup-9\.9\.9\.exe/);
 assert.match(approved,/beta 4/);
 assert.equal(approved.includes('Available after approval'),false);
});

test('the listing view hides revoked devices and the secrets behind them',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 const account=approved.ok?approved.value.account:null;
 assert.ok(account);
 const view=accountView({id:'x',email:'a@b.co',displayName:'A',organisation:'',country:'',useCase:'',events:'',status:'approved',createdAt:0,decidedAt:null,decidedBy:'',password:{salt:'s',digest:'d'},invite:{digest:'i',expiresAt:0},devices:[{id:'dev',label:'pc',platform:'win32',createdAt:0,lastSeenAt:0,revokedAt:1,tokenDigest:'secret-digest'}]});
 assert.equal(JSON.stringify(view).includes('secret-digest'),false);
 assert.equal(JSON.stringify(view).includes('"d"'),false);
 assert.equal(view.devices.length,0,'a revoked device is gone from the account view');
 assert.equal(hashToken('abc').length,64);
});

test('revoking an approved account ends its sessions, launchers, invites and sign-in',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 const invite=approved.ok?approved.value.invite!:'';
 await service.activate({invite,password:'a-long-enough-password'},context(HOME));
 const signedIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signedIn.ok,true);
 if(!signedIn.ok) return;
 const start=await service.deviceStart({label:'observer-pc',platform:'win32'},context(HOME));
 assert.equal(start.ok,true);
 if(!start.ok) return;
 assert.equal((await service.deviceDecide(signedIn.value.cookieId,start.value.userCode,true)).ok,true);
 const poll=await service.devicePoll({deviceCode:start.value.deviceCode});
 assert.equal(poll.ok&&poll.value.status,'approved');
 const deviceId=poll.ok?poll.value.deviceId!:'';
 const token=poll.ok?poll.value.installationToken!:'';
 const live=await service.installationStatus({deviceId,installationId:'inst-1',token});
 assert.equal(live.ok&&live.value.status,'active');
 const revoked=await service.decide(id,'revoke','owner','shared the invitation link publicly');
 assert.equal(revoked.ok,true,JSON.stringify(revoked));
 if(!revoked.ok) return;
 assert.equal(revoked.value.account.status,'revoked');
 assert.equal(revoked.value.account.revokedReason,'shared the invitation link publicly');
 assert.equal(revoked.value.account.devices.length,0,'launchers lose entitlement with the account');
 assert.equal(revoked.value.invite,null);
 assert.equal((await service.status(signedIn.value.cookieId)).signedIn,false,'revocation signs the account out everywhere');
 const signIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signIn.ok,false);
 if(!signIn.ok){assert.equal(signIn.status,403);assert.equal(signIn.code,'revoked')}
 const reapply=await service.apply(application,context(STRANGER));
 assert.equal(reapply.ok,false);
 if(!reapply.ok){assert.equal(reapply.status,403);assert.equal(reapply.code,'revoked')}
 const check=await service.installationStatus({deviceId,installationId:'inst-1',token});
 assert.equal(check.ok&&check.value.status,'revoked');
 const link=await service.deviceDecide(signedIn.value.cookieId,start.value.userCode,true);
 assert.equal(link.ok,false);
 if(!link.ok)assert.equal(link.code,'no-session');
 // terminal in every direction
 for(const decision of ['revoke','approve','reject'] as const){
  const again=await service.decide(id,decision,'owner');
  assert.equal(again.ok,false);
  if(!again.ok)assert.equal(again.code,'already-decided',decision);
 }
});

test('only approved accounts can be revoked, and an outstanding invite dies with them',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const early=await service.decide(id,'revoke','owner');
 assert.equal(early.ok,false);
 if(!early.ok){assert.equal(early.status,409);assert.equal(early.code,'invalid-decision')}
 const approved=await service.decide(id,'approve','owner');
 const invite=approved.ok?approved.value.invite!:'';
 const revoked=await service.decide(id,'revoke','owner','x'.repeat(500));
 assert.equal(revoked.ok,true);
 if(!revoked.ok) return;
 assert.equal(revoked.value.account.revokedReason?.length,280,'a reason longer than the desk allows is trimmed, not refused');
 const dead=await service.activate({invite,password:'a-long-enough-password'},context(HOME));
 assert.equal(dead.ok,false);
 if(!dead.ok)assert.equal(dead.code,'bad-invite');
 const review=await service.applicationReview();
 assert.equal(review.applications.find(entry=>entry.id===id)?.status,'revoked');
 assert.equal(review.applications.find(entry=>entry.id===id)?.revokedReason?.length,280);
});

test('a revoked account can be reinstated and signs in with its existing password',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const early=await service.decide(id,'reinstate','owner');
 assert.equal(early.ok,false,'only revoked accounts can be reinstated');
 if(!early.ok){assert.equal(early.status,409);assert.equal(early.code,'invalid-decision')}
 const approved=await service.decide(id,'approve','owner');
 const invite=approved.ok?approved.value.invite!:'';
 await service.activate({invite,password:'a-long-enough-password'},context(HOME));
 await service.decide(id,'revoke','owner','mistaken identity');
 const reinstated=await service.decide(id,'reinstate','owner');
 assert.equal(reinstated.ok,true,JSON.stringify(reinstated));
 if(!reinstated.ok) return;
 assert.equal(reinstated.value.account.status,'approved');
 assert.equal(reinstated.value.account.revokedReason,null);
 assert.equal(reinstated.value.invite,null,'an activated account needs no new invitation');
 assert.equal(reinstated.value.account.devices.length,0,'launchers cut by the revocation stay cut');
 const signIn=await service.signIn({email:'ada@example.com',password:'a-long-enough-password'},context(HOME));
 assert.equal(signIn.ok,true,JSON.stringify(signIn));
 const twice=await service.decide(id,'reinstate','owner');
 assert.equal(twice.ok,false);
 if(!twice.ok)assert.equal(twice.code,'invalid-decision');
});

test('an account revoked before it activated is reinstated with a fresh invitation',async()=>{
 await fresh();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 const oldInvite=approved.ok?approved.value.invite!:'';
 await service.decide(id,'revoke','owner');
 const reinstated=await service.decide(id,'reinstate','owner');
 assert.equal(reinstated.ok,true,JSON.stringify(reinstated));
 if(!reinstated.ok) return;
 assert.equal(reinstated.value.account.status,'approved');
 assert.ok(reinstated.value.invite,'a fresh invitation is issued');
 assert.ok(reinstated.value.invitationDelivery);
 const stale=await service.activate({invite:oldInvite,password:'a-long-enough-password'},context(HOME));
 assert.equal(stale.ok,false,'the invitation cut by the revocation stays dead');
 const fresh2=await service.activate({invite:reinstated.value.invite!,password:'a-long-enough-password'},context(HOME));
 assert.equal(fresh2.ok,true,JSON.stringify(fresh2));
});

test('a refused invitation delivery tells the desk what failed and what to do',async()=>{
 dir=await mkdtemp(path.join(tmpdir(),'scout-beta-'));clock=1_700_000_000_000;
 service=await new LocalBetaService({dir,emailBaseUrl:'https://scout.example.test',emailEncryptionKey:Buffer.alloc(32,7),emailTransport:async()=>{throw Object.assign(new Error('refused'),{status:403,providerCode:'validation_error'})},now:()=>clock}).load();
 const created=await service.apply(application,context(STRANGER));
 const id=created.ok?created.value.account.id:'';
 const approved=await service.decide(id,'approve','owner');
 assert.equal(approved.ok,true);
 const delivery=approved.ok?approved.value.invitationDelivery:null;
 assert.equal(delivery?.status,'pending');
 assert.equal(delivery?.errorCode,'provider-rejected');
 assert.equal(delivery?.errorStatus,403);
 assert.equal(delivery?.providerError,'validation_error');
 assert.ok(delivery?.guidance?.includes('resend.com/domains'),delivery?.guidance??'no guidance was returned');
 assert.ok((delivery?.nextAttemptAt??0)>clock);
 assert.equal(JSON.stringify(delivery).includes('ada@example.com'),false,'diagnostics never carry the recipient');
});

test('a store written before revocation existed loads and decides normally',async()=>{
 dir=await mkdtemp(path.join(tmpdir(),'scout-beta-'));clock=1_700_000_000_000;
 await writeFile(path.join(dir,'store.json'),JSON.stringify({version:1,accounts:[{id:'legacy',email:'ada@example.com',displayName:'Ada',organisation:'',country:'',useCase:'',events:'',status:'approved',createdAt:clock,decidedAt:clock,decidedBy:'owner',password:null,invite:null,devices:[]}],sessions:[],grants:[],emailOutbox:[{id:'mail-1',template:'invitation',recipientDigest:hashToken('ada@example.com'),ciphertext:'',iv:'',tag:'',createdAt:clock,nextAttemptAt:clock,attempts:1,sentAt:null,lastErrorCode:'transient'}],recoveries:[],audit:[]}));
 service=await new LocalBetaService({dir,emailBaseUrl:'https://scout.example.test',emailEncryptionKey:Buffer.alloc(32,7),emailTransport:async()=>{},now:()=>clock}).load();
 const review=await service.applicationReview();
 assert.equal(review.applications[0]?.revokedReason,null);
 assert.equal(review.invitations['legacy']?.errorCode,'transient');
 assert.equal(review.invitations['legacy']?.errorStatus,null);
 const revoked=await service.decide('legacy','revoke','owner','pre-change account');
 assert.equal(revoked.ok,true);
 if(revoked.ok)assert.equal(revoked.value.account.revokedReason,'pre-change account');
});
