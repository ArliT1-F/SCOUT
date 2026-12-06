# Changelog posts

A dated note about any change to SCOUT, with or without an app release: a website security fix, a
change to accounts or sign-in, new docs, an outage write-up. One Markdown file per post, named however
you like (`2026-12-02-sign-in-hardening.md` keeps the folder in order). The website shows them at
`/changelogs`, newest first, mixed with the app releases from `releases/`. This file is not a post:
`README.md` is skipped.

Files here deploy with the website, so a post goes live with the next deploy and survives redeploys.
An app update is **not** needed and installed apps are not told about posts.

## Front matter

Between two `---` lines at the very top:

```markdown
---
title: Sign-in is protected against session fixation
date: 2026-12-02
tags: Website, Security
release: 0.2.0
---
```

| Key | Meaning |
| --- | --- |
| `title` | Required. The post's headline. |
| `date` | Required. `YYYY-MM-DD`; the changelog is ordered by it. |
| `tags` | Optional, comma-separated, up to four: `Website`, `Security`, `Accounts`, `Docs`, `App`… Visitors can filter the changelog by them. |
| `release` | Optional. The app version this post is about. That release is then not listed a second time on `/changelogs`, and the post links to its release page. |

The post's address on the page is `/changelogs#<file name without .md>`, so keep the file name once a
post is published. A file with a missing or bad value is skipped and the reason is logged as
`[changelog] …`.

## The text

Plain Markdown after the front matter: headings, lists (`-`, `1.`, `- [x]`), **bold**, *italic*,
`code`, fenced code blocks, links, images, block quotes, tables and `---` rules. The first paragraph
should stand on its own: it is what a reader skims. Raw HTML is shown as text, not run.

For a security fix, say what was affected, since when, and whether anyone has to do anything — without
details that would help someone use the issue against an installation that has not updated.
