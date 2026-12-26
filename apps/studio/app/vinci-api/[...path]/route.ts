import { NextRequest, NextResponse } from "next/server";
import { PROXY_HEADER_ALLOWLIST, denyProxy } from "../../../lib/proxy-guard";

export const runtime = "nodejs";

const daemonBase = () => (process.env.VINCI_DAEMON_URL || "http://127.0.0.1:4310").replace(/\/$/, "");
const bridgeToken = () => process.env.VINCI_BRIDGE_TOKEN || "";

async function proxy(req: NextRequest, pathSegments: string[]): Promise<NextResponse> {
  try {
  const rewrite = process.env.VINCI_STUDIO_USE_REWRITE === "1";
  const denied = rewrite ? null : denyProxy(req);
  if (denied) {
    return NextResponse.json({ detail: denied.detail }, { status: denied.status });
  }
  const path = pathSegments.map((p) => encodeURIComponent(p)).join("/");
  const target = `${daemonBase()}/${path}${req.nextUrl.search}`;
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (!PROXY_HEADER_ALLOWLIST.has(lower)) return;
    headers.set(key, value);
  });
  // Without a bridge token the daemon itself refuses a website, by these two (bridge_auth.py, COREPRODUC-928).
  headers.set("x-forwarded-host", req.headers.get("host") || "");
  const origin = req.headers.get("origin");
  if (origin) headers.set("origin", origin);
  const token = bridgeToken();
  if (!token && !rewrite) {
    return NextResponse.json({ detail: "daemon bridge not configured" }, { status: 503 });
  }
  if (token) headers.set("authorization", `Bearer ${token}`);
  const init: RequestInit & { duplex?: "half" } = {
    method: req.method,
    headers,
    redirect: "manual",
  };
  const read = req.method === "GET" || req.method === "HEAD";
  // A read ends when the browser stops it. Bug fixed (each video that a browser left in the middle, since 2026-10-09, found on
  // 2026-12-26 with 40 videos of 9 MB, 0 reports, COREPRODUC-991): without a signal, the fetch of Next.js keeps a second copy
  // of each answer. That copy held the connection to the daemon open, with 1 MB or more of network memory. After some visits
  // of a page with videos, the network of the whole computer was slow. A write goes on without the browser, as before.
  if (read) init.signal = req.signal;
  else {
    init.body = req.body;
    init.duplex = "half";
  }
  // The daemon closes an idle connection after a few seconds. A read that met that moment asks once more; a write never does.
  const upstream = await fetch(target, init).catch((err) => (read ? fetch(target, init) : Promise.reject(err)));
  const outHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "transfer-encoding" || lower === "content-encoding" || lower === "content-length") {
      return;
    }
    outHeaders.set(key, value);
  });
  return new NextResponse(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
  } catch (err) {
    if (err !== req.signal.reason) // else the browser left before the answer
      console.warn("[proxy] the daemon does not answer", { path: req.nextUrl.pathname, error: String((err as Error)?.cause || err) });
    return NextResponse.json({ detail: "Vinci does not answer. Check that it runs, then try again." }, { status: 503 });
  }
}

type RouteCtx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: RouteCtx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}

export async function POST(req: NextRequest, ctx: RouteCtx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}

export async function PATCH(req: NextRequest, ctx: RouteCtx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}

export async function PUT(req: NextRequest, ctx: RouteCtx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}

export async function DELETE(req: NextRequest, ctx: RouteCtx) {
  const { path } = await ctx.params;
  return proxy(req, path);
}
