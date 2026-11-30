// Renders the Stream Deck plugin's icons (streamdeck/com.scoutcs2.broadcast.sdPlugin/imgs) from the
// SVGs below with the Chromium that Playwright drives. Run it after changing a glyph:
//   node scripts/streamdeck-icons.mjs
// Key images are 72 px (and @2x 144 px), action-list icons 20/40 px, the category icon 28/56 px and
// the plugin icon 256/512 px — the sizes the Stream Deck SDK asks for.
import {createRequire} from 'node:module';
// Playwright is a dev tool here, not a dependency: it is resolved like require() would (NODE_PATH included).
const {chromium}=createRequire(import.meta.url)('playwright');
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const OUT='streamdeck/com.scoutcs2.broadcast.sdPlugin/imgs';
const MARK='<path d="M78 22 H61 M47 22 H34 L24 32 V40 L34 50 H66 L76 60 V68 L66 78 H53 M39 78 H22" fill="none" stroke="currentColor" stroke-width="14" stroke-linejoin="miter"/>';
const GLYPHS={
 scene:'<rect x="18" y="26" width="64" height="42" rx="4" fill="none" stroke="currentColor" stroke-width="6"/><path d="M44 37 L60 47 L44 57 Z" fill="currentColor"/><path d="M38 78 H62" stroke="currentColor" stroke-width="6"/>',
 toggle:'<rect x="16" y="34" width="68" height="32" rx="16" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="66" cy="50" r="10" fill="currentColor"/>',
 overlay:'<rect x="16" y="22" width="54" height="40" rx="3" fill="none" stroke="currentColor" stroke-width="6"/><rect x="30" y="38" width="54" height="40" rx="3" fill="currentColor" opacity=".9"/>',
 radar:'<circle cx="50" cy="50" r="32" fill="none" stroke="currentColor" stroke-width="6"/><circle cx="50" cy="50" r="16" fill="none" stroke="currentColor" stroke-width="4" opacity=".7"/><path d="M50 14 V86 M14 50 H86" stroke="currentColor" stroke-width="3" opacity=".6"/><circle cx="62" cy="38" r="7" fill="currentColor"/>',
 break:'<circle cx="50" cy="52" r="30" fill="none" stroke="currentColor" stroke-width="6"/><path d="M50 34 V52 L62 60" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/><path d="M40 14 H60" stroke="currentColor" stroke-width="6"/>',
 control:'<path d="M50 14 L80 26 V48 C80 68 66 80 50 86 C34 80 20 68 20 48 V26 Z" fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round"/><path d="M37 50 L46 59 L64 41" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>',
};
const svg=(inner,{color,background=null,scale=1})=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" style="color:${color}">${background?`<rect width="100" height="100" fill="${background}"/>`:''}<g transform="translate(${50-50*scale} ${50-50*scale}) scale(${scale})">${inner}</g></svg>`;
const browser=await chromium.launch();
const page=await browser.newPage();
async function render(file,markup,size){
 await page.setViewportSize({width:size,height:size});
 await page.setContent(`<html><body style="margin:0;background:transparent">${markup.replace('<svg ',`<svg width="${size}" height="${size}" `)}</body></html>`);
 await page.screenshot({path:file,omitBackground:true,clip:{x:0,y:0,width:size,height:size}});
}
await mkdir(path.join(OUT,'actions'),{recursive:true});
for(const [name,glyph] of Object.entries(GLYPHS)){
 // Key images: dark key, grey glyph when off, SCOUT pink when on. Room at the bottom for the title.
 const off=svg(glyph,{color:'#8b8494',background:'#15111b',scale:.62});
 const on=svg(glyph,{color:'#f0a9e2',background:'#3a1834',scale:.62});
 for(const [state,markup] of [['off',off],['on',on]]){
  await render(path.join(OUT,'actions',`${name}-${state}.png`),markup,72);
  await render(path.join(OUT,'actions',`${name}-${state}@2x.png`),markup,144);
 }
 // The action list icon: a light glyph on transparent, as the SDK recommends.
 const list=svg(glyph,{color:'#ffffff'});
 await render(path.join(OUT,'actions',`${name}.png`),list,20);
 await render(path.join(OUT,'actions',`${name}@2x.png`),list,40);
}
await render(path.join(OUT,'category.png'),svg(MARK,{color:'#ffffff'}),28);
await render(path.join(OUT,'category@2x.png'),svg(MARK,{color:'#ffffff'}),56);
await render(path.join(OUT,'plugin.png'),svg(MARK,{color:'#f0a9e2',background:'#120e18',scale:.7}),256);
await render(path.join(OUT,'plugin@2x.png'),svg(MARK,{color:'#f0a9e2',background:'#120e18',scale:.7}),512);
await browser.close();
console.log('Stream Deck icons written to',OUT);
