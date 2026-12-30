#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DAEMON = process.env.VINCI_DAEMON_URL || "http://127.0.0.1:4310";
const PORT = process.env.VINCI_DAEMON_PORT || "4310";
const STUDIO_PORT = process.env.VINCI_STUDIO_PORT || "4311";
// The servers this CLI starts, one JSON file each ({pid, url}), for `vinci stop`. Same home as the
// daemon (vinci_core.paths.default_home).
const HOME = process.env.VINCI_HOME ? resolve(process.env.VINCI_HOME.replace(/^~(?=$|\/)/, homedir())) : join(homedir(), ".vinci");
const RUN_DIR = join(HOME, "run");
type Server = "daemon" | "studio";

function usage(): never {
  console.log(`vinci — open-source generative media runtime

Usage:
  vinci init [--demo]
  vinci doctor
  vinci providers add <name> [--from-env NAME] [--from-file PATH] [--extra-from-env NAME] [--extra-from-file PATH] [--url URL] [--account-id ID] [--label NAME] [--authorize-url URL]
  vinci providers connect <higgsfield|magnific|url>
  vinci providers list|test|remove <name>
  vinci models [--capability t2i] [--max-price 0.10]
  vinci run <skill|workflow.yaml> [--input JSON] [--max-cost N] [--prefer cheapest]
  vinci jobs [list|get <id>|approve <runId>|cancel <runId>|logs <runId>]
  vinci skills search|inspect|list|add <query|dir>
  vinci cost [report --by skill|provider|day]
  vinci catalog refresh
  vinci find <query>
  vinci sheets sync
  vinci mcp print-config
  vinci studio [--lan] [--host HOST] [--port PORT] [--html] [--no-open] [--dev]
  vinci stop [--force]   (stop the daemon and Studio that vinci started; --force also kills a busy daemon)
  vinci olf validate|resolve <shot>|status|render <shot>|review <take>|select <shot> [-C PROJECT]   (OLF movie engine)
`);
  process.exit(1);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || cmd === "-h" || cmd === "--help") usage();

  if (cmd === "mcp" && argv[1] === "print-config") {
    process.stdout.write(
      JSON.stringify({ mcpServers: { vinci: { url: `${DAEMON}/mcp` } } }, null, 2) + "\n",
    );
    return;
  }

  if (cmd === "studio") {
    await runStudio(argv);
    return;
  }

  if (cmd === "stop") {
    process.exitCode = await runStop(argv.includes("--force"));
    return;
  }

  if (cmd === "olf") {
    // OLF movie engine (packages/olf): Python, local runtime, no daemon. Exit code passes through.
    const child = spawn("python3", ["-m", "vinci_olf", ...argv.slice(1)], { stdio: "inherit" });
    child.on("error", (err) => {
      // No python3 on PATH: one line instead of an unhandled 'error' event and a stack trace.
      process.stderr.write(`vinci olf: cannot start python3 (${err.message}). Install Python 3.11 or newer, then run make install.\n`);
      process.exit(2);
    });
    child.on("exit", (code) => process.exit(code ?? 1));
    return;
  }

  await ensureDaemon();

  if (cmd === "init") {
    print(await post("/init", { demo: argv.includes("--demo") }));
    return;
  }
  if (cmd === "doctor") {
    print(await get("/doctor"));
    return;
  }
  if (cmd === "providers") {
    const sub = argv[1];
    if (sub === "connect") {
      const target = argv[2];
      if (!target) usage();
      const presets: Record<string, { id: string; label: string }> = {
        higgsfield: { id: "mcp_higgsfield", label: "Higgsfield" },
        magnific: { id: "mcp_magnific", label: "Magnific" },
      };
      const preset = presets[target];
      const id = preset?.id || flag(argv, "--id") || "mcp";
      print(
        await post("/providers", {
          id,
          url: preset ? undefined : target,
          label: preset?.label || flag(argv, "--label"),
        }),
      );
      const started = (await post(`/providers/${encodeURIComponent(id)}/oauth`, {})) as {
        mode?: string;
        authorize_url?: string;
        hint?: string;
      };
      print(started);
      if (started.mode === "oauth" && started.authorize_url) {
        console.log(started.authorize_url);
        for (let i = 0; i < 60; i += 1) {
          await delay(1000);
          const rows = (await get("/providers")) as Record<string, { auth_state?: string }>;
          if (rows[id]?.auth_state === "connected") {
            console.log(`${id} connected`);
            return;
          }
        }
        console.log("still waiting for sign-in");
      }
      return;
    }
    if (sub === "add") {
      const fromFile = flag(argv, "--from-file");
      const extraFile = flag(argv, "--extra-from-file");
      const secret = fromFile ? readFileSync(fromFile, "utf8").trim() : undefined;
      const extraSecret = extraFile ? readFileSync(extraFile, "utf8").trim() : undefined;
      print(
        await post("/providers", {
          id: argv[2],
          from_env: flag(argv, "--from-env"),
          secret,
          extra_from_env: flag(argv, "--extra-from-env"),
          extra_secret: extraSecret,
          url: flag(argv, "--url"),
          account_id: flag(argv, "--account-id"),
          label: flag(argv, "--label"),
          authorize_url: flag(argv, "--authorize-url"),
        }),
      );
      return;
    }
    if (sub === "remove") {
      print(await del(`/providers/${argv[2]}`));
      return;
    }
    if (sub === "test") {
      const all = (await get("/providers")) as Record<string, unknown>;
      const name = argv[2];
      print(name ? (all[name] ?? { error: "unknown provider", id: name }) : all);
      return;
    }
    print(await get("/providers"));
    return;
  }
  if (cmd === "models") {
    const q = new URLSearchParams();
    const capability = flag(argv, "--capability");
    const maxPrice = flag(argv, "--max-price");
    if (capability) q.set("capability", capability);
    if (maxPrice) q.set("max_price", maxPrice);
    print(await get(`/models?${q.toString()}`));
    return;
  }
  if (cmd === "run") {
    const target = argv[1];
    if (!target) usage();
    const inputRaw = flag(argv, "--input") || "{}";
    let inputs: unknown;
    try {
      inputs = JSON.parse(inputRaw);
    } catch {
      inputs = { prompt: inputRaw };
    }
    const maxCost = flag(argv, "--max-cost");
    const prefer = flag(argv, "--prefer");
    const body: Record<string, unknown> = { inputs, preference: prefer || undefined };
    if (isWorkflowFile(target)) body.workflow_path = resolve(target);
    else body.skill = target;
    if (maxCost) body.max_cost = Number(maxCost);
    const run = (await post("/runs", body)) as {
      id?: string;
      state?: string;
      awaiting_reason?: string;
      estimate?: { total?: number; nodes?: { model_id: string }[] };
      asset_uris?: string[];
      job_uris?: string[];
      receipt_uris?: string[];
    };
    const model = run.estimate?.nodes?.[0]?.model_id;
    const total = run.estimate?.total;
    if (model !== undefined) {
      console.log(`this run ≈ $${total ?? 0} via ${model}`);
    }
    for (const uri of run.asset_uris || []) console.log(uri);
    for (const uri of run.job_uris || []) console.log(uri);
    for (const uri of run.receipt_uris || []) console.log(uri);
    if (run.state === "awaiting_approval") {
      const reason = run.awaiting_reason ? `: ${run.awaiting_reason}` : "";
      console.log(`awaiting approval${reason}`);
      console.log(`vinci jobs approve ${run.id ?? "<runId>"}`);
    }
    print(run);
    return;
  }
  if (cmd === "jobs") {
    const sub = argv[1] || "list";
    if (sub === "get") print(await get(`/jobs/${argv[2]}`));
    else if (sub === "approve") print(await post(`/runs/${argv[2]}/approve`, {}));
    else if (sub === "cancel") print(await post(`/runs/${argv[2]}/cancel`, {}));
    else if (sub === "logs") print(await get(`/events?run_id=${argv[2]}`));
    else print(await get("/jobs"));
    return;
  }
  if (cmd === "skills") {
    const sub = argv[1] || "list";
    if (sub === "add") {
      const dir = argv[2];
      if (!dir) usage();
      print(await post("/skills/install", { path: dir }));
      return;
    }
    if (sub === "search") {
      print(await get(`/skills?q=${encodeURIComponent(argv.slice(2).join(" "))}`));
      return;
    }
    if (sub === "inspect") {
      print(await get(`/skills?q=${encodeURIComponent(argv[2] || "")}`));
      return;
    }
    print(await get("/skills"));
    return;
  }
  if (cmd === "cost") {
    print(await get(`/cost/report?by=${encodeURIComponent(flag(argv, "--by") || "provider")}`));
    return;
  }
  if (cmd === "catalog" && argv[1] === "refresh") {
    print(await post("/catalog/refresh", {}));
    return;
  }
  if (cmd === "find") {
    const q = argv.slice(1).join(" ");
    print(await get(`/find?q=${encodeURIComponent(q)}`));
    return;
  }
  if (cmd === "sheets") {
    if (argv[1] !== "sync") usage();
    const res = await fetch(DAEMON + "/integrations/gsheet/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const body = (await res.json()) as { detail?: string };
    if (!res.ok) {
      console.error(typeof body.detail === "string" ? body.detail : JSON.stringify(body));
      process.exit(1);
    }
    print(body);
    return;
  }
  usage();
}

