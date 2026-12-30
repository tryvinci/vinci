import { type Page, expect, test } from "@playwright/test";
import path from "node:path";
import { showKey } from "./lamp-oil";
import { pageErrors } from "./page-errors";
import { SHOTS, type World, boot, offer, post, read, settle, threads } from "./planned-show";

/**
 * What the agents of a show may do with no question, and **Go on without me** (`app/shows-alone.tsx`, COREPRODUC-1090): the
 * chip below the message field, its form, and the work that goes on alone until the film is there. The engine's half is in
 * tests/test_olf_alone.py.
 *
 * The fake agent looks at each take and approves it, and the fake provider works for $0. No real agent and no paid model runs.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const LONG = { timeout: 60_000 }; // the fake agent makes 8 shots

const chip = (page: Page) => page.getByTestId("mode-menu");
const form = (page: Page) => page.getByTestId("allow-card");
const popup = (page: Page) => page.getByTestId("step-card");
const field = (page: Page) => page.getByTestId("composer-text");
const amounts = (page: Page) => page.getByTestId("budget-option");
const talk = (page: Page) => page.getByTestId("thread-message");
const set = (page: Page) => page.getByTestId("allow-set");
/** Open the form of a choice of the menu. */
async function choose(page: Page, mode: "budget" | "alone") {
  await chip(page).click();
  await page.locator(`[data-testid="mode-option"][data-mode="${mode}"]`).click();
  await expect(form(page)).toBeVisible();
}
/** Each shot is in the film with a video, and who approved these takes. */
async function film(page: Page, dir: string) {
  const show = await read(page, { dir } as World);
  const takes = Object.values<{ kind: string; status: string; extensions?: Record<string, { approved_by?: string }> }>(show.takes);
  const by = new Set(takes.map((take) => (take.status === "approved" ? take.extensions?.["x-vinci"]?.approved_by || "director" : "nobody")));
  return { shots: Object.keys(show.shots).length, videos: takes.filter((take) => take.kind === "video").length, by: [...by] };
}

test("the chip says what the agents may do: Ask me, a budget, and Ask me again", async ({ page }) => {
  const world = await boot(page);
  await expect(chip(page)).toHaveText("Ask me");
  await chip(page).focus();
  await page.keyboard.press("Enter");
  const choices = page.getByRole("menuitemradio");
  await expect(choices).toHaveText([/^Ask me\s*You confirm each price and approve each take$/, /^Set a budget/, /^Go on without me\s*Your agent decides in your place until the work is done$/]);
  await expect(choices.first()).toHaveAttribute("aria-checked", "true");
  await expect(choices.first()).toBeFocused();
  await page.screenshot({ path: path.join(shots, "alone_menu.png") });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(form(page)).toContainText("How much may the agents spend on this project?");
  await expect(amounts(page)).toHaveText(["$5.00", "$10.00", "$25.00"]);
  await expect(amounts(page).first().getByRole("radio")).toBeFocused();
  await expect(set(page)).toHaveText("Set the budget");
  await expect(set(page)).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("budget-other").fill("0");
  await expect(set(page)).toHaveAttribute("aria-disabled", "true"); // a budget of nothing is no budget
  await amounts(page).nth(1).click();
  await expect(set(page)).toHaveText("Set $10.00");
  await page.getByTestId("allow-cancel").click();
  await expect(form(page)).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  expect((await threads(page, world)).budget).toBeNull();
  await choose(page, "budget");
  await amounts(page).nth(1).click();
  await set(page).click();
  await expect(chip(page)).toHaveText("$0 of $10");
  await expect(chip(page)).toHaveAccessibleName("Budget: $0 of $10");
  await expect(form(page)).toHaveCount(0);
  await page.reload();
  await expect(chip(page)).toHaveText("$0 of $10");
  await chip(page).click();
  await expect(page.getByRole("menuitemradio", { name: /^Change the budget/ })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: /^Ask me/ }).click();
  await expect(chip(page)).toHaveText("Ask me");
  const now = await threads(page, world);
  expect([now.budget, now.threads[0].messages.length]).toEqual([null, 2]); // a budget is no message
  expect(world.errors).toEqual([]);
});

