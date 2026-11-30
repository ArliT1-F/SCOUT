// Generates the website's "armory": original SCOUT weapon finishes, painted inside original weapon
// silhouettes, rendered to public/art/armory/*.webp (via PNG from Playwright's Chromium, then Pillow).
//   node scripts/generate-armory.mjs
// Nothing here is traced from or copies a game asset: the silhouettes are simple geometric shapes drawn
// for this file, and the finishes are procedural patterns in the *style* of popular skin families
// (fades, tiger stripes, carbon, holo, camo). Deterministic: a seeded random keeps every run identical.
import {createRequire} from 'node:module';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
const {chromium}=createRequire(import.meta.url)('playwright');
const OUT='public/art/armory';

// ---- Silhouettes (viewBox 0 0 400 140, muzzle to the right) ----
const WEAPONS={
 rifle:'M8 62 L70 50 L76 50 L80 46 L250 42 L262 50 L300 50 L300 54 L384 54 L384 60 L300 60 L300 66 L214 68 L206 70 L210 76 L214 112 L190 118 L184 84 L178 72 L142 72 L136 102 L114 100 L120 72 L80 72 L76 74 L24 90 L10 84 Z M330 48 L336 48 L336 54 L330 54 Z',
 pistol:'M110 40 L312 40 L318 46 L318 60 L250 60 L250 70 L214 72 L206 84 L196 84 L192 72 L186 72 L176 126 L130 126 L146 70 L120 68 L110 62 Z M196 72 L206 72 L202 82 L198 82 Z',
 sniper:'M6 64 L82 54 L90 52 L242 50 L250 56 L394 56 L394 61 L250 61 L246 68 L170 70 L168 76 L156 104 L138 102 L146 74 L96 74 L44 96 L12 92 Z M112 30 L236 30 L246 37 L236 44 L112 44 L102 37 Z M140 44 L148 44 L148 50 L140 50 Z M200 44 L208 44 L208 50 L200 50 Z',
 smg:'M30 60 L100 52 L104 48 L270 46 L280 52 L330 52 L330 58 L366 58 L366 64 L330 64 L330 66 L248 68 L240 70 L232 110 L210 110 L214 72 L170 72 L166 104 L146 102 L152 72 L104 72 L100 70 L40 82 L30 78 Z',
 knife:'M40 68 C70 62 120 60 150 60 L158 50 L168 50 L170 60 C240 56 320 42 392 52 C360 66 320 82 268 86 C230 88 196 84 170 80 L168 90 L158 90 L150 80 C120 82 70 86 44 84 Z M60 70 L140 68 L140 76 L60 78 Z',
};
// ---- Seeded random ----
function rng(seed){let s=seed>>>0;return ()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296}}
// ---- Finishes: an SVG <defs> fragment and the fill to use ----
const FINISHES={
 'neon-rider':{name:'Neon Rider',rarity:'covert',build:()=>{
  let lines='';const r=rng(7);for(let i=0;i<26;i++){const x=r()*460-40;lines+=`<path d="M${x} 150 L${x+70} -10" stroke="${i%3?'#ff4fd8':'#3ef2ff'}" stroke-width="${1+r()*5}" opacity="${.35+r()*.5}"/>`}
  return `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1b0f2e"/><stop offset=".55" stop-color="#4a1060"/><stop offset="1" stop-color="#0c3b52"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/>${lines}</g>`}},
 'tiger-bloom':{name:'Tiger Bloom',rarity:'classified',build:()=>{
  let stripes='';const r=rng(11);for(let i=0;i<20;i++){const x=i*21+r()*8;const w=4+r()*7;stripes+=`<path d="M${x} -5 C${x+18} 30 ${x-14} 70 ${x+10} 145 L${x+10+w} 145 C${x-6+w} 70 ${x+24+w} 30 ${x+w} -5 Z" fill="#1a0a16"/>`}
  return `<linearGradient id="g" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ff7ac8"/><stop offset=".5" stop-color="#e2489c"/><stop offset="1" stop-color="#ff9bd0"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/>${stripes}</g>`}},
 'sunset-fade':{name:'Sunset Fade',rarity:'classified',build:()=>`<linearGradient id="g" x1="0" y1="0" x2="1" y2=".35"><stop offset="0" stop-color="#ffd25e"/><stop offset=".35" stop-color="#ff6fae"/><stop offset=".7" stop-color="#9a4dff"/><stop offset="1" stop-color="#3a2aa8"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/></g>`},
 'carbon-rose':{name:'Carbon Rose',rarity:'restricted',build:()=>`<pattern id="weave" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#141217"/><rect width="4" height="4" fill="#2a262f"/><rect x="4" y="4" width="4" height="4" fill="#2a262f"/><path d="M0 4 L4 0 M4 8 L8 4" stroke="#3a3540" stroke-width="1"/></pattern><linearGradient id="rose" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#e6a189" stop-opacity="0"/><stop offset=".7" stop-color="#e6a189" stop-opacity="0"/><stop offset="1" stop-color="#f0b49c" stop-opacity=".95"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#weave)"/><rect width="400" height="140" fill="url(#rose)"/></g>`},
 'holo-prism':{name:'Holo Prism',rarity:'covert',build:()=>{
  let shards='';const r=rng(23);for(let i=0;i<40;i++){const x=r()*400,y=r()*140,s=10+r()*40;shards+=`<path d="M${x} ${y} L${x+s} ${y+s*.3} L${x+s*.4} ${y+s}Z" fill="#fff" opacity="${r()*.25}"/>`}
  return `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cf7ff"/><stop offset=".25" stop-color="#b48cff"/><stop offset=".5" stop-color="#ff8be0"/><stop offset=".75" stop-color="#ffe082"/><stop offset="1" stop-color="#8affc1"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/>${shards}</g>`}},
 'grid-camo':{name:'Grid Camo',rarity:'milspec',build:()=>{
  const colors=['#2b2f36','#454b55','#6b7280','#a9b0ba','#c6347f'];let cells='';const r=rng(31);
  for(let x=0;x<400;x+=10) for(let y=0;y<140;y+=10){const c=r();cells+=`<rect x="${x}" y="${y}" width="10" height="10" fill="${colors[c<.02?4:Math.floor(c*4)]}"/>`}
  return `<g id="paint">${cells}</g>`}},
 'gold-leaf':{name:'Gold Leaf',rarity:'restricted',build:()=>{
  let swirls='';const r=rng(41);for(let i=0;i<14;i++){const x=r()*400,y=r()*140,s=8+r()*16;swirls+=`<path d="M${x} ${y} c${s} -${s} ${2*s} ${s} ${s} ${2*s} s-${2*s} 0 -${s} -${s}" fill="none" stroke="#7a5512" stroke-width="1.4" opacity=".7"/>`}
  return `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff2b0"/><stop offset=".45" stop-color="#e2b045"/><stop offset=".55" stop-color="#b9842a"/><stop offset="1" stop-color="#f0cc6a"/></linearGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/>${swirls}</g>`}},
 'ember':{name:'Ember',rarity:'covert',build:()=>{
  let cracks='';const r=rng(53);for(let i=0;i<34;i++){let x=r()*400,y=r()*140,d=`M${x} ${y}`;for(let k=0;k<6;k++){x+=r()*30-12;y+=r()*24-12;d+=` L${x} ${y}`}cracks+=`<path d="${d}" fill="none" stroke="#ff8a1f" stroke-width="${1+r()*2.2}" filter="url(#glow)"/>`}
  return `<filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter><radialGradient id="g" cx=".6" cy=".5" r=".8"><stop offset="0" stop-color="#6a2109"/><stop offset=".6" stop-color="#2a0d06"/><stop offset="1" stop-color="#140806"/></radialGradient><g id="paint"><rect width="400" height="140" fill="url(#g)"/>${cracks}</g>`}},
};
// Which weapon wears which finish on the site.
export const ARMORY=[
 ['rifle','neon-rider'],['sniper','holo-prism'],['pistol','sunset-fade'],['knife','tiger-bloom'],
 ['smg','grid-camo'],['rifle','ember'],['pistol','gold-leaf'],['sniper','carbon-rose'],['knife','holo-prism'],['smg','sunset-fade'],
];
const svgFor=(weapon,finish)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 140" width="800" height="280">
 <defs>${FINISHES[finish].build()}
  <clipPath id="shape"><path d="${WEAPONS[weapon]}"/></clipPath>
  <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".38"/><stop offset=".45" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".35"/></linearGradient>
  <filter id="shadow" x="-10%" y="-30%" width="120%" height="160%"><feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000" flood-opacity=".55"/></filter>
 </defs>
 <g filter="url(#shadow)">
  <g clip-path="url(#shape)"><use href="#paint"/><rect width="400" height="140" fill="url(#sheen)"/></g>
  <path d="${WEAPONS[weapon]}" fill="none" stroke="#000" stroke-opacity=".55" stroke-width="1.2" stroke-linejoin="round"/>
 </g>
</svg>`;

const browser=await chromium.launch();
const page=await browser.newPage({viewport:{width:800,height:280}});
await mkdir(OUT,{recursive:true});
const manifest=[];
for(const [weapon,finish] of ARMORY){
 const file=`${weapon}-${finish}`;
 await page.setContent(`<html><body style="margin:0;background:transparent">${svgFor(weapon,finish)}</body></html>`);
 const png=path.join(OUT,file+'.png');
 await page.screenshot({path:png,omitBackground:true,clip:{x:0,y:0,width:800,height:280}});
 execFileSync('python3',['-c',`from PIL import Image;Image.open('${png}').save('${path.join(OUT,file+'.webp')}','WEBP',quality=88,method=6)`]);
 await rm(png);
 manifest.push({file:file+'.webp',weapon,finish:FINISHES[finish].name,rarity:FINISHES[finish].rarity});
}
await writeFile(path.join(OUT,'armory.json'),JSON.stringify(manifest,null,1)+'\n');
await browser.close();
console.log(`${manifest.length} finishes written to ${OUT}`);
