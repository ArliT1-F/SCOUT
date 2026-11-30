// The desktop shell's remote control (src-tauri/src/main.rs).
//
// The Windows shell draws the transparent overlay over CS2 and hosts the app window. Until now the
// only way to switch the overlay off was a global hotkey (F8) — and when that hotkey could not be
// registered (another program owns F8, or a second copy of the shell was started) the overlay could
// not be switched off at all. Everything the shell does is now driven from here instead:
//
//   * the app (panel) reads and changes the settings with GET/PUT /api/shell, like any other setting;
//   * the shell checks in once a second with POST /api/shell/heartbeat. It reports what it is doing
//     (overlay visible?, CS2 found?, which hotkeys it managed to register) and gets the settings back,
//     so a change in the app reaches the overlay within a second, whatever the hotkeys are doing;
//   * a hotkey press in the shell is reported in that same heartbeat (`overlaySet`), so the app's
//     switch and the hotkey can never disagree for longer than one check-in.
//
// Settings persist in config/shell.json. The shell's own report lives in memory only: it describes a
// running process, and "the shell has not checked in" is exactly what the app should say after a restart.
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {z} from 'zod';

export const SHELL_COMMANDS=['quit','show-app','reload-overlay'] as const;
export type ShellCommand=typeof SHELL_COMMANDS[number];
export interface ShellSettings {
 /** The master switch: off means the overlay is hidden whatever CS2 is doing. */
 overlay:boolean;
 /** Global hotkeys. An empty string means "no hotkey". */
 overlayHotkey:string;
 appHotkey:string;
 quitHotkey:string;
 /** One switch for all three, for a machine where global hotkeys clash with something else. */
 hotkeysEnabled:boolean;
 /** Closing the window hides SCOUT to the system tray (true) or quits it (false). */
 closeToTray:boolean;
 /** The observer radar in a window of its own (the /radar page), and whether it stays on top. */
 radarWindow:boolean;
 radarOnTop:boolean;
 /** Where the radar window was last left, in screen pixels: it opens there again. */
 radarRect:RadarRect|null;
 /** Shortcuts for the radar window and its autozoom; empty by default (nothing is grabbed unasked). */
 radarHotkey:string;
 autozoomHotkey:string;
}
export interface RadarRect {x:number;y:number;width:number;height:number}
export const DEFAULT_SHELL_SETTINGS:ShellSettings={overlay:true,overlayHotkey:'F8',appHotkey:'F9',quitHotkey:'Ctrl+Shift+F8',hotkeysEnabled:true,closeToTray:true,radarWindow:false,radarOnTop:true,radarRect:null,radarHotkey:'',autozoomHotkey:''};
export const HOTKEY_FIELDS=['overlayHotkey','appHotkey','quitHotkey','radarHotkey','autozoomHotkey'] as const;
/** One-shot actions a shortcut asks of the host (rather than of the shell itself). */
export const SHELL_ACTIONS=['toggle-autozoom'] as const;
export type ShellAction=typeof SHELL_ACTIONS[number];
export type HotkeyName='overlay'|'app'|'quit'|'radar'|'autozoom';
export interface HotkeyReport {key:string;ok:boolean;error?:string}
export interface ShellReport {
 version:string;
 overlayVisible:boolean;
 /** What the shell saw of CS2 on its last poll. */
 game:'foreground'|'background'|'minimized'|'none'|'always';
 hotkeys:Partial<Record<HotkeyName,HotkeyReport>>;
 appVisible:boolean;
 licenceBlocked:boolean;
 radarVisible:boolean;
}
export interface ShellView {
 settings:ShellSettings;
 revision:number;
 connected:boolean;
 lastSeenAt:number|null;
 report:ShellReport|null;
}
/** How long after its last check-in the shell still counts as running. It checks in every second. */
export const SHELL_STALE_MS=4000;

