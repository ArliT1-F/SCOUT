//! The shell's check-in with the SCOUT host (`POST /api/shell/heartbeat`, see `server/shell.ts`).
//!
//! The overlay used to be controlled by a global hotkey alone, so when F8 could not be registered (another
//! program owned it, or a second copy of the shell was running) there was no way to switch the overlay off.
//! Now the app owns the switches: once a second the shell reports what it is doing and receives the settings
//! back. Hotkeys are a convenience on top, and the app shows whether each one was actually registered.
//!
//! Both directions are handled here, without Tauri or a socket, so they are tested on any platform:
//!
//! * [`Reply::parse`] reads the host's answer: one `key=value` per line. Unknown keys are ignored (a newer
//!   host may add some) and a reply that is not one at all yields `None`, which leaves everything as it was;
//! * [`Report::to_json`] writes the check-in body, escaping every string it did not choose itself.

use crate::geometry::Rect;

/// What the host wants, as of `revision`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub revision: u64,
    pub overlay: bool,
    pub overlay_hotkey: String,
    pub app_hotkey: String,
    pub quit_hotkey: String,
    /// Closing the app window hides SCOUT to the system tray (true) or quits it. A host that does not send it
    /// (an older one) leaves the tray behaviour on: closing must never silently strand an invisible process.
    pub close_to_tray: bool,
    /// The observer radar in a window of its own, whether it stays on top, and where it was last left.
    pub radar_window: bool,
    pub radar_on_top: bool,
    pub radar_rect: Option<Rect>,
    pub radar_hotkey: String,
    pub autozoom_hotkey: String,
    /// The installer the host downloaded and verified, sent with `Command::InstallUpdate`.
    pub update_installer: Option<String>,
    pub commands: Vec<Command>,
}

/// A one-shot instruction from the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Command {
    /// Leave SCOUT: the app's "Quit SCOUT" button.
    Quit,
    /// Bring the app window to the front.
    ShowApp,
    /// Load the overlay page again (after a design change that did not arrive, or a host restart).
    ReloadOverlay,
    /// Run the verified update installer in `Reply::update_installer` silently, and quit.
    InstallUpdate,
}

impl Reply {
    pub fn parse(body: &str) -> Option<Reply> {
        let mut revision = None;
        let mut overlay = None;
        let mut reply = Reply {
            revision: 0,
            overlay: true,
            overlay_hotkey: String::new(),
            app_hotkey: String::new(),
            quit_hotkey: String::new(),
            close_to_tray: true,
            radar_window: false,
            radar_on_top: true,
            radar_rect: None,
            radar_hotkey: String::new(),
            autozoom_hotkey: String::new(),
            update_installer: None,
            commands: Vec::new(),
        };
        for line in body.lines() {
            let Some((key, value)) = line.split_once('=') else { continue };
            let value = value.trim();
            match key.trim() {
                "revision" => revision = value.parse::<u64>().ok(),
                "overlay" => overlay = crate::config::parse_bool(value),
                "overlay_hotkey" => reply.overlay_hotkey = hotkey(value),
                "app_hotkey" => reply.app_hotkey = hotkey(value),
                "quit_hotkey" => reply.quit_hotkey = hotkey(value),
                "close_to_tray" => reply.close_to_tray = crate::config::parse_bool(value).unwrap_or(true),
                "radar_window" => reply.radar_window = crate::config::parse_bool(value).unwrap_or(false),
                "radar_on_top" => reply.radar_on_top = crate::config::parse_bool(value).unwrap_or(true),
                "radar_rect" => reply.radar_rect = parse_window_rect(value),
                "radar_hotkey" => reply.radar_hotkey = hotkey(value),
                "autozoom_hotkey" => reply.autozoom_hotkey = hotkey(value),
                "update_installer" => reply.update_installer = (!value.is_empty()).then(|| value.to_string()),
                "command" => {
                    let command = match value {
                        "quit" => Some(Command::Quit),
                        "show-app" => Some(Command::ShowApp),
                        "reload-overlay" => Some(Command::ReloadOverlay),
                        "install-update" => Some(Command::InstallUpdate),
                        _ => None,
                    };
                    if let Some(command) = command {
                        if !reply.commands.contains(&command) {
                            reply.commands.push(command);
                        }
                    }
                }
                _ => {}
            }
        }
        // Both are required: without them this is not a reply from a SCOUT host (an HTML error page, a proxy).
        reply.revision = revision?;
        reply.overlay = overlay?;
        Some(reply)
    }