/**
 * Start the daemon and open Studio: the TypeScript Studio on :4311 when it can start, else the
 * deprecated daemon HTML page at /studio (with a warning naming the fix).
 *
 * Args (argv flags): --lan opens the Studio for a phone or another computer and prints the link with a
 * one-time code (Settings > Phone does the same); --no-open skips the browser;
 * --html forces the HTML page; --port / --host override the daemon address; --dev (or
 * VINCI_STUDIO_DEV=1) runs `next dev` even when a built Studio exists.
 *
 * The daemon and the Studio start at the same time: the Studio only needs the daemon URL.
 */
async function runStudio(argv: string[]): Promise<void> {
  const lan = argv.includes("--lan");
  const noOpen = argv.includes("--no-open");
  const htmlOnly = argv.includes("--html");
  const port = flag(argv, "--port") || PORT;
  const host = flag(argv, "--host") || "127.0.0.1";
  const openHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const base = process.env.VINCI_DAEMON_URL || `http://${openHost}:${port}`;
  let spawnedStudioPid: number | undefined;
  const studioAsk = htmlOnly
    ? Promise.resolve(false)
    : ensureStudioTs(base, STUDIO_PORT, argv.includes("--dev"), host, (pid) => {
        spawnedStudioPid = pid;
      });
  const [daemonResult, studioResult] = await Promise.allSettled([
    ensureDaemon({ host, port, url: base }),
    studioAsk,
  ]);
  if (daemonResult.status === "rejected") {
    // Clean up a Studio process we just spawned if the daemon failed to start.
    if (spawnedStudioPid) {
      signal(spawnedStudioPid, "SIGTERM");
      try {
        rmSync(join(RUN_DIR, "studio.json"), { force: true });
      } catch {
        /* ignore */
      }
    }
    throw daemonResult.reason;
  }
  const tsUp = studioResult.status === "fulfilled" ? studioResult.value : false;
  const htmlUrl = `${base.replace(/\/$/, "")}/studio`;
  const tsUrl = `http://${openHost}:${STUDIO_PORT}`;
  const studioUrl = tsUp ? tsUrl : htmlUrl;
  console.log(`Vinci Studio → ${studioUrl}`);
  console.log(`Vinci Studio (HTML, deprecated) → ${htmlUrl}`);
  if (studioUrl === htmlUrl) {
    const fix = htmlOnly
      ? "Drop --html"
      : "Install Node 20+ and run from a clone with apps/studio";
    console.warn(
      `Warning: the HTML Studio at /studio is deprecated and gets no new features. ${fix} to use the TypeScript Studio on :${STUDIO_PORT}.`,
    );
  }
  if (lan) await openForPhone(base, tsUp);
  if (host === "0.0.0.0") {
    for (const lanUrl of lanStudioUrls(port)) console.log(`Vinci Studio (LAN) → ${lanUrl}`);
    if (studioUrl === tsUrl) {
      for (const lanUrl of lanStudioUrls(STUDIO_PORT)) {
        console.log(`Vinci Studio (LAN TS) → ${lanUrl.replace(/\/studio$/, "")}`);
      }
    }
    console.warn("Warning: --host 0.0.0.0 has no password: each device of this network can use your Studio, also paid models. --lan asks for a code.");
  }
  if (noOpen) return;
  openBrowser(studioUrl);
}

