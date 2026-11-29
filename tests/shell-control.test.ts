import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ShellControl,ShellSettingsError,normalizeHotkey,shellReply,DEFAULT_SHELL_SETTINGS,SHELL_STALE_MS} from '../server/shell';

// The desktop shell's remote control (server/shell.ts): what the app's overlay switch and shortcut
// fields store, and what the shell receives on each check-in.
async function withControl(run:(control:ShellControl,file:string,clock:{now:number})=>Promise<void>){
 const dir=await mkdtemp(path.join(tmpdir(),'scout-shell-'));
 const clock={now:1_000_000};
 try{await run(await new ShellControl(path.join(dir,'shell.json'),()=>clock.now).load(),path.join(dir,'shell.json'),clock)}
 finally{await rm(dir,{recursive:true,force:true})}
}

test('hotkeys are normalized to the form the shell registers', () => {
 assert.deepEqual(normalizeHotkey('f8'),{ok:true,value:'F8'});
 assert.deepEqual(normalizeHotkey(' shift + ctrl + f8 '),{ok:true,value:'Ctrl+Shift+F8'});
 assert.deepEqual(normalizeHotkey('Control+Alt+o'),{ok:true,value:'Ctrl+Alt+O'});
 assert.deepEqual(normalizeHotkey('Win+KeyH'),{ok:true,value:'Super+H'});
 assert.deepEqual(normalizeHotkey('pgup'),{ok:true,value:'PageUp'});
 assert.deepEqual(normalizeHotkey(''),{ok:true,value:''});
});

test('a hotkey that would swallow typing, or is not a key, is refused', () => {
 for(const bad of ['O','5','Space','Ctrl','Ctrl+Shift','Hyper+F8','Ctrl+F25','Ctrl+ä']){
  assert.equal(normalizeHotkey(bad).ok,false,bad);
 }
});

test('defaults: overlay on, F8 / F9 / Ctrl+Shift+F8', async () => withControl(async control => {
 assert.deepEqual(control.current,DEFAULT_SHELL_SETTINGS);
 const view=control.view();
 assert.equal(view.connected,false);
 assert.equal(view.report,null);
}));

test('the app switches the overlay off and the change is saved and reaches the shell', async () => withControl(async (control,file) => {
 const before=control.view().revision;
 const view=await control.update({overlay:false});
 assert.equal(view.settings.overlay,false);
 assert.ok(view.revision>before);
 assert.equal(JSON.parse(await readFile(file,'utf8')).overlay,false);
 const {reply}=await control.heartbeat({version:'0.1.0'});
 assert.match(reply,/^overlay=0$/m);
 assert.match(reply,new RegExp(`^revision=${view.revision}$`,'m'));
 // And it survives a restart of the host.
 const reloaded=await new ShellControl(file).load();
 assert.equal(reloaded.current.overlay,false);
}));

test('a hotkey press reported by the shell becomes the setting the app shows', async () => withControl(async control => {
 const {reply,changed}=await control.heartbeat({version:'0.1.0',overlaySet:false});
 assert.equal(changed,true);
 assert.equal(control.current.overlay,false);
 assert.match(reply,/^overlay=0$/m);
}));

test('one shortcut cannot do two things, and a bad shortcut changes nothing', async () => withControl(async control => {
 await assert.rejects(control.update({appHotkey:'F8'}),ShellSettingsError);
 await assert.rejects(control.update({overlayHotkey:'Q'}),ShellSettingsError);
 await assert.rejects(control.update({overlay:'yes'}),ShellSettingsError);
 assert.deepEqual(control.current,DEFAULT_SHELL_SETTINGS);
 const view=await control.update({overlayHotkey:'ctrl+f10',appHotkey:''});
 assert.equal(view.settings.overlayHotkey,'Ctrl+F10');
 assert.equal(view.settings.appHotkey,'');
}));

test('switching hotkeys off sends blank hotkeys but keeps the chosen keys', async () => withControl(async control => {
 await control.update({hotkeysEnabled:false});
 const {reply}=await control.heartbeat({});
 assert.match(reply,/^overlay_hotkey=$/m);
 assert.match(reply,/^quit_hotkey=$/m);
 assert.equal(control.current.overlayHotkey,'F8');
}));

test('commands are delivered once, and the shell counts as gone after it stops checking in', async () => withControl(async (control,_file,clock) => {
 control.queue('quit');control.queue('quit');control.queue('show-app');
 const first=await control.heartbeat({version:'1',hotkeys:{overlay:{key:'F8',ok:false,error:'already registered'}}});
 assert.deepEqual(first.reply.match(/^command=.*$/gm),['command=quit','command=show-app']);
 assert.equal((await control.heartbeat({version:'1'})).reply.includes('command='),false);
 assert.equal(control.view().connected,true);
 clock.now+=SHELL_STALE_MS+1;
 assert.equal(control.view().connected,false);
}));

test('a malformed check-in is still a check-in, with safe defaults', async () => withControl(async control => {
 const {reply}=await control.heartbeat({game:'banana',hotkeys:'nope',overlayVisible:'yes'});
 assert.match(reply,/^overlay=1$/m);
 const report=control.view().report!;
 assert.equal(report.game,'none');
 assert.equal(report.overlayVisible,false);
}));

test('the reply is plain key=value lines the shell can parse without JSON', () => {
 assert.equal(shellReply(DEFAULT_SHELL_SETTINGS,7),'revision=7\noverlay=1\noverlay_hotkey=F8\napp_hotkey=F9\nquit_hotkey=Ctrl+Shift+F8\nclose_to_tray=1\n');
});

test('closing the window hides to the tray unless the app says quit', async () => withControl(async control => {
 assert.equal(control.current.closeToTray,true);
 await control.update({closeToTray:false});
 assert.match((await control.heartbeat({})).reply,/^close_to_tray=0$/m);
}));
