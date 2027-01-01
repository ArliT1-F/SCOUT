// Downloads the code of one page, and recovers when that fails.
//
// The page's code is a file of its own, so it can go missing where a single script could not: the host
// restarts between the two downloads, or an update replaced the files after this document was read and
// the old name is gone. Nobody is at the keyboard of an OBS browser source to press reload, so the page
// does it: it waits until the host answers, then reloads to pick up the current file names.
//
// An output keeps trying for as long as it takes and stays transparent meanwhile. Any other page tries
// twice and then says so, because a person is there to read it.
const RETRY_KEY='scout.page.retries';
const MAX_PAGE_RETRIES=2;
export const retryDelay=(attempt:number)=>Math.min(15000,1000*2**Math.min(attempt,4));
export interface PageBrowser {
 attempts():number;
 /** False when the count cannot be kept, in which case a reload could repeat forever. */
 setAttempts(count:number):boolean;
 wait(ms:number):Promise<void>;
 hostAnswers():Promise<boolean>;
 reload():void;
 report(reason:unknown):void;
}
export const pageBrowser:PageBrowser={
 attempts(){try{return Number(sessionStorage.getItem(RETRY_KEY))||0}catch{return 0}},
 setAttempts(count){try{if(count) sessionStorage.setItem(RETRY_KEY,String(count));else sessionStorage.removeItem(RETRY_KEY);return true}catch{return false}},
 wait:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 // Reloading while the host is down would swap this page for the browser's error page, for good.
 async hostAnswers(){
  const abort=new AbortController();const timer=setTimeout(()=>abort.abort(),10000);
  try{return (await fetch(location.href,{cache:'no-store',signal:abort.signal})).ok}catch{return false}
  finally{clearTimeout(timer)}
 },
 reload(){location.reload()},
 // Reaches the error listener in src/main.tsx, like any other script error.
 report(reason){console.error('[scout] this page did not load',reason);if(typeof reportError==='function') reportError(reason)},
};
/** The page's code, or null when it could not be loaded and a reload is on its way or was given up. */
export async function loadPage<T>(load:()=>Promise<T>,{unattended,onGiveUp}:{unattended:boolean;onGiveUp:()=>void},browser:PageBrowser=pageBrowser):Promise<T|null>{
 try{const page=await load();browser.setAttempts(0);return page}
 catch(reason){
  const attempt=browser.attempts();
  if(attempt===0) browser.report(reason);
  const counted=browser.setAttempts(attempt+1);
  if(!unattended&&(!counted||attempt>=MAX_PAGE_RETRIES)){browser.setAttempts(0);onGiveUp();return null}
  let wait=attempt;
  do await browser.wait(retryDelay(wait++)); while(!await browser.hostAnswers());
  browser.reload();
  return null;
 }
}