test("in a talk the press is the next message, and the film is made with no other one", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await boot(page);
  offer(world);
  await expect(popup(page)).toContainText("Draw 2 pictures");
  await choose(page, "alone");
  await expect(popup(page)).toHaveCount(0); // one popup at a time
  await expect(amounts(page)).toHaveText(["$5.00", "$10.00", "$25.00", "Nothing"]);
  await expect(page.getByTestId("budget-alone").getByRole("checkbox")).toBeChecked();
  await expect(set(page)).toHaveText("Go on without me");
  await expect(set(page)).toHaveAttribute("aria-disabled", "true");
  await amounts(page).last().click();
  await expect(form(page)).toContainText("Only steps that cost nothing start.");
  await page.screenshot({ path: path.join(shots, "alone_form.png") });
  await set(page).click();
  await expect(talk(page).filter({ hasText: "Go on without me. Spend nothing." })).toBeVisible();
  await expect(chip(page)).toHaveText("Without mefree steps only");
  await page.goto("/#library"); // the person goes away
  await expect.poll(async () => (await threads(page, world)).threads[0].messages.at(-1).text, LONG).toMatch(/^The film is ready/);
  expect(await film(page, world.dir)).toEqual({ shots: 8, videos: 8, by: ["Cursor Agent"] });
  // Back again: nothing waits, and the page of a shot says who approved it.
  await page.goto(`/#shows${world.at}${world.thread}`);
  await expect(talk(page).last()).toContainText("The film is ready.");
  await expect(popup(page)).toHaveCount(0);
  await expect(page.getByTestId("step-end").filter({ hasText: "Cursor Agent approved 8 videos." })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "alone_back.png") });
  await page.goto(`/#shows/x-${showKey(world.dir)}/direct/${SHOTS[0]}`);
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved by Cursor Agent");
  await page.screenshot({ path: path.join(shots, "alone_shot.png") });
  // The director's own decision takes the place of the agent's.
  expect((await page.request.patch("/vinci-api/olf/take", { data: { path: world.dir, take: `${SHOTS[0]}/v1`, status: "approved", renew: true } })).ok()).toBe(true);
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved", { timeout: 15_000 });
  expect(world.errors).toEqual([]);
});

test("in the popup of an approval: the agent looks at the takes itself", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await boot(page);
  await post(page, "/olf/cast", { path: world.dir, yes: true, max_total: 0 });
  for (const shot of SHOTS) await post(page, "/olf/render", { path: world.dir, shot, kind: "keyframe" });
  offer(world, `{kind: approve, takes: [${SHOTS.map((shot) => `${shot}/kf1`).join(", ")}]}`, "Are they right?");
  await popup(page).getByRole("button", { name: "Go on without me" }).click();
  await expect(popup(page)).toContainText("How much may the agents spend on this project?");
  await expect(page.getByTestId("budget-alone").getByRole("checkbox")).toBeChecked();
  await page.getByTestId("budget-back").click();
  await expect(page.getByTestId("step-approve")).toHaveText("Approve 3"); // nothing is set
  await page.route("**/olf/budget", (route) => route.fulfill({ status: 400, json: { detail: "Cursor Agent is not installed on this computer" } }), { times: 1 });
  await popup(page).getByRole("button", { name: "Go on without me" }).click();
  await page.getByTestId("budget-other").fill("2,50");
  await settle(page);
  await page.getByTestId("budget-set").click();
  await expect(popup(page).getByRole("alert")).toHaveText("Cursor Agent is not installed on this computer");
  await page.getByTestId("step-budget").click();
  await settle(page);
  await page.getByTestId("budget-set").click();
  await expect(popup(page)).toHaveCount(0);
  await expect(chip(page)).toHaveText("Without me$0 of $2.50");
  await expect(talk(page).last()).toContainText("The film is ready.", LONG);
  expect(await film(page, world.dir)).toEqual({ shots: 8, videos: 8, by: ["Cursor Agent"] });
  expect(world.errors).toEqual([]);
});

test("a new show: one sentence, one choice, and the film is there", async ({ page }) => {
  test.setTimeout(120_000);
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
  });
  await page.goto("/#shows/new");
  await expect(chip(page)).toHaveText("Ask me");
  await choose(page, "alone");
  await amounts(page).nth(1).click();
  await expect(set(page)).toHaveText("Set"); // nothing is written yet, so nothing starts
  await set(page).click();
  await expect(chip(page)).toHaveText("Without me$0 of $10");
  await field(page).fill("A lighthouse keeper finds that the lamp burns only something older than oil. no questions");
  await page.screenshot({ path: path.join(shots, "alone_start.png") });
  await page.getByTestId("composer-send").click();
  await expect(page).toHaveURL(/\/direct\/thread\/th-/, { timeout: 30_000 });
  const dir = (await (await page.request.get("/vinci-api/olf/shows")).json()).shows.find((one: { path: string }) => page.url().includes(showKey(one.path))).path;
  await expect(chip(page)).toHaveText("Without me$0 of $10");
  // The fake agent ends its first turn with the plan, so one more word brings it on: a real one goes on by itself.
  await expect(talk(page).last()).toContainText("I planned one episode", LONG);
  await field(page).fill("Go on");
  await page.getByTestId("composer-send").click();
  await expect(talk(page).last()).toContainText("The film is ready.", LONG);
  await expect(popup(page)).toHaveCount(0);
  expect(await film(page, dir)).toEqual({ shots: 8, videos: 8, by: ["Claude Code"] }); // the first one of this computer
  await page.goto("/#shows/new"); // the next new show asks again
  await expect(chip(page)).toHaveText("Ask me");
  expect(errors).toEqual([]);
});