/**
 * Open the Studio for a phone or another computer (vinci_daemon/phone.py, COREPRODUC-1117), and print where and the
 * one-time code. Both servers stay on this computer: the daemon lets in only a device with a code.
 *
 * Bug fixed (since the first version of --lan, 0 reports): --lan opened both servers to the whole network with no password.
 */
async function openForPhone(daemon: string, studioUp: boolean): Promise<void> {
  if (!studioUp) throw new Error("--lan needs the Studio, and it did not start.");
  const ask = async (path: string, body: object) => {
    const res = await fetch(`${daemon}/phone${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.status === 404) throw new Error("A daemon of an older version runs here: vinci stop, then try again.");
    if (!res.ok) throw new Error(`--lan: ${await res.text()}`);
    return res.json();
  };
  const door = (await ask("", { on: true, studio: Number(STUDIO_PORT) })) as { error: string; addresses: { url: string; kind: string }[] };
  if (door.error || !door.addresses.length) throw new Error(`--lan: ${door.error || "this computer is in no network now"}`);
  const { code } = (await ask("/code", {})) as { code: string };
  for (const { url, kind } of door.addresses) console.log(`On your phone (${kind === "home" ? "same network" : "Tailscale"}) → ${url}/pair#${code}`);
  console.log(`Code: ${code}. It lets in one device, for 10 minutes. More devices, and off: Settings > Phone in the Studio.`);
  console.log("In the same network the connection is not encrypted: use it only in a network that you trust.");
}

/**
 * Start the TypeScript Studio on `port` unless it already answers.
 *
 * A built Studio starts in well under a second; `next dev` compiles the first page (many
 * seconds). So this runs, first match wins: the standalone bundle (`dist/studio-bundle/server.js`,
 * from scripts/mac/prepare-studio-bundle.sh), then `next start` (apps/studio/.next/BUILD_ID from
 * `next build`, e.g. `make build-studio`), then `next dev --turbopack` (VINCI_STUDIO_NO_TURBOPACK=1:
 * webpack). A build is used only when it is newer than every Studio source
 * file, so a pull or an edit never serves an old Studio. Each proxies /vinci-api to `daemonUrl`.
 *
 * Args:
 *   daemonUrl: the daemon base URL the Studio proxies to.
 *   port: the Studio port.
 *   dev: run `next dev` even when a built Studio exists (also VINCI_STUDIO_DEV=1).
 *
 * Returns: whether the Studio answers within ~8 s.
 */
async function ensureStudioTs(
  daemonUrl: string,
  port: string,
  dev: boolean,
  bindHost = "127.0.0.1",
  onSpawn?: (pid: number | undefined) => void,
): Promise<boolean> {
  const probeHost = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost;
  const tsUrl = `http://${probeHost}:${port}`;
  if (await pageUp(tsUrl)) return true;
  const here = dirname(fileURLToPath(import.meta.url));
  const studioDir = resolve(here, "../../studio");
  const bundleJs = resolve(here, "../../../dist/studio-bundle/server.js");
  const useDev = dev || process.env.VINCI_STUDIO_DEV === "1";
  const source = useDev ? 0 : newestMtime(studioDir);
  const fresh = (built: string) => !useDev && existsSync(built) && statSync(built).mtimeMs > source;
  let launch: [cmd: string, args: string[], cwd: string, mode: string] | undefined;
  if (fresh(bundleJs)) {
    launch = [process.execPath, [bundleJs], dirname(bundleJs), "bundle"];
  } else if (existsSync(resolve(studioDir, "package.json"))) {
    const mode = fresh(resolve(studioDir, ".next/BUILD_ID")) ? "start" : "dev";
    // Turbopack dev (COREPRODUC-848, measured 2026-12-15, Next 15.5.24, M-series Mac): spawn to
    // first GET / 200 in 3.5-3.7 s vs 4.8-10.6 s for webpack; clean compile, all /_next chunks 200,
    // /vinci-api rewrite works. VINCI_STUDIO_NO_TURBOPACK=1 falls back to webpack.
    const turbo = mode === "dev" && process.env.VINCI_STUDIO_NO_TURBOPACK !== "1" ? ["--turbopack"] : [];
    launch = ["npx", ["next", mode, ...turbo, "-p", port, "-H", bindHost], studioDir, `next ${mode}${turbo.length ? " --turbopack" : ""}`];
  }
  if (!launch) return false;
  const [cmd, args, cwd, mode] = launch;
  console.log(`vinci: starting the Studio (${mode}${mode.startsWith("next dev") ? "; make build-studio starts it in under a second" : "; --dev for next dev"})`);
  const child = spawn(cmd, args, {
    cwd,
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      VINCI_DAEMON_URL: daemonUrl,
      VINCI_STUDIO_USE_REWRITE: "1",
      PORT: port,
      // Bind loopback by default; 0.0.0.0 only with --lan / --host 0.0.0.0 so the /vinci-api
      // proxy never exposes the local daemon to the LAN unexpectedly.
      HOSTNAME: bindHost,
    },
  });
  child.unref();
  onSpawn?.(child.pid);
  remember("studio", child.pid, tsUrl);
  for (let i = 0; i < 320; i++) {
    await delay(25);
    if (await pageUp(tsUrl)) return true;
  }
  return false;
}

/**
 * The newest modification time (ms) under `dir`, skipping build output and dependencies.
 *
 * Returns: 0 when `dir` is missing; Infinity on a read error (then no build counts as fresh).
 */
function newestMtime(dir: string, includeSelf = false): number {
  // Build output, dependencies, and files Next.js or tsc rewrite on their own.
  const skip = new Set(["node_modules", ".next", "out", "e2e", "test-results", "next-env.d.ts", "tsconfig.tsbuildinfo"]);
  try {
    // Include source subdirectory mtimes (app/, lib/, public/) so deleting a source file
    // invalidates an older build, while top-level .next/tsbuildinfo creation does not.
    let newest = includeSelf ? statSync(dir).mtimeMs : 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name) || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      newest = Math.max(newest, entry.isDirectory() ? newestMtime(path, true) : statSync(path).mtimeMs);
    }
    return newest;
  } catch {
    return existsSync(dir) ? Infinity : 0;
  }
}

