// Recaptures the screenshots in public/docs/ from a running host (npm run host, port 8090) fed with a
// simulated match. Usage: node scripts/capture-docs.cjs public/docs — then update SIZE in src/docs-page.tsx.
const {chromium}=require('playwright');
const out=process.argv[2],base='http://127.0.0.1:8090';
(async()=>{const b=await chromium.launch();const errs=[];
 const shot=async(name,locator,page)=>{if(locator) await page.waitForSelector(locator.split(' >> ')[0],{timeout:20000});await (locator?page.locator(locator).first():page).screenshot({path:`${out}/${name}.jpg`,type:'jpeg',quality:72});console.log('ok',name)};
 const panel=async(hash,w=1440,h=900)=>{const p=await b.newPage({viewport:{width:w,height:h},deviceScaleFactor:2});p.on('pageerror',e=>errs.push(hash+': '+e.message));await p.goto(base+'/'+hash);await p.waitForTimeout(2600);return p};
 let p=await panel('app');await shot('dashboard',null,p);await p.close();
 p=await panel('#overview');await p.waitForSelector('.preview-panel .text-button',{timeout:20000});await p.click('.preview-panel .text-button');await p.waitForTimeout(1500);await shot('overview',null,p);await shot('quick-controls','.quick-controls',p);await shot('cs2-feed','.feed-panel',p);await p.close();
 p=await panel('#go-live-checklist',1440,1300);await shot('checklist','.checklist-panel',p);await p.close();
 p=await panel('#match-setup');await shot('match-setup',null,p);await p.close();
 p=await panel('#teams-players');await shot('teams',null,p);await p.close();
 p=await panel('#broadcast-scenes',1440,1000);await shot('scenes','.scene-section',p);await p.waitForSelector('.vmix-panel');await shot('obs-card','section.obs-panel >> nth=0',p);await shot('vmix-card','.vmix-panel',p);await p.close();
 p=await panel('#overlay-studio',1440,1000);await p.waitForSelector('button[role=tab]',{timeout:20000});await p.click('button[role=tab]:has-text("THEME")');await p.waitForTimeout(700);await shot('hud-designs','.hud-layout-grid',p);await shot('overlay-studio',null,p);await p.close();
 p=await panel('#map-radars',1440,1000);await shot('radar-settings','.radar-display',p);await p.close();
 p=await panel('#desktop-app',1440,1500);await shot('desktop-app','.desktop-panel',p);await p.close();
 p=await panel('#operators-audit');await shot('operators',null,p);await p.close();
 // On-air shots: the real /obs page over a map picture, as OBS would composite it.
 for(const layout of ['classic','arena','compact']){
  const current=await (await fetch(base+'/api/overlay')).json();
  await fetch(base+'/api/overlay',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...current,theme:{...current.theme,layout}})});
  const s=await b.newPage({viewport:{width:1600,height:900}});
  await s.goto(base+'/obs');await s.waitForTimeout(1500);
  await s.evaluate(src=>{const img=document.createElement('img');img.src=src;img.style.cssText='position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:-1;filter:saturate(.9) brightness(.85)';document.body.prepend(img)},base+'/thumbs/site/de_nuke.jpg');
  await s.waitForTimeout(3200);await shot(`hud-${layout}`,null,s);await s.close();
  if(layout==='compact') await fetch(base+'/api/overlay',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({...current,theme:{...current.theme,layout:'classic'}})});
 }
 const r=await b.newPage({viewport:{width:640,height:640}});await r.goto(base+'/radar');await r.waitForTimeout(2500);await shot('radar-window',null,r);await r.close();
 console.log(errs.join('\n'));await b.close()})();
