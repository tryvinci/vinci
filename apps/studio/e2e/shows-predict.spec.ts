import { type Page, expect, test } from "@playwright/test";
import { cpSync } from "node:fs";
import path from "node:path";
import { pageErrors } from "./page-errors";

/**
 * The predicted next note in a review thread's text field, as in T3 Code. The turn is of the fake
 * Claude Code adapter (e2e/fake-adapters), which predicts WORDS after its answer: no real agent runs.
 */

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const SHOT = "e02/s03/sh014";
const WORDS = "Make the lamp warmer and keep the coat dark.";
const API = "/vinci-api/olf";

/** The URL key of a show folder: FNV-1a of the path, as `showKey` in lib/shows.ts. */
function showKey(dir: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dir.length; i += 1) hash = Math.imul(hash ^ dir.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

type Thread = { id: string; messages: { id: string }[]; next?: { text: string } };
const threadOf = async (page: Page, dir: string): Promise<Thread> => (await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json()).threads[0];

/** Write a director's note and let the agent answer it; resolves when its prediction is there (`predicted`), or its answer. */
async function turn(page: Page, dir: string, note: Record<string, unknown>, predicted = true): Promise<string> {
  const { thread } = await (await page.request.post(`${API}/threads`, { data: { path: dir, ...note } })).json();
  const started = await page.request.post(`${API}/threads/agent`, { data: { path: dir, thread, agent: "claude_code" } });
  expect(started.ok(), await started.text()).toBe(true);
  await expect.poll(async () => {
    const row = await threadOf(page, dir);
    return predicted ? row.next?.text : row.messages.length % 2 === 0;
  }).toBe(predicted ? WORDS : true);
  return thread;
}

/** A new show with one keyframe take, one answered note, and its shot page with Reply pressed. */
async function answered(page: Page, predicted = true): Promise<{ dir: string; thread: string; errors: string[] }> {
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    for (const key of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(key, "done");
    localStorage.setItem("vinci-shows-activity-open-v2", "0"); // its own spec: shows-activity
  });
  await page.goto("/");
  await expect(page).toHaveURL(/[?&]project=/);
  const sample = String((await (await page.request.post(`${API}/sample`)).json()).path);
  const dir = path.join(path.dirname(sample), `predict-${Date.now()}`);
  cpSync(TIDEWATCH, dir, { recursive: true });
  const { takes } = await (await page.request.post(`${API}/render`, { data: { path: dir, shot: SHOT, kind: "keyframe" } })).json();
  const cite = { take: takes[0], kind: "keyframe", time: 0, until: 0.001 };
  const thread = await turn(page, dir, { parts: ["The lamp is too cold ", { cite: 1 }], cites: [cite] }, predicted);
  await page.goto(`/#shows/tidewatch-${showKey(dir)}/direct/${SHOT}`);
  await page.locator(`[data-thread="${thread}"]`).getByTestId("thread-reply").click();
  return { dir, thread, errors };
}

