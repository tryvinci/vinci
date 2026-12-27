# Vinci Studio Windows alpha

A 64-bit Windows app, **not signed**. It is the same product as the [Mac app](MAC_ALPHA.md): the full Studio, Shows and **Direct**, with Python, Node and FFmpeg inside.

## Install

1. Download `Vinci-Studio-X.Y.Z-x64-unsigned-setup.exe` from the release. It needs Windows 10 (1903 or newer) or Windows 11, and no administrator.
2. SmartScreen stops it, because the file has no signature: select **More info**, then **Run anyway**.
3. Windows 11 has the WebView2 Runtime. On a Windows 10 without it, the app says so and opens the download page.

The app goes to `%LOCALAPPDATA%\Programs\Vinci Studio`. An uninstall (Settings → Apps) removes it, its logs and its cache. It keeps the work and the keys, and from version 0.5.2 on also the Library and the settings. To delete all of these too, delete the folders `%USERPROFILE%\.vinci` and `%LOCALAPPDATA%\Vinci` after it.

**An uninstall of version 0.5.1 or older deletes the Library and the settings.** Install the newest version first (below), then uninstall it. Versions up to 0.3.0 have no **Update** button: run the new setup file, over the old app.

## New versions

As in the [Mac app](MAC_ALPHA.md#new-versions): **Update** above **Settings** downloads the new setup file, and **Restart** closes the app and starts the setup. The setup shows its progress for about half a minute, and then the app opens again. Its **Cancel** is off, because a stop in the middle would leave no app. If the setup ends with an error all the same, run its file again: it is in `%USERPROFILE%\.vinci\updates`. SmartScreen does not stop it, because the app itself got the file, and not a browser. The work, the keys and the choice of a desktop icon stay.

## Data, keys and spend

- Work and keys: `%USERPROFILE%\.vinci` (or `VINCI_HOME`). Keys are plain files in `keys`, in the person's own profile folder.
- Logs: `%LOCALAPPDATA%\Vinci\Logs`.
- The Library and the settings: in the web view's own store, `%LOCALAPPDATA%\Vinci\WebView2`, for the Studio's fixed port 4312, as in the Mac app.
- Before a provider is connected, only the free test models run ($0). It is live when the person connects a provider, as in the Mac app.
- The person's own agents connect as in the Mac app: **Settings → Agents**.

## Limits

- Only an agent CLI with an `.exe` counts (for example Claude Code's own installer). npm's `.cmd` files run in `cmd.exe`, which reads text in the arguments as commands.
- No resident daemon: each start starts the daemon.
- x64 only. It has not been tried on Windows on Arm.

Bugs fixed (the first test run on Windows found the first three, 2026-12-24; no build was public before):

- Import of a `.volf` show always failed ("Access is denied"): Windows moves no folder onto an empty folder.
- Export of a show always failed: a `\` in each path was taken for a bad file name.
- A save could fail while the Studio read the same file. It now tries again for about 2 seconds (`vinci_olf.project.swap`).
- No provider answered on a computer whose Windows store has few certificate authorities (`CERTIFICATE_VERIFY_FAILED`). Found in a review on 2026-12-25; v0.2.0 to v0.3.0 have it, and nobody reported it.
- An uninstall deleted the Library and the settings, because the rule of the uninstaller named the folder of the web view's store. Each uninstall of v0.2.0 to v0.5.1 does it (2 of 2 in a test on 2026-12-26), and nobody reported it (COREPRODUC-997). An update to a newer version repairs the uninstaller too.

The full test suite is not in CI on Windows: many tests use Unix file modes, signals, or fake agents that are scripts. So a review agent on Windows is not tested.

## How it works

| Part | Where |
|------|-------|
| Shell | `apps/windows/VinciStudio.cs`: a WebView2 window on .NET Framework 4.8 (part of Windows). It starts the daemon and the Studio server with the same proof as the Mac shell: a nonce from the daemon, an HMAC from the Studio. A job object ends every child process with the app, also in a crash. |
| Python | The same hashed lock as the Mac app (`scripts/mac/python-bundle-runtime.lock.txt`, `uv --universal`), then the wheels of the release tarball. |
| Studio, skills | From the release tarball, so the Windows job runs no npm. |
| FFmpeg | `scripts/windows/build-ffmpeg.sh` compiles it on Linux with mingw-w64, from the source that the Mac app uses. LGPL: no x264. H.264 comes from Windows (`h264_mf`). |
| Setup | `scripts/windows/setup.iss` (Inno Setup 6). Each setup writes a new uninstall log (`UninstallLogMode=overwrite`), so the rules of an older version end with it. When a new version no longer has a file or folder outside `runtime`, `studio` and `skills`, name it in `[InstallDelete]`: no uninstall log knows it any more. A new folder there goes into `[Dirs]`, or an uninstall after an update leaves it empty. |
| Certificates | The engine trusts the authorities in the Windows store and the list of `certifi` (`vinci_daemon/desktop_boot.py`). Python sees only what the store has already, and a new computer has few authorities there. The agents that the engine starts keep their own certificates. |
| New versions | `vinci_daemon/updates.py` downloads and checks the setup file. The shell ends, and only then starts it with `/SILENT /NORESTART /RELAUNCH=1`: a setup cannot replace files of an app that runs. |

Build and test on Windows (Git Bash, .NET SDK, Inno Setup 6). For a release, use the Inno Setup line of the last release (6.7) or a newer one: a setup does not replace the uninstaller of a newer line, and that one cannot read the new log. The smoke test installs one setup two times, so it does not see a missing `UninstallLogMode`; `tests/test_updates.py` does.

```bash
bash scripts/windows/build-parts.sh   # Python with its packages, Node and the shell: they need no release file
bash scripts/windows/build-app.sh vinci-X.Y.Z.tar.gz <folder with ffmpeg.exe and ffprobe.exe>
pwsh scripts/windows/smoke-app.ps1 dist/windows/Vinci-Studio-X.Y.Z-x64-unsigned-setup.exe smoke
```

The smoke installs the setup file, starts the app twice (an image, a video that plays, Shows, a $0 receipt), checks that no process stays, lets the app update itself with the same setup file (`scripts/smoke-update.py`), and uninstalls it: the app is gone, and the store with the Library is still there. `release.yml` runs it on `windows-2025`; the artifact `windows-smoke` has the reports and screenshots.
