import { type Page, expect } from "@playwright/test";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** A Lamp Oil copy with its media, and notes in it: for the specs of what an agent proposes (color, new take) and of a thread's page. */

const LAMP_OIL = path.resolve(__dirname, "../../../packages/olf/samples/lamp-oil");
// The same media cache as shows-direct.spec.ts.
const CACHE = process.env.LAMP_OIL_MEDIA || path.join(os.homedir(), ".cache", "vinci-studio-e2e", "lamp-oil");
export const API = "/vinci-api/olf";
export const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

type Show = { dir: string; slug: string; errors: string[] };

/** The URL key of a show folder: FNV-1a of the path, as `showKey` in lib/shows.ts. */
export function showKey(dir: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dir.length; i += 1) hash = Math.imul(hash ^ dir.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

/** The Lamp Oil sample with its media, in this folder. */
export async function copyLampOil(dir: string): Promise<void> {
  rmSync(dir, { recursive: true, force: true });
  cpSync(LAMP_OIL, dir, { recursive: true });
  mkdirSync(CACHE, { recursive: true });
  const media = JSON.parse(readFileSync(path.join(LAMP_OIL, "media.json"), "utf8")) as Record<string, { sha256: string; url: string }>;
  for (const [rel, row] of Object.entries(media)) {
    const cached = path.join(CACHE, row.sha256);
    if (!existsSync(cached)) writeFileSync(cached, Buffer.from(await (await fetch(row.url)).arrayBuffer()));
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    copyFileSync(cached, path.join(dir, rel));
  }
}

/** Open the Studio with the director view on, and make a Lamp Oil copy with its media. */
export async function lampOil(page: Page): Promise<Show> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  await page.addInitScript(() => {
    for (const key of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(key, "done");
    localStorage.setItem("vinci-shows-direct-v1", "1");
    localStorage.setItem("vinci-shows-activity-open-v1", "0"); // its own spec: shows-activity
  });
  await page.goto("/");
  await expect(page).toHaveURL(/[?&]project=/);
  const sample = String((await (await page.request.post(`${API}/sample`)).json()).path);
  const dir = path.join(path.dirname(sample), "lamp-oil-grade");
  await copyLampOil(dir);
  return { dir, slug: `lamp-oil-${showKey(dir)}`, errors };
}

/** The saved clips of the cut. */
export const clips = async (page: Page, dir: string): Promise<Record<string, any>[]> => (await (await page.request.get(`${API}/cut`, { params: { path: dir, episode: "e01" } })).json()).clips;

/** A director's note on the first frame of a take; its thread. */
export async function ask(page: Page, dir: string, take: string, text = "Make it warmer"): Promise<string> {
  const res = await page.request.post(`${API}/threads`, { data: { path: dir, text, cites: [{ take, time: 1, until: 1.04 }] } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).thread;
}
