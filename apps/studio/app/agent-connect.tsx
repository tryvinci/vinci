"use client";

import { useEffect, useState } from "react";
import { copyText } from "../lib/copy";

const DOCS = "https://docs.tryvinci.com/agents";

/**
 * "Connect an agent" on Connect (COREPRODUC-777): the copy-paste setup of Claude Code, claude.ai and
 * Cursor for the Vinci MCP server. A host serves it at `<origin>/mcp` and signs the agent in with
 * the user's Vinci account (OAuth, no key); the local Studio points at the daemon's `/mcp`, and the
 * desktop app adds the token that its daemon wants (`GET /mcp/address`).
 *
 * Args (props):
 *   hosted: True inside a host (`doctor.host`): the page origin's `/mcp`, else the local daemon.
 */
export function AgentConnect({ hosted }: { hosted: boolean }) {
  // The origin is read after mount: the static export renders this page with no window.
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => {
    if (hosted) return setUrl(`${window.location.origin}/mcp`);
    // Bug fixed (first occurrence, 2026-12-24, every desktop app, 0 reports): the card always showed
    // port 4310 and no token, so an agent could not connect to the app.
    fetch("/vinci-api/mcp/address")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`${res.status}`))))
      .then((at: { url: string; token: string }) => {
        setUrl(at.url);
        setToken(at.token);
        if (at.token && new URL(at.url).port !== "4310")
          setCopied("Another program uses port 4310, so this address is only for this start. To keep one address, close that program and start Vinci again.");
      })
      .catch((err) => {
        console.warn("[connect] no agent address", String(err));
        setCopied("Vinci did not give its address. Reload the page to try again.");
      });
  }, [hosted]);
  const headers = { Authorization: `Bearer ${token}` };
  const config = JSON.stringify({ mcpServers: { vinci: token ? { url, headers } : { url } } }, null, 2);
  const claude = `claude mcp add --transport http vinci ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ""}`;
  const rows = [
    ["Claude Code", claude, hosted ? "Then run /mcp → vinci → Authenticate." : token ? "Keep this app open. The token works only on this computer." : ""],
    hosted ? ["claude.ai", url, "Settings → Connectors → Add custom connector, then paste this address."] : null,
    [hosted ? "Cursor" : "Cursor and other clients", config, `Put it in ~/.cursor/mcp.json.${hosted || token ? "" : " vinci mcp print-config prints it."}`],
  ].filter(Boolean) as [string, string, string][];
  const copy = (name: string, text: string) =>
    copyText(text).then(
      () => {
        console.info("[connect] agent setup copied", { name, url });
        setCopied(`Copied the ${name} setup.`);
      },
      (err) => setCopied(`Could not copy: ${err instanceof Error ? err.message : String(err)}`),
    );
  return (
    <div className="connect-sheet agent-connect" data-testid="agent-connect">
      <span className="kind">Agent</span>
      <strong>Connect an agent</strong>
      <p className="muted">
        {hosted
          ? "Your agent uses this Studio. It signs in with your Vinci account: no key."
          : "Your agent uses this Studio on this computer."}{" "}
        {hosted ? "Runs use your credits, or your own account." : "Runs use your provider keys."} The agent gets the price before it runs.
      </p>
      {rows.map(([name, text, note]) => (
        <div className="agent-row" key={name} data-agent={name}>
          <label>{name}</label>
          <pre className="agent-snippet">{text}</pre>
          <div className="file-row">
            <button className="ghost" type="button" disabled={!url} onClick={() => void copy(name, text)}>
              Copy
            </button>
            {note ? <small className="muted">{note}</small> : null}
          </div>
        </div>
      ))}
      <p className="muted">
        <a href={DOCS} target="_blank" rel="noreferrer">Agent setup docs</a>
      </p>
      <p className="log" role="status">{copied}</p>
    </div>
  );
}