    /// The hotkeys, in the order the shell registers them.
    pub fn hotkeys(&self) -> [(Hotkey, &str); 5] {
        [
            (Hotkey::Overlay, &self.overlay_hotkey),
            (Hotkey::App, &self.app_hotkey),
            (Hotkey::Quit, &self.quit_hotkey),
            (Hotkey::Radar, &self.radar_hotkey),
            (Hotkey::Autozoom, &self.autozoom_hotkey),
        ]
    }
}

/// A hotkey the host sent that the shell's own validation does not accept is treated as "none" rather than
/// handed to the plugin: the app shows it as not registered.
/// `x,y,width,height` of a window the operator placed: any position (a second monitor can be left of or above
/// the first), but a size a radar can be drawn in.
fn parse_window_rect(value: &str) -> Option<Rect> {
    let parts: Vec<&str> = value.split(',').map(str::trim).collect();
    if parts.len() != 4 {
        return None;
    }
    let rect = Rect::new(parts[0].parse().ok()?, parts[1].parse().ok()?, parts[2].parse().ok()?, parts[3].parse().ok()?);
    (rect.width >= 120 && rect.height >= 120 && rect.x > -30_000 && rect.y > -30_000).then_some(rect)
}

fn hotkey(value: &str) -> String {
    crate::config::validate_hotkey(value).unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Hotkey {
    Overlay,
    App,
    Quit,
    /// Show / hide the radar window.
    Radar,
    /// Autozoom on / off (a radar setting the host owns, so it travels as an action).
    Autozoom,
}

impl Hotkey {
    pub fn name(self) -> &'static str {
        match self {
            Hotkey::Overlay => "overlay",
            Hotkey::App => "app",
            Hotkey::Quit => "quit",
            Hotkey::Radar => "radar",
            Hotkey::Autozoom => "autozoom",
        }
    }
}

/// Whether a hotkey is registered, and if not, why.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct HotkeyState {
    pub key: String,
    pub ok: bool,
    pub error: Option<String>,
}

/// What the shell tells the host on each check-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub version: String,
    pub overlay_visible: bool,
    /// `foreground`, `background`, `minimized`, `none` or `always`.
    pub game: &'static str,
    pub app_visible: bool,
    pub licence_blocked: bool,
    pub hotkeys: Vec<(Hotkey, HotkeyState)>,
    /// A hotkey press since the last check-in that the host has not acknowledged yet.
    pub overlay_set: Option<bool>,
    pub radar_visible: bool,
    /// The radar window switched with its shortcut or closed with its own ✕, not acknowledged yet.
    pub radar_window_set: Option<bool>,
    /// The radar window's place, when it moved since the last check-in.
    pub radar_rect: Option<Rect>,
    /// Shortcut presses that ask the host for something, e.g. `toggle-autozoom`.
    pub actions: Vec<&'static str>,
}