test("words that were not sent go along, and other talks that wait go on too", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await boot(page);
  const { thread } = await post(page, "/olf/threads", { path: world.dir, text: "Draw only the characters", id: "" });
  await post(page, "/olf/threads/agent", { path: world.dir, thread, agent: "cursor_agent" });
  await expect.poll(async () => { const now = await threads(page, world); return [now.threads.length, Object.keys(now.turns).length, now.threads[0].messages.at(-1).text]; }, { timeout: 30_000 }).toEqual([2, 0, "It is here. Is it right?"]);
  offer({ dir: world.dir, thread }, "{kind: make, makes: keyframe, of: {e01/s02/sh010: ''}}", "This one next.");
  await field(page).fill("Make it a movie");
  await choose(page, "alone");
  await expect(form(page)).toContainText("One other thread that waits for you goes on too.");
  await expect(field(page)).toHaveValue("Make it a movie");
  await amounts(page).last().click();
  await expect(set(page)).toHaveText("Send and go on without me");
  await set(page).click();
  await expect(talk(page).filter({ hasText: "Make it a movie" })).toBeVisible();
  await expect(field(page)).toHaveValue("");
  const all = async () => (await threads(page, world)).threads as { id: string; messages: { text: string }[] }[];
  await expect.poll(async () => (await all()).find((one) => one.id === thread)?.messages.some((one) => one.text === "Go on without me. Spend nothing."), LONG).toBe(true);
  const here = (await all()).find((one) => one.id === world.thread)!.messages.map((one) => one.text);
  expect(here.filter((text) => text.startsWith("Go on without me"))).toEqual([]); // the words are the press
  expect(world.errors).toEqual([]);
});

test("threads that an agent proposes: the ones that stay out do not start", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await boot(page);
  await page.route("**/olf/step", (route) => (route.request().postDataJSON().dry_run ? route.fulfill({ json: { about: [1.4, 0.9] } }) : route.continue()));
  offer(world, "{kind: start, threads: [{title: The lamp room, text: Draw the first scene and go on., of: [e01/s01]}, {title: The cliff, text: Draw the second scene., of: [e01/s02]}]}", "Two at once?");
  await popup(page).getByRole("checkbox").nth(1).uncheck();
  await page.getByTestId("step-budget").click();
  await expect(page.getByTestId("budget-set")).toHaveText("Set the budget");
  await page.getByTestId("budget-alone").click();
  await amounts(page).first().click();
  await expect(page.getByTestId("budget-set")).toHaveText("Go on without me");
  await settle(page);
  await page.getByTestId("budget-set").click();
  await expect(page.getByTestId("step-end").first()).toHaveText(/^Started 1 thread\./, { timeout: 30_000 });
  // Its thread makes that scene, then the talk hears it and makes the rest.
  await expect(page.getByTestId("step-end").filter({ hasText: "The thread has ended." })).toBeVisible(LONG);
  await expect(talk(page).last()).toContainText("The film is ready.", LONG);
  expect((await threads(page, world)).threads.length).toBe(2);
  expect(await film(page, world.dir)).toEqual({ shots: 8, videos: 8, by: ["Cursor Agent"] });
  expect(world.errors).toEqual([]);
});

test.describe("on a phone", () => {
  for (const width of [320, 390]) {
    test(`${width} px: the row, the menu and the form stay on the screen, with room for a thumb`, async ({ browser }) => {
      const context = await browser.newContext({ hasTouch: true, isMobile: browser.browserType().name() === "chromium", viewport: { width, height: 844 } });
      const page = await context.newPage();
      const world = await boot(page);
      const inside = async (what: ReturnType<Page["getByTestId"]>, tall = 44) => {
        const box = (await what.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
        expect(box.y + box.height).toBeLessThanOrEqual(844);
        expect(box.height).toBeGreaterThanOrEqual(tall);
      };
      const row = async () => {
        const [clip, send] = [(await page.getByTestId("composer-clip").boundingBox())!, (await page.getByTestId("composer-send").boundingBox())!];
        expect(Math.abs(clip.y + clip.height / 2 - send.y - send.height / 2)).toBeLessThan(2); // one row
      };
      await row();
      await chip(page).tap();
      for (const one of await page.getByTestId("mode-option").all()) await inside(one);
      await page.screenshot({ path: path.join(shots, `alone_phone_menu_${width}.png`) });
      await page.getByTestId("mode-option").nth(2).tap();
      for (const one of [...(await amounts(page).all()), page.getByTestId("budget-alone"), page.getByTestId("allow-cancel"), set(page)]) await inside(one);
      await amounts(page).nth(2).tap();
      await page.screenshot({ path: path.join(shots, `alone_phone_form_${width}.png`) });
      await page.getByTestId("budget-alone").tap(); // only a budget
      await set(page).tap();
      await expect(chip(page)).toHaveAccessibleName("Budget: $0 of $25");
      await row();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      expect(world.errors).toEqual([]);
      await context.close();
    });
  }
});