const MODIFIERS:Record<string,string>={ctrl:'Ctrl',control:'Ctrl',alt:'Alt',option:'Alt',shift:'Shift',super:'Super',win:'Super',meta:'Super',cmd:'Super',command:'Super',cmdorctrl:'Ctrl',commandorcontrol:'Ctrl'};
const MODIFIER_ORDER=['Ctrl','Alt','Shift','Super'];
const NAMED_KEYS=['Space','Tab','Enter','Backspace','Escape','Insert','Delete','Home','End','PageUp','PageDown','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Pause','ScrollLock','NumLock','PrintScreen','Backquote','Minus','Equal','BracketLeft','BracketRight','Backslash','Semicolon','Quote','Comma','Period','Slash'];
// Keys that are safe to grab system-wide without a modifier: nobody types them into a chat box.
const BARE_OK=new Set(['Insert','Delete','Home','End','PageUp','PageDown','Pause','ScrollLock','PrintScreen']);
const NAMED_BY_LOWER=new Map(NAMED_KEYS.map(key=>[key.toLowerCase(),key]));
for(const [alias,key] of [['esc','Escape'],['del','Delete'],['ins','Insert'],['pgup','PageUp'],['pgdn','PageDown'],['up','ArrowUp'],['down','ArrowDown'],['left','ArrowLeft'],['right','ArrowRight'],['return','Enter'],['`','Backquote'],['-','Minus'],['=','Equal']] as const) NAMED_BY_LOWER.set(alias,key);

/**
 * Normalizes a hotkey to the form the shell's global-shortcut plugin parses ("Ctrl+Shift+F8"), or
 * explains why it cannot be one. Empty means "no hotkey". A plain letter, digit or punctuation key
 * needs a modifier: a global hotkey on a bare "O" would swallow every "o" typed on the machine.
 */
export function normalizeHotkey(input:string):{ok:true;value:string}|{ok:false;error:string} {
 const raw=input.trim();
 if(!raw) return {ok:true,value:''};
 if(raw.length>40) return {ok:false,error:'That shortcut is too long.'};
 const parts=raw.split('+').map(part=>part.trim()).filter(Boolean);
 if(!parts.length) return {ok:false,error:'That is not a shortcut.'};
 const keyPart=parts.pop()!;
 const modifiers=new Set<string>();
 for(const part of parts){
  const modifier=MODIFIERS[part.toLowerCase()];
  if(!modifier) return {ok:false,error:`“${part}” is not a modifier key (use Ctrl, Alt, Shift or Win).`};
  modifiers.add(modifier);
 }
 if(MODIFIERS[keyPart.toLowerCase()]) return {ok:false,error:'A shortcut needs a key besides Ctrl, Alt, Shift or Win.'};
 let key:string|undefined;
 const lower=keyPart.toLowerCase();
 const fkey=/^f([1-9]|1[0-9]|2[0-4])$/.exec(lower);
 if(fkey) key='F'+fkey[1];
 else if(/^(key)?[a-z]$/.test(lower)) key=lower.slice(-1).toUpperCase();
 else if(/^(digit)?[0-9]$/.test(lower)) key=lower.slice(-1);
 else if(/^numpad[0-9]$/.test(lower)) key='Numpad'+lower.slice(-1);
 else key=NAMED_BY_LOWER.get(lower);
 if(!key) return {ok:false,error:`“${keyPart}” is not a key SCOUT can use for a shortcut.`};
 const bareAllowed=key.startsWith('F')&&key.length>1||BARE_OK.has(key)||key.startsWith('Numpad');
 if(!modifiers.size&&!bareAllowed) return {ok:false,error:`${key} on its own would block typing it anywhere on this PC. Add Ctrl, Alt or Shift.`};
 return {ok:true,value:[...MODIFIER_ORDER.filter(modifier=>modifiers.has(modifier)),key].join('+')};
}

const settingsPatchSchema=z.object({
 overlay:z.boolean().optional(),
 overlayHotkey:z.string().max(60).optional(),
 appHotkey:z.string().max(60).optional(),
 quitHotkey:z.string().max(60).optional(),
 hotkeysEnabled:z.boolean().optional(),
 closeToTray:z.boolean().optional(),
 radarWindow:z.boolean().optional(),
 radarOnTop:z.boolean().optional(),
 radarHotkey:z.string().max(60).optional(),
 autozoomHotkey:z.string().max(60).optional(),
}).strict();
const rectSchema=z.object({x:z.number().int().min(-32768).max(32767),y:z.number().int().min(-32768).max(32767),width:z.number().int().min(120).max(16384),height:z.number().int().min(120).max(16384)});
const hotkeyReportSchema=z.object({key:z.string().max(60),ok:z.boolean(),error:z.string().max(300).optional()});
const heartbeatSchema=z.object({
 version:z.string().max(40).catch('unknown'),
 overlayVisible:z.boolean().catch(false),
 game:z.enum(['foreground','background','minimized','none','always']).catch('none'),
 hotkeys:z.object({overlay:hotkeyReportSchema.optional(),app:hotkeyReportSchema.optional(),quit:hotkeyReportSchema.optional(),radar:hotkeyReportSchema.optional(),autozoom:hotkeyReportSchema.optional()}).catch({}),
 radarVisible:z.boolean().catch(false),
 appVisible:z.boolean().catch(true),
 licenceBlocked:z.boolean().catch(false),
 /** A hotkey press since the last check-in: the overlay switch the operator asked for at the keyboard. */
 overlaySet:z.boolean().optional(),
 /** The same for the radar window: a shortcut press, or the window closed with its own ✕. */
 radarWindowSet:z.boolean().optional(),
 /** The radar window moved or was resized. */
 radarRect:rectSchema.optional().catch(undefined),
 /** Shortcut presses that ask the host for something (toggle the radar's autozoom). */
 actions:z.array(z.enum(SHELL_ACTIONS)).max(10).optional().catch(undefined),
});

