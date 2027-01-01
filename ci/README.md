# Release workflow

`release.yml` is a GitHub Actions workflow that is **not active**: GitHub only runs workflows from
`.github/workflows/`. The checks workflow used to sit here too and now runs from
[`.github/workflows/ci.yml`](../.github/workflows/ci.yml).

Both files were first kept here because the automation token that pushed them could not create
workflow files. To install the release workflow, move it from a push that has the `workflow` scope:

```sh
git mv ci/release.yml .github/workflows/release.yml
git commit -m "Install the release workflow" && git push
```

Once installed, pushing a `v*` tag builds and publishes a release.

| File | What it does |
| --- | --- |
| `.github/workflows/ci.yml` | Every push to `main` and every pull request: `tsc --noEmit`, `vite build`, `npm test`, `cargo test` for `src-tauri/core` (geometry, plan, configuration, the licence parser), the shell's Win32 code path against a fake `user32`, and `cargo check` of the Tauri app on Windows. |
| `ci/release.yml` | On a tag (`v0.4.1`) or by hand with a version: installs Rust + the Tauri CLI + Inno Setup, runs the shell tests, calls `node scripts/build-installer.mjs --version <v>` (the same command an operator runs, smoke test included), writes `SHA256SUMS.txt`, uploads the artifacts, and creates or updates the GitHub release the installer belongs to. |

`docs/RELEASE.md` describes what a release is, where the download page's installer comes from, and what
still has to be checked on a real Windows machine.
