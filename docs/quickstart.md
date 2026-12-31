# Quickstart

Needs Python 3.12+, Node 20+ (22.18+ for `make test`), and `ffmpeg`/`ffprobe` (`sudo apt-get install -y ffmpeg` or `brew install ffmpeg`).

```bash
python3 -m venv .venv && source .venv/bin/activate
make install
make test && make conformance && make lint
```

## Studio (frontend)

`@tryvinci/cli` is unpublished — use the repo wrapper, not the npm registry:

```bash
./scripts/vinci init --demo
./scripts/vinci studio
```

That starts `vinci-daemon` on `:4310` and TypeScript Studio on `:4311` (the HTML `/studio` page is a deprecated fallback). No account. Mock generations stay $0. `--html` still skips Next, but that page gets no new features.

Both keep running after the command ends. `./scripts/vinci stop` stops the daemon and the Studio that `vinci` started: it records each one in `$VINCI_HOME/run/` (default `~/.vinci/run/`) and stops the whole process group. A daemon that is still answering a request, such as a running job, stays up, and the command says so and exits 1: wait, or run `./scripts/vinci stop --force`. A daemon or Studio that you started another way (for example `make dev`) is named but not stopped.

Bring your own key: in Studio, open **Settings** (the gear at the bottom of the rail), then **Connect**, and paste a Wavespeed / Google / fal / ElevenLabs / Cloudflare / MCP secret (or an env var name). Named MCP (`mcp_<slug>`) takes a URL plus an optional bearer. Higgsfield and Magnific also offer **Sign in**, which runs OAuth against their MCP servers and stores tokens under `~/.vinci/keys` (mode 0600) or the OS keychain. Live HTTP stays off until `VINCI_ALLOW_LIVE_SPEND=1`. Supercomputer, 3D, and Collab stay first-party pages in the search (the icon in the top bar, or Ctrl+K). They are not rail icons.

Phone, tablet or another computer: open **Settings**, then **Phone**, turn on **Open on my phone**, and point the camera of the phone at the code. `./scripts/vinci studio --lan` does the same and prints the link. The code lets in one device, for 10 minutes. The device then stays signed in while you use it at least once in 30 days, and **Remove** in the list takes it out (**Sign out all devices** takes out all of them). The computer must be on, with Vinci open.

In the same network the connection is HTTP, which is not encrypted: use it only in a network that you trust. With [Tailscale](https://tailscale.com) on both devices, choose **Tailscale**: that connection is encrypted and also works away from home. **Set up HTTPS** there gives your Studio an `https://` address in your own Tailscale network, so the microphone of your phone works too. The firewall of the computer can ask about it, and it names **Python**, which Vinci runs on: press **Allow**. After **Cancel** no phone comes in until you allow Python in Windows Security, then **Firewall & network protection**. The HTTPS address of Tailscale needs no such permission.

Or `make demo` / `python3 -m vinci_harness demo`. `make clone-smoke` is the archived-tree proof (CLI + `POST /runs` + MCP image/video + `podcast-to-shorts` + skill installs + Studio + `find` + loopback MCP provider `mcp:png:v1`/`mcp:mp4:v1` at `$0`).

Same skill via HTTP and MCP:

```bash
curl -sS -X POST http://127.0.0.1:4310/runs \
  -H 'content-type: application/json' \
  -d '{"skill":"@tryvinci/image-generate","inputs":{"prompt":"a red cube"}}'

curl -sS -X POST http://127.0.0.1:4310/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"vinci.image_generate","arguments":{"prompt":"a red cube","max_cost":1}}}'
```

No hosted tenancy, no credits ledger. Live provider HTTP stays off unless `VINCI_ALLOW_LIVE_SPEND=1`.

CLI equivalent: `vinci providers add wavespeed --from-file /path/to/key` or `--from-env WAVESPEED_API_KEY` stores a ref, never a raw key in git. Magnific sometimes undercuts direct API prices — Vinci markets transparency, choice, and a $0 monthly floor, never "always cheaper."
