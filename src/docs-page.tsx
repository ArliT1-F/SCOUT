import React, {useEffect, useState} from 'react';
import {BookOpen, Check, Copy} from 'lucide-react';
import {SiteNav, SiteFooter, PAGE_META, useDocumentMeta} from './site';

// scoutcs2.xyz/docs — how to operate SCOUT, start to finish. Every screenshot in public/docs/ is the
// real app, captured with a simulated match (see the scripts in docs/ and the README). Sections are
// plain data so the table of contents and the page cannot disagree.

// Panel screenshots are captured at twice the pixel density (sharp on high-DPI screens) and shown at
// their real size; the on-air shots (hud-*, radar-window, stream-deck-keys) are 1x and fill the column.
const ONE_X=new Set(['hud-classic.jpg','hud-arena.jpg','hud-compact.jpg','radar-window.jpg','stream-deck-keys.jpg']);
// Display size (CSS pixels) of each screenshot: half the pixels for the 2x ones. Regenerate when
// the screenshots are recaptured.
const SIZE:Record<string,[number,number]>={"checklist.jpg":[1146,1118],"cs2-feed.jpg":[1146,276],"dashboard.jpg":[1440,900],"desktop-app.jpg":[1146,1277],"hud-arena.jpg":[1600,900],"hud-classic.jpg":[1600,900],"hud-compact.jpg":[1600,900],"hud-designs.jpg":[1144,284],"match-setup.jpg":[1440,900],"obs-card.jpg":[1146,925],"operators.jpg":[1440,900],"overlay-studio.jpg":[1440,1000],"overview.jpg":[1440,900],"quick-controls.jpg":[280,921],"radar-settings.jpg":[1144,289],"radar-window.jpg":[640,640],"scenes.jpg":[1146,584],"stream-deck-keys.jpg":[900,310],"teams.jpg":[1440,900],"vmix-card.jpg":[1146,889]};
function Shot({src,alt,caption,wide=false}:{src:string;alt:string;caption?:string;wide?:boolean}){
 const url=`/docs/${src}`;
 return <figure className={'docs-shot'+(wide?' wide':'')+(ONE_X.has(src)?' fill':'')}>
  <a href={url} target="_blank" rel="noreferrer"><img src={url} width={SIZE[src]?.[0]} height={SIZE[src]?.[1]} alt={alt} loading="lazy" decoding="async"/></a>
  {caption&&<figcaption>{caption}</figcaption>}
 </figure>;
}
function Code({children,label}:{children:string;label?:string}){
 const [copied,setCopied]=useState(false);
 return <div className="docs-code">
  {label&&<span className="docs-code-label">{label}</span>}
  <button type="button" onClick={()=>navigator.clipboard?.writeText(children).then(()=>{setCopied(true);setTimeout(()=>setCopied(false),1200)}).catch(()=>{})} aria-label="Copy">{copied?<Check size={13}/>:<Copy size={13}/>}</button>
  <pre><code>{children}</code></pre>
 </div>;
}
function Steps({children}:{children:React.ReactNode}){return <ol className="docs-steps">{children}</ol>}
function Tip({children,tone='tip'}:{children:React.ReactNode;tone?:'tip'|'warn'}){return <p className={'docs-tip '+tone}><b>{tone==='warn'?'Heads up':'Tip'}</b>{children}</p>}

