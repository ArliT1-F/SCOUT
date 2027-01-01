import {defineConfig,type Plugin} from 'vite';
import {PAGES} from './src/routes';
// The entry (src/main.tsx) picks the page and then asks for its code, which would cost every visitor
// one extra round trip. This writes a few lines into index.html that start that download while the
// entry is still on its way. It is only a head start: without it the entry loads the page all the same.
function pagePreload():Plugin{
 return {name:'scout-page-preload',apply:'build',transformIndexHtml:{order:'post',handler(html,{bundle}){
  const chunks=Object.values(bundle||{}).filter(file=>file.type==='chunk');
  const files:string[]=[];
  const needs=(name:string,found=new Set<string>()):Set<string>=>{
   const chunk=chunks.find(item=>item.fileName===name);
   if(chunk&&!chunk.isEntry&&!found.has(name)){found.add(name);chunk.imports.forEach(item=>needs(item,found))}
   return found;
  };
  const index=(name:string)=>{const at=files.indexOf(name);return at<0?files.push(name)-1:at};
  const pages=PAGES.map(([page,address])=>{
   const chunk=chunks.find(item=>item.facadeModuleId?.endsWith(`/src/${page}.tsx`));
   if(!chunk) throw Error(`src/${page}.tsx is not a download of its own; src/main.tsx must import() it`);
   return `[${address},${JSON.stringify([...needs(chunk.fileName)].map(index))}]`;
  });
  const script=`<script>(function(f,p){for(var i=0;i<p.length;i++)if(p[i][0].test(location.pathname)){p[i][1].forEach(function(n){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href='/'+f[n];document.head.appendChild(l)});break}})(${JSON.stringify(files)},[${pages.join(',')}])</script>\n`;
  // Before the stylesheet: a script after it would wait for the stylesheet to arrive.
  const at=html.search(/<script type="module"|<link rel="stylesheet"/);
  if(at<0) throw Error('index.html has no entry script to start ahead of');
  return html.slice(0,at)+script+html.slice(at);
 }}};
}
export default defineConfig({plugins:[pagePreload()]});