test("a predicted note: Tab takes it, typing hides it, Escape dismisses it, a field with words gets none", async ({ page }) => {
  const { dir, thread, errors } = await answered(page);
  const [field, hint, status] = [page.getByTestId("composer-text"), page.getByTestId("next-use"), page.getByTestId("next-status")];
  await expect(field).toHaveAttribute("placeholder", WORDS);
  await expect(field).toHaveValue(""); // shown, not written
  await expect(status).toHaveText(`Suggested note: ${WORDS} Press Tab to use it, or Escape to dismiss it.`);
  const height = (await page.getByTestId("composer").boundingBox())!.height;

  // Typing hides it; an empty field shows it again.
  await field.press("x");
  await expect(hint).toHaveCount(0);
  await expect(status).toHaveText("");
  expect(Math.abs((await page.getByTestId("composer").boundingBox())!.height - height)).toBeLessThan(1.5); // the page does not move
  await field.press("Backspace");
  await expect(hint).toBeVisible();

  // Shift+Tab leaves the field; Tab takes the words, puts the cursor at the end, and then moves on.
  await field.press("Shift+Tab");
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue("");
  await field.focus();
  await field.press("Tab");
  await expect(field).toHaveValue(WORDS);
  await expect(field).toBeFocused();
  expect(await field.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([WORDS.length, WORDS.length]);
  await expect(hint).toHaveCount(0);
  await field.press("Tab");
  await expect(field).not.toBeFocused();
  expect((await threadOf(page, dir)).messages).toHaveLength(2); // nothing was sent by itself

  // Escape dismisses it and stays on the shot; it stays away after a reload, and Tab moves the focus.
  await field.fill("");
  await expect(hint).toBeVisible();
  await field.press("Escape");
  await expect(field).toHaveAttribute("placeholder", "Reply about Shot 01…");
  await expect(field).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/direct/${SHOT}$`));
  await field.press("Tab");
  await expect(field).not.toBeFocused();
  await expect(field).toHaveValue("");
  await page.reload();
  await expect(page.getByTestId("composer")).toContainText("Reply to The lamp is too cold");
  await expect(page.getByTestId("thread-message")).toHaveCount(2);
  await expect(field).toHaveAttribute("placeholder", "Reply about Shot 01…");

  // A long prediction is all in view: the field grows (globals.css holds a textarea at 88 px).
  const long = Array(12).fill("Hold the last frame a little longer.").join(" ");
  await page.route("**/vinci-api/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.threads[0].next = { after: "m-long", text: long };
    await route.fulfill({ response: res, json: body });
  });
  await expect(field).toHaveAttribute("placeholder", long);
  expect(await field.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  const tall = async () => (await page.getByTestId("composer").boundingBox())!.height;
  const room = await tall();
  await field.fill(long);
  expect(Math.abs((await tall()) - room)).toBeLessThan(1.5); // the same words written need the same room (WebKit gave the suggestion less)
  await field.fill("");
  await page.unroute("**/vinci-api/olf/threads?*");

  // The next answer has its own prediction. It does not come into a field that has words.
  await field.fill("My own words");
  await turn(page, dir, { thread, text: "And the coat?" });
  await expect(page.getByTestId("thread-message")).toHaveCount(4);
  await page.waitForTimeout(3500); // one more read of the threads
  await expect(field).toHaveValue("My own words");
  await expect(hint).toHaveCount(0);
  await field.fill("");
  await expect(field).toHaveAttribute("placeholder", WORDS);

  // A note after the answer takes the prediction away.
  await field.press("Tab");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message")).toHaveCount(5);
  await expect(field).toHaveAttribute("placeholder", "Reply about Shot 01…");
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a tap on the hint takes the predicted note", async ({ page }) => {
    await answered(page);
    const [field, hint] = [page.getByTestId("composer-text"), page.getByTestId("next-use")];
    await expect(field).toHaveAttribute("placeholder", WORDS);
    await expect(hint).toHaveText("TabUse"); // CSS shows "Use" on a touch screen
    await expect(hint.locator("kbd")).toBeHidden();
    expect(await hint.evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight))).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await hint.tap();
    await expect(field).toHaveValue(WORDS);
    await expect(hint).toHaveCount(0);
  });
});

test("Settings > Agents turns predictions off: the agent is not asked for one", async ({ page }) => {
  await page.request.patch(`${API}/agents`, { data: { suggest: true } });
  try {
    await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
    await page.goto("/");
    await expect(page).toHaveURL(/[?&]project=/);
    await page.getByTestId("rail-settings").focus();
    await page.keyboard.press("Enter");
    await page.locator(".settings-nav").getByRole("button", { name: "Agents" }).click();
    const toggle = page.getByRole("checkbox", { name: "Suggest the next note" });
    await expect(toggle).toBeChecked(); // on by default
    await expect(page.getByTestId("next-note-setting")).toContainText("one more request on your plan");
    await toggle.click();
    await expect.poll(async () => (await (await page.request.get(`${API}/agents`)).json()).suggest).toBe(false);
    const { dir } = await answered(page, false);
    await page.waitForTimeout(3500); // longer than the fake agent needs to predict, and one more read
    expect((await threadOf(page, dir)).next).toBeUndefined();
    await expect(page.getByTestId("composer-text")).toHaveAttribute("placeholder", "Reply about Shot 01…");
    await expect(page.getByTestId("next-use")).toHaveCount(0);
  } finally {
    await page.request.patch(`${API}/agents`, { data: { suggest: true } });
  }
});