interface Section {id:string;title:string;group:string;body:React.ReactNode}
const SECTIONS:Section[]=[
 {id:'quick-start',group:'Start here',title:'Your first broadcast in ten minutes',body:<>
  <p className="docs-lead">The whole path, once. Each step links to its own section below with the details.</p>
  <Steps>
   <li><b>Install SCOUT</b> on the PC that runs CS2 as the observer, and press the <b>SCOUT</b> icon. One window opens on the Dashboard. <a href="#install">Install</a></li>
   <li><b>Sign in</b> with your approved account and <b>link this installation</b> (Dashboard → Launcher link → Start a link, then Approve).</li>
   <li><b>Connect CS2</b>: press <b>Connect CS2</b> on the Dashboard, then fully restart CS2. <a href="#connect-cs2">Connect CS2</a></li>
   <li><b>Add the overlay to OBS</b>: a Browser source, 1920 × 1080, at <code>http://127.0.0.1:8080/obs</code>. <a href="#obs">OBS and vMix</a></li>
   <li><b>Enter the match</b>: teams and players, event name, best-of and maps, or import it all from start.gg. <a href="#match-setup">Match setup</a></li>
   <li>Open <b>Go-live checklist</b> and work down it until it says <i>Ready to go live</i>. <a href="#checklist">Checklist</a></li>
  </Steps>
  <Shot src="checklist.jpg" alt="The go-live checklist with steps checked by SCOUT and steps to tick" caption="The Go-live checklist ticks off what SCOUT can see by itself and points you at the rest." wide/>
 </>},
 {id:'install',group:'Start here',title:'Install and start SCOUT',body:<>
  <Steps>
   <li>Download <code>SCOUT-Setup-x.y.z.exe</code> from <a href="/download">Download</a> (your account must be approved).</li>
   <li>Run it. Windows may say the publisher is unknown: <i>More info → Run anyway</i>. Keep the suggested port (8080) unless something else uses it.</li>
   <li>Leave <b>Start SCOUT now</b> ticked. The SCOUT window opens on the <b>Dashboard</b>; every other part of SCOUT is in the sidebar of that same window.</li>
  </Steps>
  <Shot src="dashboard.jpg" alt="The SCOUT dashboard" caption="The Dashboard: account, CS2 connection, tournaments, launcher link and the OBS address." wide/>
  <h3>Closing, the tray and quitting</h3>
  <p>Closing the window keeps SCOUT running in the <b>system tray</b> (the SCOUT icon by the clock; on Windows 11 it may be under the <b>^</b>). Click it to open the window; right-click for <b>Overlay over CS2</b>, <b>Radar window</b> and <b>Quit SCOUT</b>. Quitting stops the overlay and the OBS source. Pressing the SCOUT icon while it runs brings the window forward instead of starting a second copy.</p>
  <Tip>Updating: SCOUT tells you when a new version is out (Desktop app → Updates). <b>Download &amp; verify</b>, then <b>Install &amp; restart</b>: about a minute, and your port, tokens and data stay as they are.</Tip>
 </>},
 {id:'connect-cs2',group:'Start here',title:'Connect CS2',body:<>
  <p>SCOUT reads CS2's own <b>Game State Integration</b> feed: CS2 sends the match state to SCOUT on this PC. Nothing reads or touches the game's memory.</p>
  <Steps>
   <li>Press <b>Connect CS2</b> (Dashboard or Overview). SCOUT writes its small connection file into CS2's <code>game\csgo\cfg</code> folder, with this PC's private token.</li>
   <li><b>Fully restart CS2</b> — CS2 only reads the file when it starts.</li>
   <li>Join the match as an <b>observer</b> (GOTV or an observer slot). Playing instead of spectating sends no player list, so rosters and the radar stay empty.</li>
   <li>The <b>CS2 feed</b> card turns green: <i>RECEIVING</i>.</li>
  </Steps>
  <Shot src="cs2-feed.jpg" alt="The CS2 feed card" caption="If packets are rejected, the counters say why: a token mismatch, an old cfg, or CS2 playing instead of spectating."/>
  <Tip>CS2 must run in <b>Fullscreen Windowed</b> for the desktop overlay to sit on top of it. For OBS capture it does not matter.</Tip>
 </>},
 {id:'obs',group:'Start here',title:'Add the overlay to OBS or vMix',body:<>
  <h3>OBS Studio</h3>
  <Steps>
   <li>Add <b>Game Capture</b> for <code>cs2.exe</code>.</li>
   <li>Above it, add <b>Sources → + → Browser</b> with these settings:</li>
  </Steps>
  <Code label="OBS Browser source">{`URL:     http://127.0.0.1:8080/obs
Width:   1920
Height:  1080
Shutdown source when not visible:  OFF
Custom CSS:                        (leave empty)`}</Code>
  <p>OBS on another PC? Use this PC's address instead of 127.0.0.1 — the Dashboard shows it. The overlay page needs no password.</p>
  <h3>Let SCOUT switch OBS scenes</h3>
  <p>Optional: <b>Broadcast scenes → OBS Studio</b>. Turn on OBS's WebSocket server (Tools → WebSocket Server Settings), map each SCOUT scene to an OBS scene, and putting a scene on air in SCOUT switches OBS too. <b>Refresh overlay in OBS</b> reloads the browser source.</p>
  <Shot src="obs-card.jpg" alt="The OBS Studio card" caption="Each SCOUT scene can switch OBS to a scene of yours; Test tries it right away."/>
  <h3>vMix</h3>
  <p>Add a <b>Browser</b> input with the same <code>/obs</code> address. Then <b>Broadcast scenes → vMix</b>: turn on vMix's Web Controller (Settings → Web Controller, port 8088), map SCOUT scenes to vMix inputs, and pick <i>Cut</i>, <i>Fade</i> or <i>Merge</i> with a duration.</p>
  <Shot src="vmix-card.jpg" alt="The vMix card" caption="vMix inputs are picked by title, number or key; Refresh overlay reloads the browser input."/>
  <Tip>A password on the OBS WebSocket or the vMix Web Controller goes in SCOUT's settings file (<code>%APPDATA%\SCOUT\.env</code>: <code>OBS_WS_PASSWORD</code>, <code>VMIX_USER</code>, <code>VMIX_PASSWORD</code>), never in the panel.</Tip>
 </>},
 {id:'match-setup',group:'Every match',title:'Set up the match',body:<>
  <p><b>Teams &amp; players</b>: team names, tags, colours and logos, and the players. Add each player's <b>SteamID</b> so the overlay shows the right name even when a player renames in game, and an <b>alias</b> to show something else on air.</p>
  <Shot src="teams.jpg" alt="Teams and players" caption="Rosters with photos, aliases, roles and SteamIDs."/>
  <p><b>Match setup</b>: the event and stage, best of 1, 3 or 5, the maps with who picked what, and MR / overtime. Press <b>Save configuration</b> to send it to every output.</p>
  <Shot src="match-setup.jpg" alt="Match setup" caption="Paste a start.gg event link to fill in teams, rosters, logos and the bracket."/>
  <Tip>From start.gg: paste the event link under <b>Import from start.gg</b>, press <b>Load event</b>, then <b>Use this match</b>. Nothing goes on air until you save.</Tip>
 </>},
 {id:'running',group:'Every match',title:'Run the broadcast',body:<>
  <p>The <b>Overview</b> is the broadcast desk: the live preview, Quick controls, the scenes and the current series.</p>
  <Shot src="overview.jpg" alt="The Overview" caption="The preview shows the real overlay: switch it between the demo feed and the live GSI feed." wide/>
  <h3>Scenes</h3>
  <p>One click puts a scene on air: <b>Live game</b> during play, and full-screen graphics for the moments between — <b>Matchup</b>, <b>Lineups</b>, <b>Map series</b>, <b>Tournament tree</b>, <b>Winner</b>, <b>Break</b> (with a countdown), <b>Round recap</b> and <b>Player stats</b>.</p>
  <Shot src="scenes.jpg" alt="Broadcast scenes" caption="The scene on air is marked ACTIVE."/>
  <h3>Quick controls</h3>
  <p>Switch HUD parts on and off while live: radar, killfeed, player lower third, economy, win probability, round history and highlight callouts — plus technical pause and <b>Swap team sides</b>. The <b>Observer call</b> says who to watch: someone defusing, planting, or the last player alive, with their observer slot.</p>
  <Shot src="quick-controls.jpg" alt="Quick controls" caption="Press the slot number in CS2 to follow the Observer call."/>
  <Tip>Only one producer drives scenes at a time. <b>Take control</b> on the Overview; it renews with every action and is released after 45 seconds of nothing.</Tip>
 </>},
 {id:'checklist',group:'Every match',title:'The go-live checklist',body:<>
  <p><b>Go-live checklist</b> walks the whole match setup in three phases — <i>Before the event</i>, <i>Connect</i>, <i>Going live</i>. Steps SCOUT can see (teams, maps, radar, CS2 feed, observer, sides, OBS or vMix, control, Live on air) tick themselves; the rest you tick. <b>Take me there</b> opens the right section, and <b>Start over</b> clears your ticks for the next match.</p>
 </>},
 {id:'hud-designs',group:'Look and feel',title:'HUD designs and Overlay Studio',body:<>
  <p>Three designs, one click apart in <b>Overlay Studio → Theme &amp; Style → HUD design</b>. Colours, fonts and every layer you placed by hand carry over.</p>
  <div className="docs-gallery">
   <Shot src="hud-classic.jpg" alt="Classic HUD" caption="Classic — rosters down the sides, full-width scoreboard."/>
   <Shot src="hud-arena.jpg" alt="Arena HUD" caption="Arena — compact scoreboard, player cards along the bottom."/>
   <Shot src="hud-compact.jpg" alt="Compact HUD" caption="Compact — everything smaller, the most game on screen."/>
  </div>
  <Shot src="hud-designs.jpg" alt="The HUD design picker" caption="Pick a design, then a colour preset — or set every colour, font and corner yourself."/>
  <p>In <b>Layers</b>, every part of the HUD can be moved, resized, hidden, shown only on certain scenes, or added: text, images, shapes and clocks of your own.</p>
  <Shot src="overlay-studio.jpg" alt="Overlay Studio" wide/>
 </>},
 {id:'radar',group:'Look and feel',title:'The radar',body:<>
  <p>The radar shows every player with their slot number, who is flashed, shooting, taking damage or carrying the bomb, where players died, smokes and fires, and — on Nuke and Vertigo — the lower floor as its own panel. <b>Advisories</b> in the corner say who to watch.</p>
  <div className="docs-gallery two">
   <Shot src="radar-window.jpg" alt="The standalone radar" caption="/radar — the radar on its own, any size."/>
   <Shot src="radar-settings.jpg" alt="Radar display settings" caption="Map radars → Radar display."/>
  </div>
  <p>Its look is set under <b>Map radars → Radar display</b>: background (theme, any colour, or transparent), autozoom, a height indicator, slot numbers, split floors and buy zones. Each map can have a lower-floor image and a buy-zone overlay.</p>
  <Code label="The radar as an OBS browser source">{`http://127.0.0.1:8080/radar?bg=transparent`}</Code>
  <p>For the observer's own screen, <b>Desktop app → Radar window</b> (or the tray menu) opens it in an always-on-top window that remembers where you put it.</p>
 </>},
 {id:'insights',group:'Look and feel',title:'Win probability, economy, round history and callouts',body:<>
  <ul className="docs-list">
   <li><b>Win probability</b> — a live estimate from who is alive, their health and gear, the bomb and the clock. A plant with too little time left to defuse reads 98% for the T side.</li>
   <li><b>Economy</b> — each team's money, what they bought this round (eco, force, full) and what they can afford next round if they win or lose, with the loss bonus.</li>
   <li><b>Round history</b> — every round of the map and how it ended: elimination, bomb, defuse or time.</li>
   <li><b>Highlight callouts</b> — triple kills, quad kills, aces and clutches (1vN), shown for a few seconds on every output at once.</li>
  </ul>
  <p>All four are off until you switch them on in Quick controls, and each is a layer you can move in Overlay Studio.</p>
 </>},
 {id:'top-skin',group:'Look and feel',title:'Most valuable skin',body:<>
  <p>An optional layer that shows the priciest weapon skin anyone in the match has held, who holds it, and an estimated price. It is not in the layer stack until you add it: <b>Overlay Studio → Layers → Add layer → Most valuable skin</b>.</p>
  <ul className="docs-list">
   <li><b>Where the skins come from</b> — CS2 reports the skin on every weapon a player carries, so SCOUT sees knives and guns as players buy and pick them up, warmup included.</li>
   <li><b>Where the prices come from</b> — the Steam Community Market, looked up only twice per map: when the match goes live and when the second half starts. Each lookup asks for the skins seen since the last one, knives first. Prices are kept for 12 hours, so the same knife next match costs no lookup.</li>
   <li><b>How exact it is</b> — CS2 does not report wear, float, StatTrak, stickers or gloves, so the price is the skin's typical market value across its wears, not that exact item's. The layer says “Est.” for that reason.</li>
  </ul>
  <p>The layer stays empty until the first skin is priced. The host needs to reach <code>steamcommunity.com</code>; if Steam rate-limits or cannot be reached, SCOUT keeps the prices it already has and tries again at the next lookup.</p>
 </>},
 {id:'desktop-app',group:'Tools',title:'The desktop app',body:<>
  <p>The SCOUT app can also draw the overlay <b>over CS2 on the observer's own screen</b> — handy without OBS, or for the observer to see what viewers see. Everything about it is in <b>Desktop app</b>:</p>
  <Shot src="desktop-app.jpg" alt="The Desktop app section" caption="The overlay switch, keyboard shortcuts, the radar window, updates and error reports." wide/>
  <ul className="docs-list">
   <li><b>Overlay ON/OFF</b> — also at the top of every page. It shows why the overlay is hidden: switched off, CS2 not running, or CS2 not in front.</li>
   <li><b>Keyboard shortcuts</b> — F8 overlay, F9 hide/show the window, Ctrl+Shift+F8 quit by default; press <b>Change</b> and the new keys. A key another program owns shows <i>Not available</i>.</li>
   <li><b>Updates</b> — check, download &amp; verify, install &amp; restart.</li>
   <li><b>Error reports</b> — off by default. When on, errors (never tokens, names, e-mail or IP addresses, or match data) go to the SCOUT team so they get fixed.</li>
  </ul>
 </>},
 {id:'stream-deck',group:'Tools',title:'Stream Deck and Companion',body:<>
  <p>The <b>SCOUT Stream Deck plugin</b> puts the broadcast on keys: a scene on air (lit while it is), any HUD switch, the desktop overlay, the radar window, a break timer with the countdown on the key, and taking control.</p>
  <Shot src="stream-deck-keys.jpg" alt="SCOUT Stream Deck keys, off and on" caption="Keys light up for what is on air."/>
  <Steps>
   <li>In SCOUT, <b>Operators &amp; audit → issue a token</b> with the <b>Producer</b> role. Copy it — it is shown once.</li>
   <li>Double-click <code>com.scoutcs2.broadcast.streamDeckPlugin</code> on the Stream Deck computer.</li>
   <li>Drag a SCOUT key onto the deck, paste the SCOUT address and the token, press <b>Test connection</b>.</li>
  </Steps>
  <Tip tone="warn">Never use the owner token on a Stream Deck or in Companion: issue a Producer token. It can be revoked at any time.</Tip>
  <h3>Companion and other tools</h3>
  <p>The same two requests work from Bitfocus Companion (Generic HTTP), scripts or anything that can send HTTP:</p>
  <Code label="Put the Break scene on air">{`curl -X POST http://127.0.0.1:8080/api/remote/action \\
  -H "X-Scout-Token: <producer token>" \\
  -H "Content-Type: application/json" \\
  -d '{"action":"scene:break"}'`}</Code>
  <Code label="Actions">{`scene:<live|matchup|lineups|veto|bracket|winner|break|recap|stats>
toggle:<radar|killfeed|lowerThird|economy|winProbability|roundHistory|callouts|techPause|swapped>
desktop:overlay     desktop:radar
break.start  {"minutes":5}       break.stop`}</Code>
 </>},
 {id:'operators',group:'Tools',title:'Operators, roles and remote control',body:<>
  <p>Give each person their own token in <b>Operators &amp; audit</b>, with only what they need:</p>
  <table className="docs-table"><thead><tr><th>Role</th><th>Can</th></tr></thead><tbody>
   <tr><td><b>Owner</b></td><td>Everything, including issuing and revoking tokens.</td></tr>
   <tr><td><b>Producer</b></td><td>Scenes and live controls, the match and teams. Stream Deck and Companion.</td></tr>
   <tr><td><b>Designer</b></td><td>Overlay Studio, radars, event packages — no live control.</td></tr>
   <tr><td><b>Viewer</b></td><td>Look only: talent, clients, observers.</td></tr>
  </tbody></table>
  <Shot src="operators.jpg" alt="Operators and audit" caption="Every change is in the audit log: who, what, when." wide/>
  <p>On another device (a phone, a second PC), open the link the host printed with the token, or <code>/?remote=1</code> for the touch remote.</p>
 </>},
 {id:'reference',group:'Reference',title:'Addresses and settings',body:<>
  <table className="docs-table"><thead><tr><th>Address</th><th>What it is</th></tr></thead><tbody>
   <tr><td><code>/app</code></td><td>The SCOUT app, on its Dashboard.</td></tr>
   <tr><td><code>/</code></td><td>The control panel (same app, Overview).</td></tr>
   <tr><td><code>/obs</code></td><td>The overlay for OBS / vMix, transparent, 1920 × 1080.</td></tr>
   <tr><td><code>/game</code></td><td>The same overlay for the desktop app.</td></tr>
   <tr><td><code>/radar</code></td><td>The radar alone. <code>?bg=transparent</code>, <code>?zoom=1</code>.</td></tr>
   <tr><td><code>/?remote=1</code></td><td>The touch remote for a phone or tablet.</td></tr>
  </tbody></table>
  <p>Settings without a menu live in <code>%APPDATA%\SCOUT\.env</code> (copy <code>.env.example</code>):</p>
  <Code label=".env">{`GSI_TOKEN=...            # set by Connect CS2
SCOUT_PANEL_TOKEN=...    # the owner token
OBS_WS_PASSWORD=...      # if the OBS WebSocket has one
VMIX_USER=... VMIX_PASSWORD=...   # if the vMix Web Controller has one
SCOUT_REMOTE=off         # refuse remote panel sessions
SCOUT_UPDATES=off        # never check for updates`}</Code>
 </>},
 {id:'troubleshooting',group:'Reference',title:'Troubleshooting',body:<>
  <dl className="docs-faq">
   <dt>The CS2 feed says WAITING</dt><dd>Press Connect CS2, then restart CS2 completely. Check you are spectating, not playing.</dd>
   <dt>Packets are TOKEN-REJECTED</dt><dd>An old connection file uses another token. Connect CS2 again (it switches old files off), restart CS2. The Host log names the file.</dd>
   <dt>The overlay covers the game with black</dt><dd>The OBS source must point at <code>/obs</code> (not <code>/</code>), with Custom CSS empty and the scene on Live game. <code>/obs?checker=1</code> in a browser proves it is transparent.</dd>
   <dt>The desktop overlay does not show over CS2</dt><dd>CS2 must be in Fullscreen Windowed and in front. Desktop app says why it is hidden.</dd>
   <dt>A shortcut does nothing</dt><dd>Another program owns that key: Desktop app shows <i>Not available</i>. Pick another key, or use the Overlay switch.</dd>
   <dt>Names on the HUD are wrong</dt><dd>Add the players' SteamIDs in Teams &amp; players, and an alias for the name you want on air.</dd>
   <dt>Something else</dt><dd>Host log (Overview) says what SCOUT is doing. Send <code>%APPDATA%\SCOUT\scout-host.log</code> with a sentence about what happened.</dd>
  </dl>
 </>},
];

