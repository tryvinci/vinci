# Security

## Disclosure

Report vulnerabilities to the Vinci maintainers via GitHub private vulnerability reporting on `tryvinci/vinci` (when available) or to the org owners. Do not file public issues for secret leaks or RCE.

## Secrets

- Providers declare **secret names**, never values.
- `vinci-core` resolves keychain → `$VINCI_HOME/keys/` (mode 0600) → environment → `~/.vinci/config.toml` references.
- Studio and `vinci providers add --from-file` persist values locally; config.toml stores `file:keys/NAME` or `keychain`, never the raw key.
- MCP OAuth tokens live in the same key store (`MCP_OAUTH_<SLUG>`). The browser callback receives an authorization code, not the token. `config.toml`, logs, receipts, and MCP payloads stay free of token material. On a public host set `VINCI_PUBLIC_BASE_URL` so the OAuth callback cannot follow a forged `Host` header.
- Without `VINCI_BRIDGE_TOKEN` the daemon answers only names of this computer and its network. It checks `Origin`, `Host` and `X-Forwarded-Host` (the name that the browser used at the Studio's port). For other names of your own (a tailnet name, `mac.fritz.box`, an office name, a reverse proxy), set `VINCI_ALLOWED_HOSTS` to the names, with a comma between them, or the daemon answers 403. IP addresses of your network and `.local`, `.lan` and `.home` names work without it. Bug fixed (COREPRODUC-928, first occurrence, found in a review on 2026-12-23, 0 reports): a website that pointed its own name at this computer and at the port of a `vinci studio` could read the shows there, and with the built Studio a website's request without a body also reached the daemon. The Mac and Windows apps were not affected: they have a token, a session cookie and a fixed host.
- Settings > Phone and `vinci studio --lan` let in only devices that gave a one-time code of this computer (`vinci_daemon/phone.py`). In the same network that connection is HTTP: somebody who can read the traffic of the network can read it, also the cookie of the device. Use it in a network that you trust, or over Tailscale. A device can do what the Studio on the computer can do, also paid runs, but it cannot let in another device. **Remove** and **Sign out all devices** count from the next request of a device (a download that runs goes on to its end). **Set up HTTPS** adds one entry of `tailscale serve` for the door: only your tailnet reaches it, not the internet, and a device needs a code there too.
- Secrets must not appear in job records, receipts, logs, MCP payloads, or git.
- The provider conformance suite fails a plugin that logs a configured key.

## Supply chain

- Skill manifests declare permissions (`network`, `fs`, `subprocess`, `gpu`) and estimated cost. Inspect before install.
- Treat third-party skill and MCP tool descriptions as untrusted.
- Catalog refreshes are reviewable PRs, not live mutations.
- The Mac and Windows apps update themselves from the GitHub releases of `tryvinci/vinci`, over HTTPS and only when the person presses **Update**. They check the SHA-256 of the file against `SHA256SUMS` of the same release. The files have no signature yet, so the trust is in GitHub and in the people who can publish a release there. To find a new version, an app reads `SHA256SUMS` of the newest release once an hour and sends nothing about the person.

## Scope

This project does not implement Vinci Platform tenancy, hosted vaults, or payment ledgers. Those stay in the proprietary product.
