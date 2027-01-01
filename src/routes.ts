// Which page an address asks for. The entry (src/main.tsx) reads this before it downloads anything, so
// this file stays free of components: importing a page from here would put it in every page's download.
export const SITE_ROUTES=['/welcome','/login','/apply','/download','/profile','/privacy','/terms','/docs'] as const;
export type SiteRoute=typeof SITE_ROUTES[number];
export const isSiteRoute=(path:string):path is SiteRoute=>(SITE_ROUTES as readonly string[]).includes(path);
// Release notes (src/releases-page.tsx): /releases, /releases/<version>, /changelogs, and the update
// channel's own address when a browser opens it.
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
// Trailing slashes are tolerated; Vite/express serve the same SPA document for either form.
export const trimPath=(path:string)=>path.replace(/\/+$/,'')||'/';
// Which download each address needs, first match wins. Two places read this one list: the entry
// (src/main.tsx), and the script vite.config.ts writes into index.html to start that download early.
//   * outputs: /obs, /game and /radar (the observer radar on its own: a browser source, a second
//     screen, or the desktop app's radar window);
//   * panel: /app opens it on its Dashboard section, because the desktop app shows exactly one window;
//   * site: everything else, including addresses nobody serves.
export const PAGES=[
 ['outputs',/^\/(obs|game|radar)\/*$/],
 ['panel',/^\/(panel|app)?\/*$/],
 ['docs-page',/^\/docs\/*$/],
 ['releases-page',/^\/(releases(\/[^/]+)?|changelogs?|api\/updates\/latest)\/*$/],
 ['platform-admin',/^\/admin\/*$/],
 ['site',/^/],
] as const;
export type PageName=typeof PAGES[number][0];
export const pageFor=(path:string):PageName=>PAGES.find(([,address])=>address.test(path))![0];
