import { type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pageErrors } from "./page-errors";

/**
 * The question card (`vinci.olf_ask`, COREPRODUC-913): an agent asks the director to choose, and the
 * answer starts its next turn. The agent is the fake one of e2e/fake-cli ("ask me"): no real agent, no paid model.
 */

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const LAMP = "e02/s03/sh014";
const ASKED = "The lamp needs 10 seconds to warm up. Make the shot 10 seconds?";

type World = { errors: string[]; project: string; dir: string; slug: string; take: string };

/** The URL key of a show folder, as `showKey` in lib/shows.ts. */
const showKey = (dir: string) => [...dir].reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0, 0x811c9dc5).toString(16).padStart(8, "0");

const post = async (page: Page, route: string, data: Record<string, unknown>) => {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
};

/** A new project with a copy of the Tidewatch sample (one mock take of the lamp shot), and the console watched. */
async function boot(page: Page): Promise<World> {
  const errors = pageErrors(page, /Failed to load resource/);
  const project = String((await post(page, "/projects", { name: `Questions ${Date.now()}` })).id);
  await page.addInitScript(() => {
    for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
  });
  const dir = String((await post(page, "/olf/new", { title: "Lampwick", project_id: project })).path);
  rmSync(dir, { recursive: true, force: true });
  cpSync(TIDEWATCH, dir, { recursive: true });
  const manifest = path.join(dir, "project.yaml");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("title: Tidewatch", "title: Lampwick"));
  const { takes } = await post(page, "/olf/render", { path: dir, shot: LAMP, kind: "keyframe" });
  return { errors, project, dir, slug: `lampwick-${showKey(dir)}`, take: takes[0] };
}

/** A note on the take that the fake agent answers with a question; waits until it asked. */
async function ask(page: Page, world: World, text = "Is it too short? ask me"): Promise<string> {
  const cites = [{ take: world.take, kind: "keyframe", time: 0, until: 0.001 }];
  const { thread } = await post(page, "/olf/threads", { path: world.dir, parts: [`${text} `, { cite: 1 }], cites });
  await post(page, "/olf/threads/agent", { path: world.dir, thread, agent: "cursor_agent" });
  await expect.poll(() => saved(world, thread), { timeout: 30_000 }).toContain(text.includes("twice") ? "And the coat?" : "questions:");
  return thread;
}

const saved = (world: World, thread: string) => readFileSync(path.join(world.dir, "threads", `${thread}.yaml`), "utf8");

async function visit(page: Page, world: World, hash: string): Promise<void> {
  await page.goto(`/?project=${world.project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${world.project}#shows/${world.slug}${hash}`);
}

const card = (page: Page) => page.getByTestId("question-card");

