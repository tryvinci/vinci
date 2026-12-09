import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";

const here = __dirname;
const oss = path.resolve(here, "../..");
// Cursor Cloud keeps artifacts in /opt/cursor; elsewhere (a Mac) that mkdir fails with EACCES, so
// use test-results here. Set in the env so the specs' screenshot paths follow (COREPRODUC-834).
process.env.PLAYWRIGHT_ARTIFACTS ||= existsSync("/opt/cursor") ? "/opt/cursor/artifacts/playwright" : path.join(here, "test-results");
const artifacts = process.env.PLAYWRIGHT_ARTIFACTS;

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  // One worker: the specs share one daemon (SQLite) and the one `/olf/sample` folder that some reset.
  workers: 1,
  retries: 0,
  use: {
    baseURL: process.env.STUDIO_URL || "http://127.0.0.1:4311",
    viewport: { width: 1440, height: 900 },
    screenshot: "off",
  },
  outputDir: path.join(artifacts, "test-output"),
  reporter: [["list"]],
  webServer: {
    command: `bash ${path.join(here, "e2e/start-studio.sh")}`,
    url: "http://127.0.0.1:4311",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    cwd: oss,
  },
});
