import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));

// `npm run build:static` writes plain files to out/ for a host that serves this Studio (Vinci
// Platform) under VINCI_STUDIO_BASE_PATH and answers /vinci-api itself. pageExtensions drops the
// .ts files that need a Node server (middleware.ts, the route.ts proxies). "js" stays because
// Next.js builds its own not-found page from a .js file.
const basePath = process.env.VINCI_STUDIO_BASE_PATH || "";
const staticExport = {
  output: "export",
  basePath,
  // NEXT_PUBLIC_VINCI_STUDIO_HOST: a website serves this build, so the director view is off (directOn).
  env: { NEXT_PUBLIC_VINCI_STUDIO_BASE_PATH: basePath, NEXT_PUBLIC_VINCI_STUDIO_HOST: "1" },
  pageExtensions: ["tsx", "js"],
  outputFileTracingRoot: path.join(dir, "../.."),
};

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(dir, "../.."),
  // The bundle does not ship it (prune-studio-bundle.py), and to read it takes 2 s.
  outputFileTracingExcludes: { "*": ["**/node_modules/typescript/**"] },
  // CI checks the types in `make lint`, at the same time as this build.
  typescript: { ignoreBuildErrors: process.env.CI === "true" },
  experimental: {
    // Finds the files for the bundle while Next.js checks the types, not after it (23 s to 14 s).
    parallelServerBuildTraces: true,
    // POST /runs blocks until a live job ends. The rewrite proxy default (30 s) turned every video into a 500.
    proxyTimeout: 15 * 60 * 1000,
    // The dev rewrite proxy clones each request body and stops at this size (default 10 MB): a
    // larger upload then hung (COREPRODUC-710). 5 GB is the largest .volf an import unpacks to.
    // The bundled Studio proxies in app/vinci-api/[...path]/route.ts with no middleware, so its
    // bodies stream and this limit never applies there.
    middlewareClientMaxBodySize: 5_000_000_000,
  },
  async rewrites() {
    // Dev-only fallback; production Mac bundle uses app/vinci-api/[...path]/route.ts
    if (process.env.VINCI_STUDIO_USE_REWRITE === "1") {
      const daemon = process.env.VINCI_DAEMON_URL || "http://127.0.0.1:4310";
      return [{ source: "/vinci-api/:path*", destination: `${daemon}/:path*` }];
    }
    return [];
  },
};

export default process.env.VINCI_STUDIO_EXPORT === "1" ? staticExport : nextConfig;
