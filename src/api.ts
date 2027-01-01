// Talking to the host: the calls every page shares. No component lives here, so the public pages can
// use it without downloading the panel's unlock screen (src/session.tsx).
//
// Two ways to hold the token. The normal one is the HttpOnly cookie the host sets when the panel is
// unlocked — nothing here has to know the value. The fallback is the token kept in sessionStorage and
// sent as a header, which is what makes the panel usable when a browser refuses the cookie (a panel
// embedded in another site's frame, third-party storage blocked) and what a script does.
const TOKEN_KEY='scout.panel.token';
const TOKEN_HEADER='X-Scout-Token';
export function storedToken(){try{return sessionStorage.getItem(TOKEN_KEY)||''}catch{return ''}}
export function rememberToken(token:string){try{sessionStorage.setItem(TOKEN_KEY,token)}catch{}}
export function forgetToken(){try{sessionStorage.removeItem(TOKEN_KEY)}catch{}}
// Every operator mutation goes through here, so the token rides along without each call site knowing
// about it. A 401/403 carrying one of the host's denial codes means authority was lost — the session
// expired, the token changed, remote control was switched off — and the panel should say so instead
// of showing a generic save failure.
type DeniedHandler=(message:string,code:string)=>void;
let denied:DeniedHandler|null=null;
export function setDeniedHandler(handler:DeniedHandler|null){denied=handler}
export function authInit(init:RequestInit={}):RequestInit{
 const token=storedToken();
 if(!token) return init;
 const headers=new Headers(init.headers);
 headers.set(TOKEN_HEADER,token);
 return {...init,headers};
}
export async function apiFetch(path:string,init:RequestInit={}):Promise<Response>{
 const res=await fetch(path,authInit(init));
 if(res.status===401||res.status===403){
  const body=await res.clone().json().catch(()=>({}) as any);
  const authenticationCodes=new Set(['no-session','bad-session','remote-disabled','untrusted-host','throttled']);
  // 403 is also used for valid lower-privilege roles. A capability denial must not erase an
  // authenticated designer/viewer session or push the user back to the token-unlock screen.
  if(body&&authenticationCodes.has(String(body.code))) denied?.(String(body.error||'The host refused that request.'),String(body.code));
 }
 return res;
}
// The platform endpoints behind the website and the tournament card. Gives up after twelve seconds.
export async function platformApi(path:string,init:RequestInit={}){
 const res=await fetch(path,{...init,signal:init.signal??AbortSignal.timeout(12000),headers:{'Content-Type':'application/json',...(init.headers||{})}});
 return {res,body:await res.json().catch(()=>({}) as any)};
}
