import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import type {Rollup} from 'vite';
import {pageFor,releaseRouteFor,SITE_ROUTES,PAGES} from '../src/routes';
import {withSession} from '../src/feed';
import {loadPage,retryDelay,type PageBrowser} from '../src/load-page';

// What each address downloads, read from a real production build (kept in memory; dist/ is untouched).
const result=await build({logLevel:'silent',build:{write:false,copyPublicDir:false}}) as Rollup.RollupOutput;
const chunks=new Map(result.output.filter((file):file is Rollup.OutputChunk=>file.type==='chunk').map(chunk=>[chunk.fileName,chunk]));
const entry=[...chunks.values()].find(chunk=>chunk.isEntry)!;
const page=(source:string)=>{const found=[...chunks.values()].find(chunk=>chunk.facadeModuleId?.endsWith(source));assert.ok(found,`${source} should be a download of its own`);return found};
function download(source:string|null){
 const files=new Set<string>();
 const add=(name:string)=>{if(files.has(name)) return;files.add(name);chunks.get(name)!.imports.forEach(add)};
 add(entry.fileName);if(source) add(page(source).fileName);
 const modules=new Set([...files].flatMap(name=>Object.keys(chunks.get(name)!.modules)).map(id=>id.replace(/^.*\/(src|server)\//,'$1/')));
 return {modules,bytes:[...files].reduce((sum,name)=>sum+chunks.get(name)!.code.length,0),files,lazy:[...files].filter(name=>name!==entry.fileName).flatMap(name=>chunks.get(name)!.dynamicImports)};
}
const PANEL=['src/panel.tsx','src/admin.tsx','src/operator-tools.tsx','src/overlay-studio.tsx','src/desktop-panel.tsx','src/launcher-gui.tsx','src/account-cards.tsx','src/obs-panel.tsx','src/vmix-panel.tsx','src/ops-panel.tsx','src/session.tsx'];
const WEBSITE=['src/site.tsx','src/docs-page.tsx','src/releases-page.tsx','src/showcase.tsx','src/site-flare.tsx'];
const without=(source:string|null,names:string[])=>{const {modules}=download(source);for(const name of names) assert.equal(modules.has(name),false,`${source||'the shared entry'} downloads ${name}`)};

test('the landing page does not download the panel, the owner desk or the docs',()=>{
 without('src/site.tsx',[...PANEL,'src/platform-admin.tsx','src/docs-page.tsx','src/releases-page.tsx']);
});
test('the overlay downloads neither the panel nor the website',()=>{
 without('src/outputs.tsx',[...PANEL,...WEBSITE,'src/platform-admin.tsx']);
 assert.ok(download('src/outputs.tsx').modules.has('src/hud.tsx'));
});
test('the panel does not download the website',()=>without('src/panel.tsx',[...WEBSITE,'src/platform-admin.tsx']));
test('the shared entry holds no page',()=>without(null,[...PANEL,...WEBSITE,'src/outputs.tsx','src/hud.tsx','src/platform-admin.tsx']));
test('the overlay and the panel fetch nothing later, so a host restart cannot break them mid-match',()=>{
 for(const source of ['src/outputs.tsx','src/panel.tsx']) assert.deepEqual(download(source).lazy,[],source);
});
test('the build stays free of a swarm of tiny files',()=>assert.ok(chunks.size<=16,`${chunks.size} script files`));

test('every address maps to the page that can show it',()=>{
 const expected:Record<string,string>={'/obs':'outputs','/obs/':'outputs','/game':'outputs','/radar':'outputs','/':'panel','/panel':'panel','/app/':'panel','/docs':'docs-page','/admin':'platform-admin','/dashboard':'site','/obsolete':'site','/apple':'site','/releases/0.2.0/x':'site'};
 for(const [path,name] of Object.entries(expected)) assert.equal(pageFor(path),name,path);
 for(const route of SITE_ROUTES) assert.equal(pageFor(route),route==='/docs'?'docs-page':'site',route);
 for(const path of ['/releases','/releases/','/releases/v0.2.0','/changelog','/changelogs/','/api/updates/latest','/releases/0.2.0/x','/welcome','/']) assert.equal(pageFor(path)==='releases-page',releaseRouteFor(path)!==null,path);
});
test('index.html starts exactly the downloads the page will ask for',()=>{
 const html=String((result.output.find(file=>file.fileName==='index.html') as Rollup.OutputAsset).source);
 const script=/<script>([\s\S]*?)<\/script>/.exec(html);assert.ok(script);
 assert.ok(script.index<html.indexOf('rel="stylesheet"'),'a script after the stylesheet waits for it');
 for(const [name] of PAGES){
  const path=({outputs:'/obs',panel:'/app','docs-page':'/docs','releases-page':'/releases','platform-admin':'/admin',site:'/welcome'} as const)[name];
  const links:any[]=[];
  new Function('location','document',script[1])({pathname:path},{createElement:()=>({}),head:{appendChild:(link:any)=>links.push(link)}});
  assert.deepEqual(links.map(link=>link.href).sort(),[...download(`src/${name}.tsx`).files].filter(file=>file!==entry.fileName).map(file=>'/'+file).sort(),path);
 }
});

function browser(over:Partial<PageBrowser>={},count=0){
 const log:string[]=[];let attempts=count;
 const fake:PageBrowser={attempts:()=>attempts,setAttempts(value){attempts=value;return true},async wait(ms){log.push('wait '+ms)},async hostAnswers(){log.push('probe');return true},reload(){log.push('reload')},report(){log.push('report')},...over};
 return {fake,log,count:()=>attempts};
}
const fail=async():Promise<string>=>{throw new TypeError('Failed to fetch dynamically imported module')};
const never=()=>assert.fail('must not give up');

test('a page that loads is returned and clears earlier failures',async()=>{
 const b=browser({},2);
 assert.equal(await loadPage(async()=>'page',{unattended:true,onGiveUp:never},b.fake),'page');
 assert.deepEqual([b.log,b.count()],[[],0]);
});
test('an output reloads only once the host answers again',async()=>{
 const answers=[false,false,true];
 const b=browser({async hostAnswers(){return answers.shift()!}});
 assert.equal(await loadPage(fail,{unattended:true,onGiveUp:never},b.fake),null);
 assert.deepEqual(b.log,['report','wait 1000','wait 2000','wait 4000','reload']);
 assert.equal(b.count(),1);
});
test('an output never gives up, slows down, and reports the failure once',async()=>{
 const b=browser({},50);
 await loadPage(fail,{unattended:true,onGiveUp:never},b.fake);
 assert.deepEqual(b.log,['wait 15000','probe','reload']);
 assert.equal(retryDelay(0),1000);assert.equal(retryDelay(99),15000);
});
test('any other page says so after two reloads, and a manual reload starts over',async()=>{
 let told=0;const b=browser({},2);
 await loadPage(fail,{unattended:false,onGiveUp:()=>{told++}},b.fake);
 assert.equal(told,1);assert.equal(b.log.includes('reload'),false);assert.equal(b.count(),0);
});
test('a page that cannot count its reloads does not reload forever',async()=>{
 let told=0;const b=browser({setAttempts:()=>false});
 await loadPage(fail,{unattended:false,onGiveUp:()=>{told++}},b.fake);
 assert.equal(told,1);assert.equal(b.log.includes('reload'),false);
});
test('the session of a connection survives the snapshots that follow it',()=>{
 const session={local:true};
 const first=withSession(null,{revision:1,session}),second=withSession(first,{revision:2});
 assert.deepEqual(second,{revision:2,session});assert.equal(second.session,session,'the same object, so the panel does not apply it twice');
 assert.deepEqual(withSession(second,{revision:3,session:{local:false}}).session,{local:false},'a new connection brings its own');
 assert.deepEqual(withSession(null,{revision:1}),{revision:1});
});
