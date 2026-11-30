# SCOUT Shell — Windows overlay

A small [Tauri v2](https://v2.tauri.app/) app with two windows and one job each:

* the **overlay** — the SCOUT host's `/game` page in a **transparent, click-through, always-on-top window laid exactly over
  the CS2 window**, hidden whenever CS2 is not in front. An alternative to the OBS Browser Source for when the overlay should
  appear on the observer's own screen;
* the **app window** — the one window an operator works in. It starts on a splash shipped in the app (`ui/launcher.html`) and,
  as soon as the host answers, shows that host's `/app`: the panel opened on its Dashboard section, with Overview, Match setup,
  Teams, Overlay Studio, **Desktop app** and every other section in the same window's sidebar. (It used to open the dashboard
  and the control panel in two separate windows.) `--no-panel` leaves it out for overlay-only use.

The overlay is controlled **from the app**, not only from a hotkey: once a second the shell checks in with the host
(`POST /api/shell/heartbeat`, see `server/shell.ts` and `core/src/remote.rs`), reports what it is doing — overlay on screen?, CS2
found / in front?, which hotkeys it managed to register — and receives the app's overlay switch, the chosen hotkeys and any
command (quit, bring the window forward, reload the overlay). A change in the app reaches the overlay within about a second.

Like the rest of SCOUT it is strictly external. It never opens, reads or modifies the CS2 process and injects nothing; it
enumerates top-level windows the way any task switcher does and draws its own window on top. As with any third-party
software near a game, follow your event's rules.

## What it does

| | |
| --- | --- |
| **Finds CS2** | Every 250 ms it looks for a visible top-level window titled exactly `Counter-Strike 2` (case-insensitive) whose class is `SDL_app` (Win32 `EnumWindows`), and reads its client area, whether it is minimised, and whether it is the foreground window. Exact matching matters: a browser tab called "Counter-Strike 2 on Steam – Chrome" or a folder called "Counter-Strike 2" in Explorer is not the game. |
| **Covers it** | The overlay window is sized and positioned to the game's *client area* in physical pixels, and follows the game if it is moved or resized (including onto a second monitor). The overlay page letterboxes its 1920 × 1080 canvas into whatever size that is. |
| **Foreground visibility** | Visible only while CS2 is the foreground window. It shows the moment CS2 comes to the front and hides after ~400 ms of CS2 being out of front (debounced, so a notification or the Alt-Tab switcher opening does not make it blink). No game, minimised, or a zero-sized window all hide it. |
| **Click-through** | Mouse input passes through to the game (`set_ignore_cursor_events`). The window is created unfocused and non-focusable (`focused(false)`, `focusable(false)`) and has no taskbar button, so showing it should never take the keyboard from CS2 — one of the things to confirm on Windows, see below. |
| **The overlay switch** | The **Overlay ON/OFF** switch in the app's header and the **Desktop app** section. Off means hidden whatever CS2 does. The app shows why the overlay is hidden (switched off, CS2 not running, CS2 not in front, licence). Persisted by the host in `config/shell.json`. |
| **Hotkeys** | Global hotkeys, chosen in **Desktop app → Keyboard shortcuts** (defaults **F8** overlay, **F9** hide/show the app window, **Ctrl+Shift+F8** quit), or switched off there. Changed keys are re-registered live. A key another program already owns is reported back and shown as *Not available* in the app — the switch keeps working regardless. Until the host answers, the `--hotkey` / `--panel-hotkey` / `--quit-hotkey` values are used. |
| **One instance** | `tauri-plugin-single-instance`: launching SCOUT again focuses the running app window instead of starting a second shell (whose hotkeys would all be refused — the original "F8 does nothing" report). |
| **System tray** | A SCOUT tray icon: left click opens the window; the menu has **Open SCOUT**, a checkable **Overlay over CS2** and **Quit SCOUT**. Closing the app window hides it to the tray (the overlay keeps running) — or quits, when *Keep running in the system tray* is off in **Desktop app**. If the tray icon cannot be created, closing always quits. |
| **Radar window** | The host's `/radar` page in a window of its own, opened from **Desktop app**, the tray's *Radar window* tick or its shortcut. Always on top when the app says so; wherever it is moved or resized is reported to the host and it reopens there. Closing it with its ✕ switches it off in the app (it does not quit SCOUT). |
| **Quitting** | The tray's **Quit SCOUT**, **Quit SCOUT** in the app and the quit hotkey all stop the host this app started and end the process; if the event loop has not let go within 3 s the process exits anyway. Before, closing the window left the hidden overlay window — and the process — running, with Task Manager the only way out. |
| **The dashboard** | Once the host answers, the app window navigates to `<host>/app` (the panel on its Dashboard section): account status, tournaments, the launcher-link card and linked launchers. Nothing there is a website dashboard; the public site is only `/welcome`, `/apply`, `/login` and `/download`. |
| **The licence check** | With `--require-link` (or `SCOUT_SHELL_REQUIRE_LINK=1`) the shell asks the host `GET /api/beta/license` every minute and draws nothing while the answer is an explicit refusal. Off by default: a licence server outage must never be able to take a broadcast off air. `active`, `unknown` and `offline` all run; `revoked`, `unlinked` and `pending` hide the overlay. |
| **Waits for the host** | The window starts on a blank transparent page shipped in the app. The overlay is only loaded once the SCOUT host answers on its address, so a host that is not running yet draws nothing over the game — never a browser error page. |

