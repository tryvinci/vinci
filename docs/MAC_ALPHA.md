# Vinci Studio Mac alpha

Unsigned **arm64 Apple Silicon** build. **Not** notarized or production-ready.

## What ships

- `Vinci Studio.app` with bundled relocatable CPython 3.12, FFmpeg/ffprobe (LGPL build), Node + **Next.js standalone** TypeScript Studio, and the Vinci daemon on loopback.
- `Vinci-Studio-0.1.0-alpha-arm64.dmg` (the local build) plus `Vinci-Studio-0.1.0-alpha-arm64.zip`; checksums in `dist/SHA256SUMS` (DMG line also in `SHA256SUMS.dmg`).

- A release has the same DMG as `Vinci-Studio-X.Y.Z-arm64-unsigned.dmg`: `release.yml` builds it on a GitHub-hosted `macos-26` runner (`docs/VINCI_OSS_RUNTIME.md` section 16). The Swift compiler of `macos-15` stops at `SmokeRunner.swift:817` ("unable to type-check this expression in reasonable time").

## CPU / OS

- **arm64 only** for this alpha (no Universal or Intel claim until tested).
- Target minimum macOS **13.0** (`LSMinimumSystemVersion`); raise if smoke only passes on newer macOS.

## First launch (ad-hoc signed)

Gatekeeper blocks unsigned apps. On macOS 13 and 14, **Right-click → Open** the first time. On macOS 15 and newer, try to open it once, then use **System Settings → Privacy & Security → Open Anyway**. Or, on each version:

```bash
xattr -dr com.apple.quarantine "/path/to/Vinci Studio.app"
```

## New versions

The app reads one small file of the newest GitHub release (`SHA256SUMS`) at its start and then once an hour. It sends nothing about the person. When a newer version is there, **Update** shows above **Settings** in the left menu. The press downloads and checks it, and **Restart** closes the app and opens the new version. Nothing downloads or restarts without a press. **Settings → General** has the version and **Check for updates**.

- Versions up to 0.3.0 have no button. Install the next one by hand, over the old app.
- The app must be in a folder that the person can change, for example Applications. In the disk image or in Downloads it cannot replace itself, and it says so.
- macOS checks the new app for a few seconds (**Verifying**) and does not ask for **Open Anyway** again. It can ask again for access to Photos or to a folder, because without an Apple signature each version is another app for macOS.
- When a run or an agent still works, the app says so before it restarts.
- With `VINCI_RESIDENT_DAEMON=1` there is no button: that daemon has no way to talk to the app.

The daemon does the work (`vinci_daemon/updates.py`, the routes `/update…`): it gets the DMG into `$VINCI_HOME/updates`, checks its SHA-256, copies the app out, checks its seal, and then lets the new app and the old one change places in one step. So there is a whole app at each moment, and an error changes nothing. Then it writes `UPDATE <nonce> <path>` to stdout, and the shell closes and starts the new app. `scripts/smoke-update.py` does all of this with the buttons of a built app. When it fails: `~/Library/Logs/Vinci/daemon.log`.

- Bug fixed (since 0.4.0, the first version with **Update**; found on 2026-12-26 in the tests on a busy Mac, 3 of 35 disk images; 0 user reports; COREPRODUC-1001): the update stopped with "Check your connection and your free disk space" after a complete download, because macOS did not close the disk image at once ("Resource busy"). It is a line in the log now, and the image goes away when the Mac starts again. The version that runs does the update, so this helps from 0.5.2 on.

## Data

- Work and keys: `~/.vinci` (or `VINCI_HOME`), the same folder as the `vinci` command.
- Logs: `~/Library/Logs/Vinci/`.
- Library characters, the theme, the last agent and the tour: in the web view's own store, for the address `127.0.0.1:4312`. The Studio takes port 4312 at each start. When another program uses it, that start has an empty Library (the log says so), and the next one has the old Library again.

## Providers and spend

- Before a provider is connected, only the free test models run ($0). The app is live when the person connects a provider: **Settings** (the gear) → **Connect**, then a key or a sign-in. The app starts the daemon with `VINCI_ALLOW_LIVE_SPEND=1`; without a key nothing can spend. The provider bills the person, and the Studio shows the price first.
- Keys are in `$VINCI_HOME/keys` (0600).
- The app has the full engine: Shows and **Direct** (`packages/olf`), the Higgsfield and Magnific connectors (`mcp`), and C2PA marks in exports.
- Review agents: the app starts the person's own agent CLI. It asks the login shell for `PATH` (the first start waits up to 3 s; later starts use the last answer and ask again in the background), so a CLI from nvm, volta or bun works too. An adapter needs `npm` on that `PATH`.
- The person's own agents (Claude Code, Cursor) connect to the app: **Settings → Agents** has the command to copy. The daemon uses port 4310 when it is free, so the address stays the same. `/mcp` needs a token: `VINCI_AGENT_TOKEN` in the keys folder, made once, which opens nothing else (`GET /mcp/address`).
- Provider sign-in, "Get a key" and docs links open in the default browser. A Studio file opens in a window of the app.
- `--smoke-report` keeps `VINCI_ALLOW_LIVE_SPEND=0`.

