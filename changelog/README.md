# Release notes

One Markdown file per version, named after it: `changelog/0.2.0.md`. The website shows them at
`/releases`, `/releases/<version>` and `/changelogs`, newest version first, and a browser that opens
`/api/updates/latest` sees the newest release that has an installer (server/changelog.ts,
src/releases-page.tsx). This file is not a release: `README.md` is skipped.

Files here are deployed with the website, so they survive a redeploy. Notes typed into
Operations → Launcher releases only live in the server's data folder; when both exist for the same
version, the file's notes win.

## Front matter

Optional, between two `---` lines at the very top:

```markdown
---
version: 0.2.0
title: Radar and vMix
date: 2026-12-02
url: https://example.com/SCOUT-Setup-0.2.0.exe
sha256: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
size: 48213504
---
```

| Key | Meaning |
| --- | --- |
| `version` | Defaults to the file name. `0.2.0`, or `0.2.0-beta.1` for a pre-release. |
| `title` | A headline for the release. Defaults to "SCOUT 0.2.0". |
| `date` | `YYYY-MM-DD`. |
| `url` | Where the installer is (`https://…`, or `/download/…` on this site). Without it the release is notes only, unless a release of the same version was published from Operations. |
| `sha256` | The installer's SHA-256. Installed apps download and install a release by themselves **only** when it has one. `Get-FileHash .\SCOUT-Setup-0.2.0.exe` prints it on Windows, `sha256sum` elsewhere. |
| `size` | The installer's size in bytes. |

A file with a bad front matter value is skipped and the reason is logged as `[changelog] …`.

## The notes

Plain Markdown after the front matter: headings, lists (`-`, `1.`, `- [x]`), **bold**, *italic*,
`code`, fenced code blocks, links, images, block quotes, tables and `---` rules. The first paragraph is
the summary shown in the release list and inside the app, so make it a sentence that stands on its own.
Raw HTML is shown as text, not run.

A good shape:

```markdown
A sentence that sums up the release.

## New
- …

## Improved
- …

## Fixed
- …
```
