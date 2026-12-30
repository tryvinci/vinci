# @tryvinci/cli

Bin name: `vinci`. Talks to `vinci-daemon` over HTTP.

```
vinci init --demo
vinci studio
vinci studio --lan --no-open   # also for your phone: prints a link with a one-time code (Settings > Phone)
vinci studio --dev    # next dev even when a built Studio (dist/studio-bundle, .next/BUILD_ID) is newer than apps/studio
                      # first match: dist/studio-bundle, then next start (make build-studio), then next dev --turbopack
                      # VINCI_STUDIO_NO_TURBOPACK=1: webpack next dev
vinci stop            # the daemon and Studio that vinci started; --force also kills a busy daemon
vinci providers add wavespeed --from-file ./key.txt
vinci olf validate -C packages/olf/conformance/tidewatch   # OLF movie engine; runs Python, no daemon
```