export function DocsPage(){
 useDocumentMeta(PAGE_META['/docs']);
 const [active,setActive]=useState(SECTIONS[0].id);
 useEffect(()=>{
  if(typeof IntersectionObserver==='undefined') return;
  const observer=new IntersectionObserver(entries=>{const visible=entries.filter(entry=>entry.isIntersecting).sort((a,b)=>a.boundingClientRect.top-b.boundingClientRect.top)[0];if(visible) setActive(visible.target.id)},{rootMargin:'-20% 0px -70% 0px'});
  for(const section of SECTIONS){const node=document.getElementById(section.id);if(node) observer.observe(node)}
  return ()=>observer.disconnect();
 },[]);
 const groups=[...new Set(SECTIONS.map(section=>section.group))];
 return <div className="site landing site-inner docs-site">
  <SiteNav account={null} section="Docs"/>
  <main className="docs-main">
   <aside className="docs-toc" aria-label="Contents">
    <div className="docs-toc-title"><BookOpen size={15}/>SCOUT docs</div>
    {groups.map(group=><div key={group} className="docs-toc-group"><span>{group}</span>
     {SECTIONS.filter(section=>section.group===group).map(section=><a key={section.id} href={`#${section.id}`} className={active===section.id?'active':''}>{section.title}</a>)}
    </div>)}
   </aside>
   <article className="docs-article">
    <header className="docs-hero">
     <span className="site-section-eyebrow">DOCUMENTATION</span>
     <h1>Run a CS2 broadcast with SCOUT</h1>
     <p>From installing SCOUT to putting a clutch on screen: walkthroughs with real screenshots, examples you can copy, and what to do when something is not right.</p>
    </header>
    {SECTIONS.map(section=><section id={section.id} key={section.id} className="docs-section">
     <span className="docs-group">{section.group}</span>
     <h2><a href={`#${section.id}`}>{section.title}</a></h2>
     {section.body}
    </section>)}
   </article>
  </main>
  <SiteFooter/>
 </div>;
}
export const DOCS_SECTION_IDS=SECTIONS.map(section=>section.id);