impl Report {
    pub fn to_json(&self) -> String {
        let mut hotkeys = Vec::new();
        for (which, state) in &self.hotkeys {
            let error = match &state.error {
                Some(error) => format!(",\"error\":{}", json_string(error)),
                None => String::new(),
            };
            hotkeys.push(format!("\"{}\":{{\"key\":{},\"ok\":{}{error}}}", which.name(), json_string(&state.key), state.ok));
        }
        let mut extra = String::new();
        if let Some(value) = self.overlay_set {
            extra.push_str(&format!(",\"overlaySet\":{value}"));
        }
        if let Some(value) = self.radar_window_set {
            extra.push_str(&format!(",\"radarWindowSet\":{value}"));
        }
        if let Some(rect) = self.radar_rect {
            extra.push_str(&format!(",\"radarRect\":{{\"x\":{},\"y\":{},\"width\":{},\"height\":{}}}", rect.x, rect.y, rect.width, rect.height));
        }
        if !self.actions.is_empty() {
            let actions: Vec<String> = self.actions.iter().map(|action| json_string(action)).collect();
            extra.push_str(&format!(",\"actions\":[{}]", actions.join(",")));
        }
        format!(
            "{{\"version\":{},\"overlayVisible\":{},\"game\":{},\"appVisible\":{},\"licenceBlocked\":{},\"radarVisible\":{},\"hotkeys\":{{{}}}{extra}}}",
            json_string(&self.version),
            self.overlay_visible,
            json_string(self.game),
            self.app_visible,
            self.licence_blocked,
            self.radar_visible,
            hotkeys.join(",")
        )
    }
}

/// A JSON string literal. Error messages come from the OS and the plugin, so nothing is assumed about them.
pub fn json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The overlay switch as the shell holds it: the host's value, plus a hotkey press that has not been
/// acknowledged yet. A press wins until a reply that was sent *after* it arrives, so a check-in that was
/// already on its way when the key was pressed cannot undo the press.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverlaySwitch {
    enabled: bool,
    /// Incremented on every press.
    presses: u64,
    /// The press count included in the last check-in that the host answered.
    acknowledged: u64,
    revision: Option<u64>,
}

impl Default for OverlaySwitch {
    fn default() -> Self {
        Self::new(true)
    }
}

impl OverlaySwitch {
    /// The same logic serves any switch that both the app and the shell can flip (the radar window too).
    pub fn new(enabled: bool) -> Self {
        Self { enabled, presses: 0, acknowledged: 0, revision: None }
    }

