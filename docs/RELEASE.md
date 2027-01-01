# Cutting a SCOUT release

The artifact a user receives is **`SCOUT-Setup-<version>.exe`**: one wizard that installs the host
(and its own Node runtime), the control panel and overlay pages, the CS2 Game State Integration
config, the launcher, and the shortcuts to run them. `installer/README.md` describes what is inside
it and how `scripts/build-installer.mjs` builds, self-checks and packs it. This document is about
getting that file to the right people, and about what is *not* automated.

## Cutting one, step by step

1. **Set the version** everywhere it is written (`package.json`, `package-lock.json`, the three files in
   `src-tauri/`, `installer/scout.iss`; `tests/release-version.test.ts` fails until they agree) and write
   `releases/<version>.md` with `draft: true`. Merge that.
2. **Build it**: GitHub → Actions → *Release* → *Run workflow*. It ends with a **draft** GitHub release that
   nobody else can see, after installing the new build on a clean Windows machine and having it update
   itself to a pretend next version (`scripts/rehearse-update.mjs`).
3. **Try the draft's installer** on a real observer PC (the list at the end of this page).
4. **Publish the draft** on GitHub, as the latest release unless it is a beta.
5. **Record it**: `node scripts/record-release.mjs <version>` downloads the published installer, hashes it and
   writes `url`, `sha256`, `size` and `date` into `releases/<version>.md`, taking it out of draft. Merging that
   deploys the website, which is the moment approved accounts and installed apps are offered the version.

Never replace the file of a published release: installed apps refuse a download that does not match the
SHA-256 on the website. Build a new version instead. To withdraw a version, remove its `url` line.

SCOUT 0.1.0 from October 2026 is older than the updater, so those machines need one install by hand.

## Two ways to build it

| | |
| --- | --- |
| **By hand** | `npm run package:windows` on a Windows box with Node 20+, the Rust toolchain, the Tauri CLI, the Visual C++ linker (Build Tools for Visual Studio with the C++ workload — Rust's MSVC target cannot link without it) and Inno Setup 6.3+. `scripts\install-windows-build-tools.ps1` installs all of it, and `npm run package:windows:check` proves a machine without building; the packaging script itself now refuses to start, with the fix spelled out, when a piece is missing. Output: `dist-installer\SCOUT-Setup-<version>.exe`. Version defaults to `package.json`; override with `node scripts/build-installer.mjs --version 0.4.1`. |
| **By the workflow** | `.github/workflows/release.yml`. Run it from the Actions tab, or push a tag (`git tag v0.4.1 && git push origin v0.4.1`). It installs the same toolchain, runs `cargo test` on the shell's decision logic, calls the same packaging script, rehearses an update, writes `SHA256SUMS.txt`, and leaves a draft GitHub release. Pull requests that touch the installer, the shell or the updater run the build and the rehearsal without creating a release. |

The workflow changes nothing about the build: it runs `scripts/build-installer.mjs` with a `--version`,
and that script refuses to produce an installer whose staged host does not answer the panel, the OBS
page and a GSI push.

## How the download reaches an approved account

`/download` shows the installer only to an approved account. Where the URL comes from, in order:

1. **A release on the website's release list** — the newest version that has an installer, from
   `releases/<version>.md` (its `url:`) or from the operator's **Operations** tab
   (`POST /api/ops/releases`). See *Release notes* below.
   Publish a file that is on this machine (`public/download/SCOUT-Setup-0.4.1.exe` → served as
   `/download/SCOUT-Setup-0.4.1.exe`) or an external URL (a CDN, an object store, a GitHub release).
   The host counts the downloads it serves, so the Operations tab answers "how is the beta going".
2. **`SCOUT_DOWNLOAD_URL` on the host** — for a deployment that always points somewhere else.
3. **The repository's releases** — the default (`DEFAULT_DOWNLOAD_URL` in `server/beta.ts`), a
   link to GitHub's page for the newest release that is not a prerelease, or to the list of all releases
   when there is none.

In hosted mode (`SCOUT_BETA_API_URL`) the account service owns the download; the one exception is a
release published on the host, which still wins, because that is the file the operator is standing
next to. Retiring a release (`DELETE /api/ops/releases/:version`) drops `/download` back to the
next source, which is the rollback path: republish the previous version.

## Release notes and the changelog

Two separate things, both Markdown files in the repository that deploy with the website:

- **`releases/<version>.md`** — an app release. Shown at `/releases` and `/releases/<version>`; installed
  apps are offered the newest one with an installer, and a browser that opens `/api/updates/latest`
  sees it with its notes (apps still get JSON there: they send `Accept: application/json`, and
  `?format=json` forces it in a browser). Put the installer's `url:` and `sha256:` in the file to make it
  an update installed apps install by themselves. `releases/README.md` has the format.
- **`changelog/*.md`** — a dated post about any change, with or without an app release: a website
  security fix, an accounts change, new docs. Shown at `/changelogs` with the app releases, newest
  first, filterable by tag. Posting one needs no app release and tells installed apps nothing.
  `changelog/README.md` has the format.

Both survive a redeploy. A release typed into Operations lives in `recordings/ops/releases.json`, which
Render's free tier does not keep between deploys; when both exist for a version, the file's notes win,
and its installer wins when it names one.

## Version numbers

- `--version 0.4.1` becomes the installer's version, `SCOUT-Setup-0.4.1.exe`, and the file name.
- The Inno Setup script gets a four-part `VersionInfoVersion` (`0.4.1.0`) derived from it; `-beta.2`
  style suffixes are accepted by the release registry (`VERSION_PATTERN`) and by the workflow.
- `package.json`'s version is only the fallback. Bump it when the repository itself is the release.

## Trust, signing and SmartScreen

The installer is **not code-signed**, so Windows will show "Windows protected your PC" until an
operator clicks through *More info → Run anyway*. That is stated on the landing page rather than
hidden, and every release carries `SHA256SUMS.txt` so a download can be checked:

```powershell
Get-FileHash .\SCOUT-Setup-0.4.1.exe -Algorithm SHA256
```

To sign a release, sign `scout-shell.exe` (and, if wanted, the whole staged tree) *before* packing —
`installer/README.md` says where that step belongs — or sign the finished installer afterwards with
an EV certificate. Signing does not change anything in this repository; it is a step on the machine
that builds.

## What is checked before a release goes out

- `.github/workflows/ci.yml` on every pull request and every push to `main`: `tsc --noEmit`, `vite build`, `npm test` (host, panel,
  beta, licensing, operations and the account service), and `cargo test` for
  `src-tauri/core` — the geometry, the plan, the configuration parser and the licence parser.
- The packaging script's own smoke test: it starts the **staged** host and checks the panel, the OBS
  page, a synthetic GSI push and the version it reports before it invokes Inno Setup.
- The release workflow runs the shell tests again on Windows, because that is the platform the
  installer actually lands on.

What is *not* automated, and is worth doing by hand once per release on a real machine: install it,
confirm the shortcuts, confirm the icon opens exactly one SCOUT window (a second launch focuses it), that the
**Overlay** switch in the app hides and shows the overlay over CS2, that `F8`/`F9`/`Ctrl+Shift+F8` behave and a
changed shortcut in **Desktop app** takes effect, that closing the window leaves SCOUT in the system tray and the tray icon reopens it, that the tray's Quit SCOUT ends
the app, the overlay and the host it started (no scout-shell.exe or node.exe left in Task Manager), and confirm a GSI push from CS2 shows up. `src-tauri/verify/run.sh` and the checklist in
`src-tauri/README.md` exist for the parts of the shell that only a Windows desktop can prove.