CS2 must run in **Fullscreen Windowed** (borderless). A window cannot be drawn over exclusive fullscreen.

Neither window is given **any Tauri permissions** (`capabilities/default.json` grants nothing), so the pages they display
cannot call into the native side at all. The app controls the shell through the host instead (the check-in above), which only
accepts a check-in from a loopback socket without a browser `Origin` header.

## Build and run

Requirements: Windows 10/11 (WebView2 ships with Windows 11 and current Windows 10; the installer fetches it if missing), the [Rust toolchain](https://rustup.rs/) with the MSVC build tools,
and the Tauri CLI:

```sh
cargo install tauri-cli --version "^2"
npm run shell:build     # = cargo tauri build → src-tauri/target/release/scout-shell.exe and an NSIS installer
npm run shell:dev       # = cargo tauri dev
```

Start the SCOUT host first (`npm run dev` or `npm start`) — or in any order; the shell waits for it. Then launch
`scout-shell.exe` and start CS2.

To try the shell **without CS2** (or anywhere that is not Windows), cover a fixed rectangle permanently:

```powershell
$env:SCOUT_SHELL_ALWAYS = 1; cargo tauri dev
scout-shell.exe --always --rect 0,0,1280,720
```

## What the installed icon does

`SCOUT-Setup.exe` puts the launcher at `{app}\host\scout-shell.exe` with the host next to it
(`{app}\host\server\index.js`, `{app}\runtime\node.exe`) and one Start-menu/desktop entry called
**SCOUT**. Pressing it runs the launcher, which reads the same small text files the installed
shortcuts use (`%APPDATA%\SCOUT\app-root.txt`, `port.txt`, `gsi_token.txt`, `panel_token.txt`,
`remote.txt` — see `installer/launcher/scout-host.cmd`), starts the host if it is not already
answering, opens the SCOUT app window and puts the overlay over CS2. `docs/INSTALL.md` is the version of
this written for the observer rather than for a developer.

## Options

Environment variables configure it; command-line arguments override them. A bad value never stops the shell — it falls back to
the default and prints a warning.

| Argument | Environment variable | Default | |
| --- | --- | --- | --- |
| `--url` | `SCOUT_URL` | `http://127.0.0.1:8080/game` | The overlay page (`http`/`https`). Use the host's LAN address when the host runs on another PC. |
| `--title` | `SCOUT_SHELL_TITLE` | `Counter-Strike 2` | Exact window title to follow. |
| `--class` | `SCOUT_SHELL_CLASS` | `SDL_app` | Window class to follow; empty matches any class. |
| `--hotkey` | `SCOUT_SHELL_HOTKEY` | `F8` | Overlay toggle until the host answers; after that the app's **Desktop app** setting wins. |
| `--quit-hotkey` | `SCOUT_SHELL_QUIT_HOTKEY` | `Ctrl+Shift+F8` | Quit, until the host answers (then the app's setting). Empty disables it. |
| `--poll` | `SCOUT_SHELL_POLL_MS` | `250` | Poll interval, 50–2000 ms. |
| `--hide` | `SCOUT_SHELL_HIDE_MS` | `400` | How long CS2 must be out of front before the overlay hides, 0–5000 ms. |
| `--always` | `SCOUT_SHELL_ALWAYS` | off | Ignore CS2 and cover `--rect` permanently (development). |
| `--rect x,y,w,h` | `SCOUT_SHELL_RECT` | `0,0,1920,1080` | Rectangle for `--always`, physical pixels, at least 200 × 200. |
| `--panel` / `--no-panel` | `SCOUT_SHELL_PANEL` | on | Open the app window. Off: overlay only. |
| `--panel-url` | `SCOUT_SHELL_PANEL_URL` | derived from `--url` | The host the app window shows (`/app` on it). Same scheme/host/port as the overlay address, root path, unless set. |
| `--panel-hotkey` | `SCOUT_SHELL_PANEL_HOTKEY` | `F9` | Hide/show the app window, until the host answers (then the app's setting). Empty disables it. |
| `--require-link` / `--no-require-link` | `SCOUT_SHELL_REQUIRE_LINK` | off | Hide the overlay unless the host reports that this installation may run. See the licence row above and `docs/BETA.md`. |
| `--start-host` / `--no-start-host` | `SCOUT_SHELL_START_HOST` | on | Start the host that ships next to the launcher, when there is one and nothing is already answering. This is what makes the installed **SCOUT** icon the only thing an operator presses: the launcher brings up the host (without a console window — its output goes to `%APPDATA%\SCOUT\scout-host.log`), the panel window and the overlay, and stops that host again on exit. A checkout has no bundled host, and a launcher pointed at another machine does not start one. |

A release build has no console. When you start it **from a terminal** it attaches to that terminal, so its diagnostics
(what it is following, hotkey presses, load errors) are visible there.

## If nothing shows

1. Run `scout-shell.exe` from a terminal and read what it prints.
2. `scout-shell.exe --always` — if the overlay appears, rendering works and the problem is finding or following the game.
3. Is CS2 in Fullscreen Windowed? Is the window title exactly `Counter-Strike 2`? (`--title` / `--class` override both.)
4. Is `http://127.0.0.1:8080/game` (or your `--url`) reachable from this PC? The overlay loads only once something answers there.
5. The overlay follows the *foreground*: clicking another window — even on a second monitor — hides it after the hide delay.
   Lengthen `--hide`, or use `--always` to stop following.

## Layout

```
src-tauri/
├─ core/              scout-shell-core: every decision, dependency-free (geometry, plan + flicker tracker, configuration, licence, the host check-in)
├─ src/main.rs        Tauri glue: the two windows, hotkeys, the polling and check-in threads
├─ src/win32.rs       the only OS code: user32 window polling (hand-declared FFI), with a stand-in off Windows
├─ verify/            runs win32.rs's real Windows code against a fake user32, on Linux/macOS
├─ ui/index.html      the blank transparent page the window starts on
├─ tauri.conf.json    no windows in config (the window is built in code); NSIS bundle; identifier app.scout.shell
└─ icons/             generated with `tauri icon` from the SCOUT mark
```

## Testing and what has been verified

```sh
npm run shell:test          # cargo test in core/ — 32 tests, needs only a Rust toolchain (no Tauri, no network)
npm run shell:test:win32    # bash verify/run.sh — 15 tests exercising win32.rs against a fake user32 (Linux/macOS)
```

Verified where this was written (Linux, no Windows, no CS2, no crates.io access):

- `core`: 32 unit tests — the show/hide decision for every state of the game window, the flicker tracker, configuration
  parsing with hostile input, URL and host parsing, exact window-title/class matching. `clippy -D warnings` and `rustfmt` clean.
- `win32.rs`: the *Windows* branch was compiled (`--cfg windows`) and **executed** against a fake `user32` that has the real
  functions' semantics (UTF-16 buffer truncation and NUL terminator, `EnumWindows` stopping when the callback returns 0,
  `GetClientRect` anchored at (0, 0)) — 15 tests, including look-alike windows, a reused window handle, secondary-monitor
  coordinates and a minimised game. Deliberately breaking the code in three ways makes them fail.
- `main.rs`: type-checked (and `clippy -D warnings` clean) against stub crates whose signatures were copied from the
  docs.rs pages of `tauri` 2.12 and `tauri-plugin-global-shortcut` 2.4 (`WebviewWindowBuilder`, `WebviewWindow`,
  `GlobalShortcut::on_shortcut`, `AppHandle::exit`, `tauri.conf.json` fields).
- The icon set was produced by the official Tauri CLI's `tauri icon` command, from the SCOUT mark.

**Not verified** — the shell has never been compiled against the real Tauri crates or run on Windows:

- that the WebView2 window is genuinely transparent and click-through together, and does not steal focus when shown;
- that F8 and the quit chord register on your machine (another program may own the key; **Desktop app** then shows it as *Not available*), that the app's Overlay switch hides and shows the overlay within a second, that a second launch focuses the running window, that closing the window leaves SCOUT in the tray, and that the tray's Quit SCOUT leaves no `scout-shell.exe` or `node.exe` behind;
- how it behaves against a real CS2 window — the title and class were taken from what CS2 is known to use, and both can be
  overridden with `--title` / `--class`.

Please try it on the observer machine before relying on it on air, and report what you see.