test("the card sits above the composer: an option or own words, Submit answers, and the agent's next turn", async ({ page }) => {
  const world = await boot(page);
  const thread = await ask(page, world);
  await visit(page, world, "/direct/e02");
  const row = page.getByTestId("activity-row").filter({ hasText: "Is it too short?" });
  await expect(row).toContainText("Question");
  await row.getByRole("button").first().click();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(ASKED);
  await expect(card(page).getByTestId("question-option")).toHaveText([/Keep 8 s\s*No change · 45 credits in all/, /Make it 10 s\s*\+6 credits · 51 credits in all/]);
  // Directly above the composer.
  const [above, box] = [(await card(page).boundingBox())!, (await page.getByTestId("composer").boundingBox())!];
  expect(box.y - (above.y + above.height)).toBeGreaterThanOrEqual(0);
  expect(box.y - (above.y + above.height)).toBeLessThan(24);

  const submit = card(page).getByTestId("question-submit");
  await expect(submit).toBeDisabled();
  const longer = card(page).getByRole("radio", { name: /Make it 10 s/ });
  expect((await longer.boundingBox())!.width).toBe(16); // with no size of its own, the Mac app drew no mark (COREPRODUC-950)
  await longer.check();
  await expect(submit).toBeEnabled();
  await longer.click(); // a second press takes it back
  await expect(longer).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await longer.press("Space");
  await expect(longer).toBeChecked();
  await longer.press("Space"); // and so does the space bar, which a browser ignores on a chosen radio
  await expect(longer).not.toBeChecked();
  await longer.press("Space");
  // Own words go with the option: an agent asks "On the sign: write the name here" (COREPRODUC-1042).
  await card(page).getByTestId("question-text").fill("with the lamp at the end");
  await expect(longer).toBeChecked();
  // It folds to one line and keeps the choice.
  await card(page).getByTestId("question-fold").click();
  await expect(page.getByTestId("question-pill")).toHaveText("1 question");
  await expect(page.getByTestId("question-pill")).toBeFocused();
  await page.getByTestId("question-pill").click();
  await expect(card(page).getByTestId("question-fold")).toBeFocused();
  await expect(longer).toBeChecked();
  // The answers so far are a draft: a reload does not lose them (COREPRODUC-1042).
  await page.reload();
  await expect(longer).toBeChecked();
  await expect(card(page).getByTestId("question-text")).toHaveValue("with the lamp at the end");
  await expect(submit).toBeEnabled();

  const before = readFileSync(path.join(world.dir, "project.yaml"), "utf8");
  await submit.click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByTestId("composer-text")).toBeFocused(); // the card took its button away
  await expect.poll(() => saved(world, thread)).toContain("Make it 10 s: with the lamp at the end");
  await expect.poll(() => (saved(world, thread).match(/role: agent/g) || []).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(2); // the next turn answered
  expect(readFileSync(path.join(world.dir, "project.yaml"), "utf8")).toBe(before); // it approved nothing
  expect(world.errors).toEqual([]);
});

test("a failed send keeps the answer, a newer question takes the place of the first, and another tab's answer closes the card", async ({ page }) => {
  const world = await boot(page);
  const thread = await ask(page, world, "Two things, ask me twice");
  await visit(page, world, `/direct/${LAMP}/${thread}`);
  // Only the newer question shows, with its two parts.
  await expect(card(page)).toContainText("2 questions");
  await expect(card(page)).toContainText("Which light?");
  await expect(card(page)).not.toContainText(ASKED);
  await card(page).getByRole("radio", { name: "Warm" }).check();
  await card(page).getByTestId("question-text").nth(1).fill("Keep the navy one");
  let fail = true;
  await page.route("**/olf/threads", (route) => (route.request().method() === "POST" && fail ? ((fail = false), route.fulfill({ status: 503, json: { detail: "Vinci is busy. Try again." } })) : route.fallback()));
  await card(page).getByTestId("question-submit").click();
  await expect(card(page).getByTestId("question-error")).toHaveText("Vinci is busy. Try again.");
  await expect(card(page).getByRole("radio", { name: "Warm" })).toBeChecked();
  await expect(card(page).getByTestId("question-text").nth(1)).toHaveValue("Keep the navy one");
  await card(page).getByTestId("question-submit").click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(() => saved(world, thread)).toContain("Keep the navy one");
  expect(saved(world, thread).match(/Keep the navy one/g)).toHaveLength(1); // one message, also after the retry

  // Another tab answers: this tab's card goes at the next read.
  const again = await ask(page, world);
  const other = await page.context().newPage();
  await visit(other, world, `/direct/${LAMP}/${again}`);
  await visit(page, world, `/direct/${LAMP}/${again}`);
  await expect(card(page)).toBeVisible();
  await card(other).getByRole("radio", { name: /Keep 8 s/ }).check();
  await card(other).getByTestId("question-submit").click();
  await expect(card(other)).toHaveCount(0);
  await expect(card(page)).toHaveCount(0, { timeout: 10_000 });
  await other.close();
  expect(world.errors).toEqual([]);
});

