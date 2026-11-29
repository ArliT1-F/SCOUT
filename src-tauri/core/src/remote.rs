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
                "command" => {
                    let command = match value {
                        "quit" => Some(Command::Quit),
                        "show-app" => Some(Command::ShowApp),
                        "reload-overlay" => Some(Command::ReloadOverlay),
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
    pub fn hotkeys(&self) -> [(Hotkey, &str); 3] {
        [(Hotkey::Overlay, &self.overlay_hotkey), (Hotkey::App, &self.app_hotkey), (Hotkey::Quit, &self.quit_hotkey)]
    }
}

/// A hotkey the host sent that the shell's own validation does not accept is treated as "none" rather than
/// handed to the plugin: the app shows it as not registered.
fn hotkey(value: &str) -> String {
    crate::config::validate_hotkey(value).unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Hotkey {
    Overlay,
    App,
    Quit,
}

impl Hotkey {
    pub fn name(self) -> &'static str {
        match self {
            Hotkey::Overlay => "overlay",
            Hotkey::App => "app",
            Hotkey::Quit => "quit",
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
        let overlay_set = match self.overlay_set {
            Some(value) => format!(",\"overlaySet\":{value}"),
            None => String::new(),
        };
        format!(
            "{{\"version\":{},\"overlayVisible\":{},\"game\":{},\"appVisible\":{},\"licenceBlocked\":{},\"hotkeys\":{{{}}}{overlay_set}}}",
            json_string(&self.version),
            self.overlay_visible,
            json_string(self.game),
            self.app_visible,
            self.licence_blocked,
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
        Self { enabled: true, presses: 0, acknowledged: 0, revision: None }
    }
}

impl OverlaySwitch {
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
        self.acknowledged = self.acknowledged.max(sent_presses);
        self.revision = Some(reply.revision);
        if self.presses != self.acknowledged {
            // Pressed again while this check-in was travelling: the local value stands until the next one.
            return false;
        }
        let changed = self.enabled != reply.overlay;
        self.enabled = reply.overlay;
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
        };
        assert_eq!(
            report.to_json(),
            r#"{"version":"0.2.0","overlayVisible":true,"game":"foreground","appVisible":false,"licenceBlocked":false,"hotkeys":{"overlay":{"key":"F8","ok":false,"error":"in use by \"x\"\n\\"},"app":{"key":"F9","ok":true}},"overlaySet":false}"#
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