export class ShellSettingsError extends Error {}

function sanitize(value:unknown):ShellSettings {
 const input=(value&&typeof value==='object'?value:{}) as Record<string,unknown>;
 const hotkey=(field:keyof ShellSettings)=>{
  const candidate=input[field];
  if(typeof candidate!=='string') return DEFAULT_SHELL_SETTINGS[field] as string;
  const normalized=normalizeHotkey(candidate);
  return normalized.ok?normalized.value:DEFAULT_SHELL_SETTINGS[field] as string;
 };
 return {
  overlay:typeof input.overlay==='boolean'?input.overlay:DEFAULT_SHELL_SETTINGS.overlay,
  overlayHotkey:hotkey('overlayHotkey'),
  appHotkey:hotkey('appHotkey'),
  quitHotkey:hotkey('quitHotkey'),
  hotkeysEnabled:typeof input.hotkeysEnabled==='boolean'?input.hotkeysEnabled:DEFAULT_SHELL_SETTINGS.hotkeysEnabled,
  closeToTray:typeof input.closeToTray==='boolean'?input.closeToTray:DEFAULT_SHELL_SETTINGS.closeToTray,
  radarWindow:typeof input.radarWindow==='boolean'?input.radarWindow:DEFAULT_SHELL_SETTINGS.radarWindow,
  radarOnTop:typeof input.radarOnTop==='boolean'?input.radarOnTop:DEFAULT_SHELL_SETTINGS.radarOnTop,
  radarRect:rectSchema.safeParse(input.radarRect).success?rectSchema.parse(input.radarRect):null,
  radarHotkey:hotkey('radarHotkey'),
  autozoomHotkey:hotkey('autozoomHotkey'),
 };
}

export class ShellControl {
 private settings:ShellSettings={...DEFAULT_SHELL_SETTINGS};
 private revision=1;
 private report:ShellReport|null=null;
 private lastSeenAt:number|null=null;
 private commands:ShellCommand[]=[];
 /** A verified update installer for the shell to run (server/updates.ts), delivered once. */
 private installer:string|null=null;
 constructor(private file=path.join('config','shell.json'),private now:()=>number=Date.now){}

 async load(){
  try{this.settings=sanitize(JSON.parse(await readFile(this.file,'utf8')))}
  catch(error:any){if(error?.code!=='ENOENT') console.warn(`[shell] ${this.file} could not be read (${error?.message}); using the default desktop settings`)}
  return this;
 }
 private async save(){
  await mkdir(path.dirname(this.file),{recursive:true});
  const temporary=this.file+'.tmp';
  await writeFile(temporary,JSON.stringify(this.settings,null,1)+'\n');
  await rename(temporary,this.file);
 }
 get current():ShellSettings {return {...this.settings}}
 connected(at=this.now()){return this.lastSeenAt!==null&&at-this.lastSeenAt<SHELL_STALE_MS}
 view(at=this.now()):ShellView {
  return {settings:this.current,revision:this.revision,connected:this.connected(at),lastSeenAt:this.lastSeenAt,report:this.report};
 }