test("a settled thread has no card, and a host without questions shows none", async ({ page }) => {
  const world = await boot(page);
  const thread = await ask(page, world);
  await visit(page, world, `/direct/${LAMP}/${thread}`);
  await expect(card(page)).toBeVisible();
  await page.request.patch("/vinci-api/olf/threads", { data: { path: world.dir, thread, settled: true } });
  await expect(card(page)).toHaveCount(0, { timeout: 10_000 });
  // An older daemon gives no `questions`: the message is text, and there is no card.
  await page.request.patch("/vinci-api/olf/threads", { data: { path: world.dir, thread, settled: false } });
  await page.route("**/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const one of body.threads) for (const row of one.messages) delete row.questions;
    await route.fulfill({ response: res, json: body });
  });
  await page.reload();
  await expect(page.locator(`[data-thread="${thread}"]`)).toContainText("Keep 8 s");
  await expect(card(page)).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("the card fits the screen and each target has room for a finger", async ({ page }) => {
    const world = await boot(page);
    const thread = await ask(page, world);
    await visit(page, world, `/direct/${LAMP}/${thread}`);
    await expect(card(page)).toBeVisible();
    await card(page).scrollIntoViewIfNeeded();
    for (const one of await card(page).locator("button, label, input:not([type=radio])").all()) {
      const box = (await one.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await card(page).getByRole("radio", { name: /Keep 8 s/ }).check();
    await card(page).getByTestId("question-submit").tap();
    await expect(card(page)).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });
});

test("a shot with more notes: the folded note says Needs you, and its question shows when it opens", async ({ page }) => {
  const world = await boot(page);
  const thread = await ask(page, world);
  await post(page, "/olf/threads", { path: world.dir, text: "Darker sky", cites: [{ take: world.take, kind: "keyframe", time: 0, until: 0.001 }] });
  await visit(page, world, `/direct/${LAMP}`);
  const mine = page.locator(`[data-thread="${thread}"]`);
  await expect(mine).toContainText("Needs you");
  await expect(card(page)).toHaveCount(0);
  await mine.getByTestId("thread-row").click();
  await expect(card(page)).toContainText(ASKED);
  expect(world.errors).toEqual([]);
});

test("an answer and a note that are sent before the list of agents is there start the agent when it comes (COREPRODUC-861)", async ({ page }) => {
  const world = await boot(page);
  const thread = await ask(page, world);
  await page.addInitScript(() => localStorage.setItem("vinci-shows-agent", "cursor_agent"));
  const answers = () => (saved(world, thread).match(/role: agent/g) || []).length;
  let list = () => {};
  /** The list of agents waits until `list()`. */
  const hold = async () => {
    const held = new Promise<void>((done) => (list = done));
    await page.unroute("**/vinci-api/olf/agents");
    await page.route("**/vinci-api/olf/agents", async (route) => (await held, route.continue()));
  };
  await hold();
  await visit(page, world, `/direct/${LAMP}/${thread}`);
  await card(page).getByRole("radio", { name: /Make it 10 s/ }).check();
  const asked = answers();
  await card(page).getByTestId("question-submit").click();
  await expect.poll(() => saved(world, thread)).toContain("Make it 10 s"); // saved at once
  await expect(page.getByTestId("agent-chosen")).toHaveCount(0); // the page has no agents yet
  list();
  await expect.poll(answers, { timeout: 30_000 }).toBeGreaterThan(asked);

  await hold();
  await page.reload();
  await page.getByTestId("composer-text").fill("Too dark at the door");
  await page.getByTestId("composer-send").click();
  const talk = page.getByTestId("talk");
  await expect(talk.getByTestId("thread-message").last()).toContainText("Too dark at the door");
  await expect(page.getByTestId("agent-chosen")).toHaveCount(0);
  await expect(talk.getByTestId("agent-turn")).toHaveCount(0);
  const said = await talk.getByTestId("thread-message").count();
  list();
  await expect(talk.getByTestId("thread-message")).toHaveCount(said + 1, { timeout: 30_000 }); // the agent's answer
  expect(world.errors).toEqual([]);
});