    /// A local change to a given value (the radar window closed with its ✕): a press, if it changes anything.
    pub fn set(&mut self, enabled: bool) -> bool {
        if enabled == self.enabled {
            return false;
        }
        self.toggle();
        true
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// The hotkey: flip at once, locally, and tell the host on the next check-in.
    pub fn toggle(&mut self) -> bool {
        self.enabled = !self.enabled;
        self.presses += 1;
        self.enabled
    }

    /// What to send: the press count at send time, and the value to report if a press is unacknowledged.
    pub fn outgoing(&self) -> (u64, Option<bool>) {
        let pending = (self.presses != self.acknowledged).then_some(self.enabled);
        (self.presses, pending)
    }

    /// A reply arrived for a check-in that carried `sent_presses`. Returns true when the switch changed.
    pub fn apply(&mut self, sent_presses: u64, reply: &Reply) -> bool {
        self.apply_value(sent_presses, reply.revision, reply.overlay)
    }

    /// `apply` for a switch other than the overlay: the host's value for it in the same reply.
    pub fn apply_value(&mut self, sent_presses: u64, revision: u64, value: bool) -> bool {
        self.acknowledged = self.acknowledged.max(sent_presses);
        self.revision = Some(revision);
        if self.presses != self.acknowledged {
            // Pressed again while this check-in was travelling: the local value stands until the next one.
            return false;
        }
        let changed = self.enabled != value;
        self.enabled = value;
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPLY: &str = "revision=4\noverlay=0\noverlay_hotkey=Ctrl+Alt+O\napp_hotkey=F9\nquit_hotkey=\ncommand=quit\ncommand=quit\n";

    #[test]
    fn parses_a_reply() {
        let reply = Reply::parse(REPLY).unwrap();
        assert_eq!(reply.revision, 4);
        assert!(!reply.overlay);
        assert_eq!(reply.overlay_hotkey, "Ctrl+Alt+O");
        assert_eq!(reply.app_hotkey, "F9");
        assert_eq!(reply.quit_hotkey, "");
        assert_eq!(reply.commands, vec![Command::Quit]);
        assert!(reply.close_to_tray, "missing means the tray");
        assert!(!Reply::parse("revision=1\noverlay=1\nclose_to_tray=0\n").unwrap().close_to_tray);
    }

    #[test]
    fn ignores_unknown_keys_and_crlf() {
        let reply = Reply::parse("revision=1\r\noverlay=1\r\nfuture=thing\r\ncommand=dance\r\n").unwrap();
        assert!(reply.overlay);
        assert!(reply.commands.is_empty());
    }

    #[test]
    fn something_else_is_not_a_reply() {
        assert_eq!(Reply::parse("<!doctype html><title>502</title>"), None);
        assert_eq!(Reply::parse("overlay=1"), None);
        assert_eq!(Reply::parse("revision=x\noverlay=1"), None);
        assert_eq!(Reply::parse(""), None);
    }

    #[test]
    fn a_hotkey_with_garbage_becomes_none() {
        let reply = Reply::parse("revision=1\noverlay=1\noverlay_hotkey=F8;rm -rf\n").unwrap();
        assert_eq!(reply.overlay_hotkey, "");
    }

    #[test]
    fn report_is_valid_json_with_escaped_errors() {
        let report = Report {
            version: "0.2.0".into(),
            overlay_visible: true,
            game: "foreground",
            app_visible: false,
            licence_blocked: false,
            hotkeys: vec![
                (Hotkey::Overlay, HotkeyState { key: "F8".into(), ok: false, error: Some("in use by \"x\"\n\\".into()) }),
                (Hotkey::App, HotkeyState { key: "F9".into(), ok: true, error: None }),
            ],
            overlay_set: Some(false),
            radar_visible: false,
            radar_window_set: None,
            radar_rect: None,
            actions: Vec::new(),
        };
        assert_eq!(
            report.to_json(),
            r#"{"version":"0.2.0","overlayVisible":true,"game":"foreground","appVisible":false,"licenceBlocked":false,"radarVisible":false,"hotkeys":{"overlay":{"key":"F8","ok":false,"error":"in use by \"x\"\n\\"},"app":{"key":"F9","ok":true}},"overlaySet":false}"#
        );
    }

    #[test]
    fn json_string_escapes_control_characters() {
        assert_eq!(json_string("a\u{1}b"), "\"a\\u0001b\"");
    }

    fn reply(revision: u64, overlay: bool) -> Reply {
        Reply::parse(&format!("revision={revision}\noverlay={}\n", if overlay { 1 } else { 0 })).unwrap()
    }

    #[test]
    fn the_app_switches_the_overlay() {
        let mut switch = OverlaySwitch::default();
        let (sent, pending) = switch.outgoing();
        assert_eq!(pending, None);
        assert!(switch.apply(sent, &reply(2, false)));
        assert!(!switch.enabled());
        assert!(!switch.apply(sent, &reply(2, false)));
    }

    #[test]
    fn a_press_is_reported_and_then_follows_the_host() {
        let mut switch = OverlaySwitch::default();
        assert!(!switch.toggle());
        let (sent, pending) = switch.outgoing();
        assert_eq!(pending, Some(false));
        // The host took the press and answers with it.
        switch.apply(sent, &reply(3, false));
        assert!(!switch.enabled());
        assert_eq!(switch.outgoing().1, None);
    }

    #[test]
    fn radar_window_fields_and_report() {
        let reply = Reply::parse("revision=3\noverlay=1\nradar_window=1\nradar_on_top=0\nradar_rect=-1600,40,520,540\nradar_hotkey=Ctrl+F7\nautozoom_hotkey=Alt+Z\n").unwrap();
        assert!(reply.radar_window);
        assert!(!reply.radar_on_top);
        assert_eq!(reply.radar_rect, Some(Rect::new(-1600, 40, 520, 540)), "a monitor left of the main one is a real place");
        assert_eq!(reply.hotkeys()[3], (Hotkey::Radar, "Ctrl+F7"));
        assert_eq!(reply.hotkeys()[4], (Hotkey::Autozoom, "Alt+Z"));
        assert_eq!(Reply::parse("revision=1\noverlay=1\nradar_rect=0,0,10,10\n").unwrap().radar_rect, None, "too small to draw a radar in");
        assert_eq!(Reply::parse("revision=1\noverlay=1\nradar_rect=-32000,-32000,500,500\n").unwrap().radar_rect, None, "a minimised window's parking spot");
        let defaults = Reply::parse("revision=1\noverlay=1\n").unwrap();
        assert!(!defaults.radar_window && defaults.radar_on_top);
        let report = Report {
            version: "1".into(),
            overlay_visible: false,
            game: "none",
            app_visible: true,
            licence_blocked: false,
            hotkeys: Vec::new(),
            overlay_set: None,
            radar_visible: true,
            radar_window_set: Some(false),
            radar_rect: Some(Rect::new(10, 20, 500, 520)),
            actions: vec!["toggle-autozoom"],
        };
        assert!(report.to_json().ends_with(r#","radarVisible":true,"hotkeys":{},"radarWindowSet":false,"radarRect":{"x":10,"y":20,"width":500,"height":520},"actions":["toggle-autozoom"]}"#));
    }

    #[test]
    fn a_radar_window_closed_by_hand_is_reported_then_followed() {
        let mut switch = OverlaySwitch::new(true);
        assert!(switch.set(false));
        assert!(!switch.set(false), "already off");
        let (sent, pending) = switch.outgoing();
        assert_eq!(pending, Some(false));
        switch.apply_value(sent, 2, false);
        assert_eq!(switch.outgoing().1, None);
        assert!(switch.apply_value(sent, 3, true), "the app opens it again");
        assert!(switch.enabled());
    }

    #[test]
    fn a_reply_already_travelling_cannot_undo_a_press() {
        let mut switch = OverlaySwitch::default();
        let (sent, _) = switch.outgoing(); // check-in leaves, overlay on
        switch.toggle(); // operator presses F8: off
        assert!(!switch.apply(sent, &reply(1, true))); // the old answer says "on"
        assert!(!switch.enabled());
        let (sent, pending) = switch.outgoing();
        assert_eq!(pending, Some(false));
        switch.apply(sent, &reply(2, false));
        assert!(!switch.enabled());
    }
}

/// Whether a path the host sent is an installer this shell may run: an `.exe` directly inside SCOUT's own
/// `config\updates` folder (under the data directory), with no `..` anywhere. The host verified its
/// SHA-256 before sending it; this keeps a compromised or confused host from naming any other program.
pub fn allowed_installer(path: &str, updates_dir: &str) -> bool {
    let normal = |value: &str| value.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
    let path = normal(path);
    let dir = normal(updates_dir);
    if dir.is_empty() || path.contains("..") || !path.ends_with(".exe") {
        return false;
    }
    match path.strip_prefix(&(dir + "\\")) {
        Some(name) => !name.is_empty() && !name.contains('\\'),
        None => false,
    }
}

#[cfg(test)]
mod installer_tests {
    use super::*;

    #[test]
    fn reads_the_install_command() {
        let reply = Reply::parse("revision=1\noverlay=1\nupdate_installer=C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates\\SCOUT-Setup-0.2.0.exe\ncommand=install-update\n").unwrap();
        assert_eq!(reply.commands, vec![Command::InstallUpdate]);
        assert!(reply.update_installer.unwrap().ends_with("SCOUT-Setup-0.2.0.exe"));
    }

    #[test]
    fn only_an_exe_in_the_updates_folder_is_run() {
        let dir = "C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates";
        assert!(allowed_installer("C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates\\SCOUT-Setup-0.2.0.exe", dir));
        assert!(allowed_installer("c:/users/op/appdata/roaming/scout/config/updates/SCOUT-Setup-0.2.0.EXE", dir), "case and slashes do not matter");
        assert!(!allowed_installer("C:\\Windows\\System32\\cmd.exe", dir));
        assert!(!allowed_installer("C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates\\..\\..\\evil.exe", dir));
        assert!(!allowed_installer("C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates\\sub\\x.exe", dir));
        assert!(!allowed_installer("C:\\Users\\op\\AppData\\Roaming\\SCOUT\\config\\updates\\notes.txt", dir));
        assert!(!allowed_installer("anything.exe", ""));
    }
}