/** Record a server this CLI started, so `vinci stop` can find it. A failure only warns. */
function remember(name: Server, pid: number | undefined, url: string): void {
  if (!pid) return;
  try {
    mkdirSync(RUN_DIR, { recursive: true });
    writeFileSync(join(RUN_DIR, `${name}.json`), JSON.stringify({ pid, url }) + "\n");
  } catch (err) {
    console.warn(`vinci: cannot record the ${name} in ${RUN_DIR} (${String(err)}); vinci stop will not find it`);
  }
}

/**
 * Stop the Studio and the daemon that `vinci` started (`$VINCI_HOME/run/*.json`). Each gets SIGTERM
 * to its process group (`npx next dev` has children), only while its server still answers, so a
 * pid that the OS gave to another program is never signalled. The Studio gets SIGKILL after 10 s;
 * the daemon only with `force`, because SIGTERM waits for open requests and a job can be paid.
 *
 * Returns:
 *   The exit code: 1 when a recorded server is still up, else 0.
 */
async function runStop(force: boolean): Promise<number> {
  let code = 0;
  let said = false;
  for (const name of ["studio", "daemon"] as Server[]) {
    const file = join(RUN_DIR, `${name}.json`);
    if (!existsSync(file)) continue;
    said = true;
    let rec: { pid?: number; url?: string } = {};
    try {
      rec = JSON.parse(readFileSync(file, "utf8")) as typeof rec;
    } catch {
      // a broken record: drop it below
    }
    const probe = rec.url && (name === "daemon" ? `${rec.url.replace(/\/$/, "")}/healthz` : rec.url);
    if (!rec.pid || !probe || !(await pageUp(probe))) {
      console.log(`${name}: not running (removed the old record)`);
      rmSync(file, { force: true });
      continue;
    }
    signal(rec.pid, "SIGTERM");
    let down = await stopsAnswering(probe, 10_000);
    if (!down && (name === "studio" || force)) {
      signal(rec.pid, "SIGKILL");
      down = await stopsAnswering(probe, 5_000);
    }
    if (down) {
      console.log(`stopped ${name} (pid ${rec.pid}, ${rec.url})`);
      rmSync(file, { force: true });
    } else {
      console.log(`${name} (pid ${rec.pid}, ${rec.url}) is still finishing open requests, such as a running job. Run vinci stop --force to kill it.`);
      code = 1;
    }
  }
  // A server that answers with no record was started some other way (make dev, another terminal).
  const daemonUrl = DAEMON.replace(/\/$/, "");
  for (const [name, probe, url] of [
    ["daemon", `${daemonUrl}/healthz`, daemonUrl],
    ["studio", `http://127.0.0.1:${STUDIO_PORT}`, `http://127.0.0.1:${STUDIO_PORT}`],
  ] as const) {
    if (!existsSync(join(RUN_DIR, `${name}.json`)) && (await pageUp(probe))) {
      console.log(`${name} at ${url} was not started by vinci: stop it where it runs (Ctrl+C there).`);
      said = true;
    }
  }
  if (!said) console.log("nothing to stop: vinci started no daemon or Studio that is still running");
  return code;
}

