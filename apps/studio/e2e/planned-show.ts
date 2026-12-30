import { type Page, expect } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showKey } from "./lamp-oil";
import { pageErrors } from "./page-errors";

/** A new show that the fake agent planned, for the tests of its next steps (shows-step.spec.ts, shows-alone.spec.ts). */

// The fake agent does not go on by itself after a note with the word "only".
export const IDEA = "A lighthouse keeper finds that the lamp burns only something older than oil. no questions";
export const PEOPLE = "{kind: make, makes: picture, of: {char/mira: '', char/tom: ''}}";
export const SHOTS = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh030"];

export type World = { dir: string; thread: string; at: string; errors: string[] };

export async function post(page: Page, route: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
}
export const read = async (page: Page, { dir }: World) => (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(dir)}`)).json();
export const threads = async (page: Page, { dir }: World) => (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json();

/** A new show of 8 shots that the fake agent planned, open on the page of its talk, with the console watched. */
export async function boot(page: Page): Promise<World> {
  const errors = pageErrors(page, /Failed to load resource/);
  const project = String((await post(page, "/projects", { name: `Steps ${Date.now()}` })).id);
  await page.addInitScript(() => {
    for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
    localStorage.setItem("vinci-shows-activity-open-v2", "0"); // its own spec: shows-activity
  });
  const { path: dir, thread } = await post(page, "/olf/start", { agent: "cursor_agent", text: IDEA, project_id: project });
  const world = { dir, thread, at: `/x-${showKey(dir)}/direct/thread/`, errors };
  // Its plan is there, and its turn is over.
  await expect.poll(async () => { const now = await threads(page, world); return now.threads[0].messages.length - Object.keys(now.turns).length; }, { timeout: 30_000 }).toBe(2);
  await page.goto(`/?project=${project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${project}#shows${world.at}${thread}`);
  await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode");
  return world;
}

let last = 0;
/** Put a message of the agent in a thread, as the engine stores it (`vinci_olf/threads.py`): `row` is its step or its question. */
export function say({ dir, thread }: Pick<World, "dir" | "thread">, row: string, text: string): void {
  const file = path.join(dir, "threads", `${thread}.yaml`);
  const id = `m-${(Date.now() + (last += 1)).toString(16).padStart(12, "0")}`;
  const lines = [`- id: ${id}`, "  by: {role: agent, name: Cursor Agent}", `  created: '${new Date().toISOString().slice(0, 19)}Z'`, "  hidden: false", `  ${row}`, `  parts: [${JSON.stringify(text)}]`, "  cites: []", ""];
  writeFileSync(file, readFileSync(file, "utf8").replace(/^messages:\n(?:[- ].*\n)*/m, (all) => all + lines.join("\n"))); // the last one
}
export const offer = (world: Pick<World, "dir" | "thread">, step = PEOPLE, text = "First I draw them.") => say(world, `offer: ${step}`, text);

/** Wait until the buttons of a popup take a press: in the first moment they take none, so a double click is one press (`ARM_MS`). */
export const settle = (page: Page) => page.waitForTimeout(450);