Bugs fixed (in each Mac build until 2026-12-24; found when the app was first used as a real app):

- Live providers were always off (forced `0`).
- Shows answered 404, and the connectors failed: the Python lock was older than `packages/olf` and `mcp`. The build now imports them and runs `pip check`.
- ⌘V, ⌘C and ⌘A did nothing, so a person could not paste a key: there was no Edit menu.
- Links to other pages did nothing, also provider sign-in: the web view had no `createWebViewWith`. The daemon also refused the sign-in callback in desktop mode (401).
- Save to Photos and dictation could stop the app: `Info.plist` had no usage texts.
- **Open the sample show** answered "ships only in a source checkout". The wheel of `packages/olf` now holds the sample (`setup.py`).
- The first start could wait for ever for a login shell that starts a program in `.zshrc`. It now waits at most 3 seconds.
- When `vinci studio` already ran, the app waited 25 seconds and said only "Daemon READY timeout". It now says at once that another Vinci uses the folder.
- **Settings → Agents** always showed port 4310 and no token, but the app used a random port and refused the agent.
- The Library characters and the settings were lost at each start, also in v0.2.0 (COREPRODUC-940; found on Windows, 3 of 3 starts; the Mac app had the same code): the Studio took a random port, and the web view keeps its store for one address only. What an older version saved does not come back.

`build-app.sh` uses a `dist/studio-bundle` again when it exists. After a change in `apps/studio`, set `FORCE_STUDIO_REBUILD=1`.

Do not test the app from a folder that has a `node_modules` in a parent folder: Node searches the parent folders, and macOS can then ask for access to Documents and hold the Studio server.

## Build (macOS maintainer)

```bash
cd apps/vinci-oss
python3 scripts/mac/verify-inputs.py          # fails on placeholder digests
bash scripts/mac/fetch-deps.sh                # downloads + verifies upstream SHA256
# Regenerate hashed PyPI lock + Python notice inputs (after dependency changes):
# bash scripts/mac/generate-python-bundle-lock.sh
bash scripts/mac/build-ffmpeg.sh              # macOS arm64 LGPL build
NODE_ENV=production bash scripts/mac/prepare-studio-bundle.sh
bash scripts/mac/build-app.sh                 # fails closed if runtime/studio paths missing
bash scripts/mac/smoke-app.sh "dist/Vinci Studio.app"   # writes main + smoke-relaunch-report.json
bash scripts/mac/scan-bundle.sh "dist/Vinci Studio.app"
bash scripts/mac/build-dmg.sh
python3 scripts/smoke-update.py "dist/Vinci Studio.app" dist/Vinci-Studio-0.1.0-alpha-arm64.dmg   # the app updates itself
```

Produces `dist/Vinci-Studio-0.1.0-alpha-arm64.dmg` (unsigned; ad-hoc signed `.app` inside). Not notarized.

The harness runs `VinciStudio --smoke-report` (WKWebView + bundled daemon/Studio). **Linux agents exit 2** (`GUI pending`); do not treat Mac GUI smoke as green from Linux CI.

`scripts/mac/python-bundle-local.manifest.json` lists the local `-e` trees (`apps/daemon`, `packages/*`) by path only. Change it only when you add or remove an `-e` line in `python-bundle-requirements.in`; `verify-python-local-manifest.py` checks that the two lists are equal. A source edit in a tree does not need a commit to these files. `build-python-runtime.sh` hashes the trees into `.mac-bundle-cache/python-bundle-local.digests.json` (gitignored) before it installs them, and `generate-notices-sbom.sh` adds these digests to `dist/legal/provenance.json` and `THIRD_PARTY_NOTICES.md`. Without that file (no build), the notices list the trees by name only. Set `VINCI_MAC_LOCAL_DIGESTS` to read or write another digests file. The `-e` lines name the trees only: the build installs them as regular packages, so the app runs without the checkout, and `scan_bundle.py` fails on any `__editable__` file.

Git does not hold the npm graph, the npm notices, the third-party notices, or the provenance. Each Mac build makes them for the build host (darwin arm64):

- `prepare-studio-bundle.sh` writes `studio-bundle-npm-graph.json` and `studio-bundle-npm-notices.json` to `dist/notices/` (gitignored).
- `generate-notices-sbom.sh` reads them and writes `THIRD_PARTY_NOTICES.md` and `provenance.json` to `dist/legal/`.
- `build-app.sh` copies these two files into `Vinci Studio.app/Contents/Resources/legal/`.

Before `prepare-studio-bundle.sh` runs, `verify-notices-inputs.py` checks only the Python inputs and logs that it skipped the npm checks. `generate-notices-sbom.sh` fails when the npm notices are missing. Set `VINCI_MAC_NPM_NOTICE_DIR` to read and write the npm files in another directory; the tests do this. `legal/README.md` lists the committed inputs.

Linux CI runs `make test` including `tests/test_desktop_daemon.py`; full `.app` build/smoke requires a Mac runner (`workflow_dispatch` only — no paid CI enablement by default).

## Signed / notarized release blockers

- Apple Developer ID + `notarytool` credentials (not purchased in this effort).
- Hardened runtime + entitlements for embedded Python/FFmpeg.
- macOS arm64 builder with codesign + staple.