/** Send `sig` to the process group of `pid` (POSIX), or end its process tree (Windows). */
function signal(pid: number, sig: NodeJS.Signals): void {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/t", ...(sig === "SIGKILL" ? ["/f"] : [])], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, sig); // a detached child leads its own process group
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // already gone
    }
  }
}

/** Wait up to `ms` for `url` to stop answering. */
async function stopsAnswering(url: string, ms: number): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 250) {
    if (!(await pageUp(url))) return true;
    await delay(250);
  }
  return !(await pageUp(url));
}

async function pageUp(url: string): Promise<boolean> {
  try {
    const res = await fetch(url);
    return res.ok;
  } catch {
    return false;
  }
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i >= 0) return argv[i + 1];
  const prefix = `${name}=`;
  const hit = argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function isWorkflowFile(value: string): boolean {
  return value.endsWith(".yaml") || value.endsWith(".yml");
}

async function get(path: string): Promise<unknown> {
  const res = await fetch(DAEMON + path);
  return res.json();
}

async function post(path: string, body: unknown): Promise<unknown> {
  const res = await fetch(DAEMON + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function del(path: string): Promise<unknown> {
  const res = await fetch(DAEMON + path, { method: "DELETE" });
  return res.json();
}

function print(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

/**
 * Reuse a running daemon (one ~1 ms `/healthz` call) or start one and wait for it.
 *
 * A started daemon gets this process's environment, so `VINCI_IDLE_EXIT_SECONDS` makes it a
 * resident daemon that exits by itself once idle with no job running (COREPRODUC-843).
 * Logs go to stderr and only with `VINCI_DEBUG=1`, so command output stays clean.
 *
 * Args:
 *   opts: Daemon host, port and base URL; default `127.0.0.1`, `VINCI_DAEMON_PORT`, `VINCI_DAEMON_URL`.
 */
async function ensureDaemon(opts?: { host?: string; port?: string; url?: string }): Promise<void> {
  const url = opts?.url || DAEMON;
  const debug = process.env.VINCI_DEBUG === "1";
  if (await healthy(url)) {
    if (debug) console.error(`[vinci] reusing the warm daemon at ${url}`);
    return;
  }
  const host = opts?.host || "127.0.0.1";
  const port = opts?.port || PORT;
  const idle = process.env.VINCI_IDLE_EXIT_SECONDS || "";
  if (debug) console.error(`[vinci] starting a daemon at ${url}${idle ? ` (idle exit after ${idle}s)` : ""}`);
  const child = spawn("python3", ["-m", "vinci_daemon", "--host", host, "--port", port], {
    detached: true,
    stdio: "ignore",
    env: process.env, // passes VINCI_IDLE_EXIT_SECONDS through when set
  });
  child.unref();
  remember("daemon", child.pid, url);
  for (let i = 0; i < 240; i++) {
    await delay(25); // 240 x 25 ms: the same ~6 s limit, but no 150 ms wait after the daemon is up
    if (await healthy(url)) return;
  }
  throw new Error(`daemon did not start at ${url}`);
}

async function healthy(url: string = DAEMON): Promise<boolean> {
  try {
    const res = await fetch(`${url}/healthz`);
    return res.ok;
  } catch {
    return false;
  }
}

function openBrowser(url: string): void {
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    spawn(opener, args, { detached: true, stdio: "ignore" }).unref();
  } catch {
    console.log("Open that URL in a browser if the OS opener is missing.");
  }
}

function lanStudioUrls(port: string): string[] {
  const out: string[] = [];
  for (const rows of Object.values(networkInterfaces())) {
    for (const row of rows || []) {
      if (row.internal) continue;
      const family = String(row.family);
      if (family === "IPv4" || family === "4") {
        out.push(`http://${row.address}:${port}/studio`);
      }
    }
  }
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  process.exit(1);
});
