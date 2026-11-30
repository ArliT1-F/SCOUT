import {buildPreflight,type CheckState} from '../server/preflight';
import type {GsiDiagnostics,MatchState} from '../server/state';
import type {ResolvedSides} from '../server/sides';
import type {RadarsConfig} from '../server/radars';
import type {ObsStatus} from '../server/obs-config';
import type {ScoutConfig} from '../server/config';
import type {OverlayConfig} from '../server/overlay';

// The go-live checklist: everything an operator does before a match, in order, as a guided walk.
// Each step either checks itself from what SCOUT can see (the readiness checks in server/preflight.ts,
// the match config, the OBS / vMix / desktop-app connections, the scene on air) or waits for the
// operator's tick, and each points at the section where it is done.

export type StepStatus='done'|'todo'|'attention';
export interface ChecklistStep {
 id:string;phase:'Before the event'|'Connect'|'Going live';
 title:string;how:string;
 /** auto: SCOUT ticks it; manual: the operator does. */
 kind:'auto'|'manual';
 status:StepStatus;detail?:string;
 /** The panel section where it is done. */
 section:string;
 optional?:boolean;
}
export interface ChecklistInput {
 hostConnected:boolean;lastSeen:number;now:number;gsi?:GsiDiagnostics;state?:MatchState;sides?:ResolvedSides;
 radars?:RadarsConfig;obs?:ObsStatus;vmixConnected?:boolean;config?:ScoutConfig;overlay?:OverlayConfig;
 desktopConnected?:boolean;scene?:string;leaseMine?:boolean;canControl?:boolean;
 /** The operator's own ticks, by step id. */
 ticks:Record<string,boolean>;
}
const fromCheck=(state:CheckState|undefined):StepStatus=>state==='ready'||state==='skipped'?'done':state==='blocked'?'todo':'attention';

export function buildChecklist(input:ChecklistInput):ChecklistStep[] {
 const preflight=buildPreflight(input);
 const check=(id:string)=>preflight.checks.find(item=>item.id===id);
 const teams=(input.config?.teams||[]) as Array<{name?:string;players?:unknown[]}>;
 const teamsReady=teams.length>=2&&teams.slice(0,2).every(team=>String(team.name||'').trim()&&(team.players||[]).length>0);
 const config=input.config as (ScoutConfig&{event?:{name?:string};maps?:unknown[]})|undefined;
 const matchReady=!!config?.event?.name?.trim()&&(config?.maps||[]).length>0;
 const manual=(id:string)=>input.ticks[id]?'done' as const:'todo' as const;
 const outputConnected=input.obs?.state==='connected'||!!input.vmixConnected;
 return [
  {id:'teams',phase:'Before the event',title:'Enter both teams and their players',how:'Names, tags, colours and logos, and five players each. Add SteamIDs so names match even when a player renames in game.',kind:'auto',status:teamsReady?'done':'todo',detail:teamsReady?undefined:'Two teams with a name and at least one player are needed.',section:'Teams & players'},
  {id:'match',phase:'Before the event',title:'Set the event, the format and the maps',how:'Event name and stage, best of 1/3/5, and the map series with who picked what. start.gg can fill this in for you.',kind:'auto',status:matchReady?'done':'todo',section:'Match setup'},
  {id:'design',phase:'Before the event',title:'Choose the HUD design and colours',how:'Overlay Studio → Theme & Style: pick Classic, Arena or Compact, then a colour preset. Preview it on the Overview.',kind:'manual',status:manual('design'),section:'Overlay Studio'},
  {id:'radar',phase:'Before the event',title:'Check the radar for this map',how:'The nine competitive maps are calibrated already. For Nuke and Vertigo, add a lower-floor image if you have one.',kind:'auto',status:fromCheck(check('radar')?.state),detail:check('radar')?.detail,section:'Map radars'},
  {id:'cs2',phase:'Connect',title:'Connect CS2',how:'Press Connect CS2 once on this PC, then restart CS2 fully. The CS2 feed card turns green when packets arrive.',kind:'auto',status:fromCheck(check('gsi')?.state),detail:check('gsi')?.detail,section:'Overview'},
  {id:'observer',phase:'Connect',title:'Join the match as an observer',how:'In CS2, spectate the match (GOTV or an observer slot). Playing instead of spectating sends no player list.',kind:'auto',status:fromCheck(check('observer')?.state),detail:check('observer')?.detail,section:'Setup guide'},
  {id:'output',phase:'Connect',title:'Add the overlay to OBS or vMix',how:'OBS: Browser source, 1920×1080, the /obs address, "Shutdown source when not visible" off. vMix: a Browser input with the same address. Connecting SCOUT to OBS or vMix ticks this by itself.',kind:outputConnected?'auto':'manual',status:outputConnected?'done':manual('output'),section:'Broadcast scenes'},
  {id:'desktop',phase:'Connect',title:'Desktop overlay over CS2 (optional)',how:'Only if the overlay should also show on the observer’s own screen: run the SCOUT app; switch it in Desktop app.',kind:'auto',status:input.desktopConnected?'done':input.ticks.desktop?'done':'todo',optional:true,section:'Desktop app'},
  {id:'sides',phase:'Going live',title:'Check which team is CT and which is T',how:'The scoreboard follows the teams as they swap sides. If a team is on the wrong side, use Swap team sides in Quick controls.',kind:'auto',status:fromCheck(check('sides')?.state),detail:check('sides')?.detail,section:'Overview'},
  {id:'preview',phase:'Going live',title:'Look at the real stream output',how:'In OBS (or vMix) preview: the HUD sits over the game, nothing is black, nothing is cut off, the font is crisp.',kind:'manual',status:manual('preview'),section:'Setup guide'},
  {id:'control',phase:'Going live',title:'Take control of the broadcast',how:'Overview → Take control. Only one producer drives scenes at a time; a Stream Deck with a Producer token can drive too.',kind:'auto',status:input.leaseMine||!input.canControl?'done':'todo',optional:!input.canControl,section:'Overview'},
  {id:'live',phase:'Going live',title:'Put Live game on air',how:'Start on Live game; switch to Matchup, Map series or Break when the stream needs them.',kind:'auto',status:input.scene==='live'?'done':'todo',section:'Broadcast scenes'},
 ];
}
export function checklistProgress(steps:ChecklistStep[]){
 const counted=steps.filter(step=>!step.optional);
 const done=counted.filter(step=>step.status==='done').length;
 return {done,total:counted.length,complete:done===counted.length};
}