 /** A change from the app. Hotkeys are normalized; two actions on one shortcut are refused. */
 async update(patch:unknown):Promise<ShellView> {
  const parsed=settingsPatchSchema.safeParse(patch);
  if(!parsed.success) throw new ShellSettingsError('Those desktop settings are not valid.');
  const next={...this.settings};
  if(parsed.data.overlay!==undefined) next.overlay=parsed.data.overlay;
  if(parsed.data.hotkeysEnabled!==undefined) next.hotkeysEnabled=parsed.data.hotkeysEnabled;
  if(parsed.data.closeToTray!==undefined) next.closeToTray=parsed.data.closeToTray;
  if(parsed.data.radarWindow!==undefined) next.radarWindow=parsed.data.radarWindow;
  if(parsed.data.radarOnTop!==undefined) next.radarOnTop=parsed.data.radarOnTop;
  for(const field of HOTKEY_FIELDS){
   const value=parsed.data[field];
   if(value===undefined) continue;
   const normalized=normalizeHotkey(value);
   if(!normalized.ok) throw new ShellSettingsError(normalized.error);
   next[field]=normalized.value;
  }
  const used=HOTKEY_FIELDS.map(field=>next[field]).filter(Boolean).map(key=>key.toLowerCase());
  if(new Set(used).size!==used.length) throw new ShellSettingsError('Each shortcut can do only one thing. Pick a different key for one of them.');
  this.settings=next;
  this.revision++;
  await this.save();
  return this.view();
 }

 /** A one-shot instruction for the shell, delivered with its next check-in. */
 queue(command:ShellCommand){if(!this.commands.includes(command)) this.commands.push(command)}
 /** Asks the desktop app to run this (already verified) installer silently and quit. */
 queueInstall(file:string){this.installer=file}

 /**
  * The shell's check-in. Returns the reply body and whether anything the app shows has changed
  * (the caller then pushes a snapshot to the panels instead of waiting for the next tick).
  */
 async heartbeat(body:unknown):Promise<{reply:string;changed:boolean;actions:ShellAction[]}> {
  const parsed=heartbeatSchema.safeParse(body??{});
  const data=parsed.success?parsed.data:heartbeatSchema.parse({});
  const wasConnected=this.connected();
  let changed=!wasConnected;
  if(data.overlaySet!==undefined&&data.overlaySet!==this.settings.overlay){
   this.settings={...this.settings,overlay:data.overlaySet};
   this.revision++;
   changed=true;
   await this.save().catch(error=>console.warn(`[shell] could not save the overlay switch: ${error?.message}`));
  }
  if(data.radarWindowSet!==undefined&&data.radarWindowSet!==this.settings.radarWindow){
   this.settings={...this.settings,radarWindow:data.radarWindowSet};
   this.revision++;
   changed=true;
   await this.save().catch(error=>console.warn(`[shell] could not save the radar window switch: ${error?.message}`));
  }
  // Where the operator left the radar window. Not a revision: the shell already has it there.
  if(data.radarRect&&JSON.stringify(data.radarRect)!==JSON.stringify(this.settings.radarRect)){
   this.settings={...this.settings,radarRect:data.radarRect};
   await this.save().catch(error=>console.warn(`[shell] could not save the radar window position: ${error?.message}`));
  }
  const {overlaySet:_ignored,radarWindowSet:_radar,radarRect:_rect,actions,...report}=data;
  if(JSON.stringify(report)!==JSON.stringify(this.report)) changed=true;
  this.report=report;
  this.lastSeenAt=this.now();
  const commands=this.commands.splice(0);
  const installer=this.installer;this.installer=null;
  return {reply:shellReply(this.settings,this.revision,commands,installer),changed,actions:actions||[]};
 }
}

/**
 * The reply the shell parses (scout-shell-core's `remote` module): one `key=value` per line, so the
 * shell needs no JSON parser for it. Hotkeys are blank when they are switched off.
 */
export function shellReply(settings:ShellSettings,revision:number,commands:ShellCommand[]=[],installer:string|null=null):string {
 const key=(value:string)=>settings.hotkeysEnabled?value:'';
 return [
  `revision=${revision}`,
  `overlay=${settings.overlay?1:0}`,
  `overlay_hotkey=${key(settings.overlayHotkey)}`,
  `app_hotkey=${key(settings.appHotkey)}`,
  `quit_hotkey=${key(settings.quitHotkey)}`,
  `close_to_tray=${settings.closeToTray?1:0}`,
  `radar_window=${settings.radarWindow?1:0}`,
  `radar_on_top=${settings.radarOnTop?1:0}`,
  `radar_hotkey=${key(settings.radarHotkey)}`,
  `autozoom_hotkey=${key(settings.autozoomHotkey)}`,
  ...(settings.radarRect?[`radar_rect=${settings.radarRect.x},${settings.radarRect.y},${settings.radarRect.width},${settings.radarRect.height}`]:[]),
  ...commands.map(command=>`command=${command}`),
  // A path is one line: a newline in it would be a second key, so it is refused rather than sent.
  ...(installer&&!/[\r\n]/.test(installer)?[`update_installer=${installer}`,'command=install-update']:[]),
 ].join('\n')+'\n';
}
