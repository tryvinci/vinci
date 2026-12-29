import { type Locator, type Page, expect, test } from "@playwright/test";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showKey } from "./lamp-oil";
import { pageErrors } from "./page-errors";

/**
 * The popup of a step that an agent offers in the talk (`vinci.olf_make`, `vinci.olf_approve`, COREPRODUC-1059): its price and
 * one press, a budget, Not now, Stop, an approval, and each case where nothing runs; and the threads that an agent proposes
 * (`vinci.olf_propose`, COREPRODUC-1060). The whole way from the first word to the film is in shows-start.spec.ts.
 *
 * The fake provider works for $0, and a step that costs nothing starts without a question. So a test writes the offer in the
 * file of the thread, as the engine does (`offer`), and `priced` puts a price on it. No real agent and no paid model runs.
 */

// The fake agent does not go on by itself after a note with the word "only".
const IDEA = "A lighthouse keeper finds that the lamp burns only something older than oil. no questions";
const PEOPLE = "{kind: make, makes: picture, of: {char/mira: '', char/tom: ''}}";
const SHOTS = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh030"];

type World = { dir: string; thread: string; at: string; errors: string[] };

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

async function post(page: Page, route: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
}
const read = async (page: Page, { dir }: World) => (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(dir)}`)).json();
const threads = async (page: Page, { dir }: World) => (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json();

/** A new show of 8 shots that the fake agent planned, open on the page of its talk, with the console watched. */
async function boot(page: Page): Promise<World> {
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
function say({ dir, thread }: Pick<World, "dir" | "thread">, row: string, text: string): void {
  const file = path.join(dir, "threads", `${thread}.yaml`);
  const id = `m-${(Date.now() + (last += 1)).toString(16).padStart(12, "0")}`;
  const lines = [`- id: ${id}`, "  by: {role: agent, name: Cursor Agent}", `  created: '${new Date().toISOString().slice(0, 19)}Z'`, "  hidden: false", `  ${row}`, `  parts: [${JSON.stringify(text)}]`, "  cites: []", ""];
  writeFileSync(file, readFileSync(file, "utf8").replace(/^messages:\n(?:[- ].*\n)*/m, (all) => all + lines.join("\n"))); // the last one
}
const offer = (world: Pick<World, "dir" | "thread">, step = PEOPLE, text = "First I draw them.") => say(world, `offer: ${step}`, text);

/**
 * Put a price on the fake provider: each picture costs this much. A press below the price of now gets the engine's refusal.
 * `paid`: the presses that reached the engine; `said`: the other answers.
 */
async function priced(page: Page, each = 0.04) {
  const seen = { each, count: 0, paid: [] as number[], said: [] as string[] };
  await page.route("**/olf/step", async (route) => {
    const body = route.request().postDataJSON();
    if (body.dry_run) {
      const res = await route.fetch();
      const costs = await res.json();
      seen.count = Object.keys(costs.each || {}).length;
      if (seen.count) Object.assign(costs, { total: seen.count * seen.each, plan: costs.plan.map((row: { count: number }) => ({ ...row, amount: row.count * seen.each })) });
      return route.fulfill({ response: res, json: costs });
    }
    if (body.max_total === undefined) return seen.said.push(body.stop ? "stop" : body.decline ? "no" : "yes"), route.continue();
    const total = seen.count * seen.each;
    if (body.max_total < total - 1e-9) return route.fulfill({ status: 400, json: { detail: `the price changed: it costs $${total.toFixed(2)}, more than the $${body.max_total.toFixed(2)} you confirmed` } });
    seen.paid.push(body.max_total);
    return route.continue();
  });
  return seen;
}

const popup = (page: Page) => page.getByTestId("step-card");
const pay = (page: Page) => page.getByTestId("proposal-render");
const field = (page: Page) => page.getByTestId("composer-text");
const ends = (page: Page) => page.getByTestId("step-end");
/** Wait until the buttons take a press: in the first moment they take none, so a double click is one press (`ARM_MS`). */
const settle = (page: Page) => page.waitForTimeout(450);
/** Its pictures of Mira and Tom are in the show. */
const drawn = async (page: Page, world: World) => (await read(page, world)).bible.character.filter((row: { draw?: string }) => row.draw !== "new").length;

test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" })); // a price can still be on its way

test("a step with a price: what it makes, what it costs, and a double press that pays once", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  await field(page).fill("And a warm light");
  say(world, "", "A line about the light.\n\n".repeat(60));
  offer(world);
  await expect(popup(page)).toContainText(/Draw 2 pictures\s*Cursor Agent/);
  await expect(popup(page)).toContainText("Mira and Tom");
  await expect(popup(page).getByTestId("take-step")).toHaveText("Pictures × 2Mock PNG$0.08"); // the name of the model, not its ID
  await expect(pay(page)).toHaveText("Draw for $0.08");
  await expect(popup(page).getByRole("button")).toHaveText(["⌄", "Set a budget", "Not now", "Draw for $0.08"]);
  await expect(field(page)).toBeFocused(); // a popup takes no focus from a person who writes
  await expect(page.getByTestId("step")).toHaveCount(0); // one place: the talk has only the words
  const [above, box] = [(await popup(page).boundingBox())!, (await page.getByTestId("composer").boundingBox())!];
  expect(box.y - (above.y + above.height)).toBeGreaterThanOrEqual(0);
  expect(await drawn(page, world)).toBe(0);
  await settle(page);
  await pay(page).dblclick();
  await expect(ends(page)).toHaveText(/^2 pictures are ready\./, { timeout: 30_000 });
  expect(spend.paid).toEqual([0.08]);
  expect(await drawn(page, world)).toBe(2);
  await expect(popup(page)).toHaveCount(0);
  await expect(page.getByTestId("step")).toContainText("Draw 2 pictures · Mira and Tom");
  await expect(page.getByTestId("step").getByTestId("step-picture")).toHaveCount(2);
  await expect(field(page)).toHaveValue("And a warm light");
  await expect(page.getByTestId("thread-message").last()).toContainText("It is here. Is it right?", { timeout: 30_000 }); // the agent heard it
  // The long talk scrolls in its own column. The page around it has nothing to scroll.
  expect(await page.locator(".shows-main").evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  expect(world.errors).toEqual([]);
});

test("Not now makes nothing, and the agent asks what to change", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  offer(world);
  await expect(pay(page)).toBeVisible();
  await settle(page);
  await popup(page).getByRole("button", { name: "Not now" }).click();
  await expect(popup(page)).toHaveCount(0);
  await expect(field(page)).toBeFocused(); // the next word is there to type
  await expect(ends(page)).toHaveText(/^Not now\./);
  await expect(page.getByTestId("thread-message").last()).toContainText("What should I change first?", { timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("step")).toContainText("Draw 2 pictures");
  await expect(popup(page)).toHaveCount(0);
  expect([spend.paid, spend.said, await drawn(page, world)]).toEqual([[], ["no"], 0]);
  expect(world.errors).toEqual([]);
});

test("a higher price makes nothing and says so; with no model the popup opens Connect", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  offer(world);
  await expect(pay(page)).toHaveText("Draw for $0.08");
  await settle(page);
  spend.each = 0.1;
  await pay(page).click();
  await expect(popup(page).getByRole("alert")).toHaveText("The price went up from $0.08 to $0.20. Nothing was rendered.");
  await expect(pay(page)).toHaveText("Draw for $0.20");
  expect([spend.paid, await drawn(page, world)]).toEqual([[], 0]);
  await page.route("**/olf/step", (route) => route.fulfill({ status: 400, json: { detail: "No connected model can make this. Add a key or sign in on Connect." } }));
  await page.reload();
  await expect(popup(page).getByTestId("step-error")).toHaveText("No connected model can make this. Add a key or sign in on Connect.");
  await expect(popup(page).getByRole("button", { name: "Not now" })).toBeVisible();
  await popup(page).getByRole("button", { name: "Open Connect" }).click();
  await expect(page).toHaveURL(/#keys$/);
  expect(world.errors).toEqual([]);
});

test("a budget: choose or type an amount, the pill says what is used, and it ends", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  offer(world);
  await popup(page).getByRole("button", { name: "Set a budget" }).click();
  const [set, other, choices] = [page.getByTestId("budget-set"), page.getByTestId("budget-other"), page.getByTestId("budget-option")];
  await expect(popup(page)).toContainText("How much may the agents spend on this project?");
  await expect(choices).toHaveText(["$5.00", "$10.00", "$25.00"]);
  await expect(set).toHaveAttribute("aria-disabled", "true");
  await other.fill("0.05");
  await expect(popup(page)).toContainText("This step costs $0.08 already.");
  await expect(set).toHaveAttribute("aria-disabled", "true");
  await other.fill("ten");
  await expect(set).toHaveText("Set the budget");
  await other.fill("12,50");
  await expect(set).toHaveText("Set $12.50 and draw");
  await choices.first().click();
  await expect(other).toHaveValue("");
  await expect(set).toHaveText("Set $5.00 and draw");
  await popup(page).getByRole("button", { name: "Back" }).click(); // the price again, and nothing is set
  await expect(pay(page)).toHaveText("Draw for $0.08");
  expect((await threads(page, world)).budget).toBeNull();
  await popup(page).getByRole("button", { name: "Set a budget" }).click();
  await settle(page);
  await set.click();
  await expect(ends(page)).toHaveText(/^2 pictures are ready\./, { timeout: 30_000 });
  expect(spend.paid).toEqual([0.08]);
  expect((await threads(page, world)).budget.limit).toBe(5);
  await expect(page.getByTestId("budget-pill")).toHaveText("Budget$0 of $5.00"); // the fake provider took nothing
  // A step that costs more than what is left asks again.
  spend.each = 9;
  offer(world, "{kind: make, makes: keyframe, of: {e01/s01/sh010: ''}}", "Now the first shot.");
  await expect(popup(page)).toContainText(/Draw 1 picture.*Shot 01.*Your budget has \$5\.00 left of \$5\.00\./s, { timeout: 30_000 });
  await expect(popup(page).getByRole("button", { name: "Change the budget" })).toBeVisible();
  await popup(page).getByRole("button", { name: "Change the budget" }).click();
  await expect(choices).toHaveText(["$10.00", "$25.00", "$50.00"]);
  await page.getByTestId("budget-back").click();
  await page.getByTestId("budget-pill").click();
  await page.getByRole("menuitem", { name: /End the budget/ }).click();
  await expect(page.getByTestId("budget-pill")).toHaveCount(0);
  await expect(popup(page).getByRole("button", { name: "Set a budget" })).toBeVisible();
  expect((await threads(page, world)).budget).toBeNull();
  expect(world.errors).toEqual([]);
});

test("at work: the card in the talk says how far it is, and Stop ends it after the one in work", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  // The fake provider is too quick to look at: the page hears that the first of two is in work.
  await page.route("**/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const thread of body.threads) for (const { proposal } of thread.messages) if (proposal) Object.assign(proposal, { state: "rendering", work: { n: 1, of: 2, now: "char/mira", ...(spend.said.includes("stop") ? { stop: true } : {}) } });
    await route.fulfill({ response: res, json: body });
  });
  offer(world);
  const step = page.getByTestId("step");
  await expect(step.getByTestId("step-state")).toHaveText("Drawing 1 of 2 · Mira");
  await expect(popup(page)).toHaveCount(0);
  await step.getByRole("button", { name: "Stop" }).click();
  await expect(step.getByTestId("step-state")).toHaveText("Stopping after this one…");
  await expect(step.getByRole("button", { name: "Stop" })).toHaveCount(0);
  expect(spend.said).toEqual(["stop"]);
  expect(world.errors).toEqual([]);
});

test("one popup at a time: a question first, then the older step; a helper's step has its words and the way to its thread", async ({ page }) => {
  const world = await boot(page);
  await priced(page);
  const { thread: helper } = await post(page, "/olf/threads", { path: world.dir, parts: ["Draw the tower"], cites: [] });
  appendFileSync(path.join(world.dir, "threads", `${helper}.yaml`), `started_by: {thread: ${world.thread}, agent: cursor_agent}\n`);
  offer({ dir: world.dir, thread: helper }, "{kind: make, makes: picture, of: {char/tom: ''}}", "Tom needs a picture for the tower.");
  await expect(popup(page)).toContainText(/Draw Tom\s*Cursor Agent in Draw the tower/);
  await expect(popup(page)).toContainText("Tom needs a picture for the tower."); // its talk is on another page
  await page.waitForTimeout(1100); // the times of messages are in whole seconds
  offer(world);
  await expect(popup(page)).toContainText("1 of 2");
  await expect(popup(page)).toContainText("Draw Tom"); // a newer one never takes its place under the pointer
  say(world, "questions: [{question: Which light?, options: [{label: Cold, detail: As the sea}, {label: Warm, detail: As the lamp}]}]", "Which light?");
  const question = page.getByTestId("question-card");
  await expect(question).toBeVisible();
  await expect(popup(page)).toHaveCount(0);
  await question.getByText("Warm", { exact: true }).click();
  await question.getByRole("button", { name: "Submit answers" }).click();
  await expect(question).toHaveCount(0);
  await expect(popup(page)).toContainText("Draw Tom", { timeout: 30_000 });
  // The way to its thread: the row of the helper unfolds in this talk. On its own page the step has no such words.
  const row = page.locator(`[data-thread="${helper}"]`);
  await expect(row.getByTestId("thread-message").filter({ hasText: "Tom needs a picture" })).toHaveCount(0);
  await popup(page).getByRole("button", { name: "Draw the tower" }).click();
  await expect(row.getByTestId("thread-message").filter({ hasText: "Tom needs a picture" })).toBeVisible();
  await page.goto(page.url().replace(world.thread, helper));
  await expect(popup(page)).toContainText(/Draw Tom\s*Cursor Agent/);
  await expect(popup(page)).not.toContainText("in Draw the tower");
  await expect(popup(page)).not.toContainText("Tom needs a picture"); // its words are in the talk above
  expect(world.errors).toEqual([]);
});

test("new takes with other directions: each shot says what changes, and one press makes them all (COREPRODUC-1061)", async ({ page }) => {
  const world = await boot(page);
  const spend = await priced(page);
  await post(page, "/olf/cast", { path: world.dir, yes: true, max_total: 0 });
  for (const shot of SHOTS) await post(page, "/olf/render", { path: world.dir, shot, kind: "keyframe" });
  const [first, second, third] = SHOTS;
  const old = "Mira climbs the last step with a can of oil.", low = "The camera is low, behind her boots.";
  const changes = { [first]: { changes: { framing: "close_up" }, before: { framing: "wide" } }, [second]: { changes: { description: `${old} ${low}`, lens: "24mm" }, before: { description: old, lens: "35mm" } } };
  offer(world, JSON.stringify({ kind: "make", makes: "keyframe", of: Object.fromEntries(SHOTS.map((shot) => [shot, `${shot}/kf1`])), changes, model: "mock png" }), "Two of them have a fault.");
  const rows = popup(page).getByTestId("step-change");
  await expect(popup(page)).toContainText("Draw 3 pictures");
  await expect(rows).toHaveText(["Shot 01Framing: Wide → Close up", `Shot 02Lens: 35mm → 24mm · … ${low}More`]);
  await expect(popup(page)).toContainText("Shot 03 as it is written.");
  await expect(popup(page).getByTestId("take-step")).toHaveText("Pictures × 3Mock PNG$0.12"); // the model that the director named (COREPRODUC-1064)
  // The picture from now opens large, and More has the old words. What is open stays after a look at another page.
  await rows.last().getByTestId("step-picture").click();
  await expect(page.getByRole("dialog").locator("img")).toHaveAttribute("src", /sh020/);
  await page.keyboard.press("Escape");
  await rows.last().getByRole("button", { name: "More of Shot 02" }).click();
  await rows.last().getByText("Whole text and the old one").click();
  await expect(rows.last().getByText(`Before: ${old}`)).toBeVisible();
  await expect(rows.last().getByRole("button", { name: "Less of Shot 02" })).toBeVisible();
  await settle(page);
  await pay(page).click();
  await expect(ends(page)).toHaveText(/^3 pictures are ready\./, { timeout: 30_000 });
  expect(spend.paid).toEqual([0.12]);
  // Each shot has its new directions together with its new picture.
  const show = await read(page, world);
  expect([show.shots[first].camera.framing, show.shots[second].description, show.shots[third].takes.length]).toEqual(["close_up", `${old} ${low}`, 2]);
  const card = page.getByTestId("step");
  await expect(card).toContainText("Draw 3 pictures · Shots 01–03");
  await expect(card.getByTestId("step-change")).toHaveCount(2);
  await expect(card.getByTestId("step-change").first()).toBeHidden();
  await card.getByText("What changed").click();
  await expect(card.getByTestId("step-change").first()).toHaveText("Shot 01Framing: Wide → Close up");
  expect(world.errors).toEqual([]);
});

test.describe("threads that an agent proposes", () => {
  const TASK = "Make the second scene: the pictures of its shots, then their videos. It is dawn, and the fog is thick at the start and gone at the end. Tom waves with his red cap, and nobody looks at the camera. Keep the boat small in each shot, because it is far away.";
  const PARTS = `{kind: start, threads: [{title: 'Scene 1: the lamp room', text: Make the first scene., of: [e01/s01]}, {title: 'Scene 2: the cliff path', text: '${TASK}', of: [e01/s02]}, {title: The music, text: A quiet piano under the end., of: []}]}`;
  const [rows, start, started] = [(page: Page) => page.getByTestId("propose-row"), (page: Page) => page.getByTestId("step-start"), (page: Page) => page.getByTestId("step-threads").getByRole("listitem")];
  /** About what each one costs: the fake provider works for $0. */
  const about = (page: Page) => page.route("**/olf/step", (route) => (route.request().postDataJSON().dry_run ? route.fulfill({ json: { about: [1.4, 0.9, null] } }) : route.continue()));

  test("one stays out; each other one is a talk of its own, at its part of the film", async ({ page }) => {
    const world = await boot(page);
    await about(page);
    await field(page).fill("Make it a movie, only that");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message").last()).toContainText("This is a movie now.", { timeout: 30_000 });
    offer(world, PARTS, "I would do the rest in three threads.");
    await expect(popup(page)).toContainText(/Start 3 threads\s*Cursor Agent/);
    await expect(rows(page)).toHaveText([/^Scene 1: the lamp room\s*about \$1\.40\s*Make the first scene\.$/, /^Scene 2: the cliff path\s*about \$0\.90\s*Make the second scene/, /^The music\s*A quiet piano under the end\.$/]);
    await expect(page.getByTestId("propose-money")).toHaveText("Each thread asks you before it spends.");
    await expect(popup(page).getByRole("button")).toHaveText(["⌄", "More", "Set a budget", "Not now", "Start 3"]);
    // A long task shows two lines of it.
    const task = rows(page).nth(1).locator("p");
    const short = (await task.boundingBox())!.height;
    await page.getByTestId("propose-more").click();
    await expect(page.getByTestId("propose-more")).toHaveText("Less");
    expect((await task.boundingBox())!.height).toBeGreaterThan(short * 1.4);
    await page.getByTestId("propose-more").click();
    // The boxes: with none on, nothing starts.
    const boxes = popup(page).getByRole("checkbox");
    for (const box of await boxes.all()) await box.uncheck();
    await expect(start(page)).toHaveAttribute("aria-disabled", "true");
    await boxes.first().check();
    await rows(page).nth(1).getByText("Scene 2: the cliff path").click(); // its name is a part of the box
    await expect(start(page)).toHaveText("Start 2");
    await page.screenshot({ path: path.join(shots, "step_threads.png") });
    await settle(page);
    await start(page).dblclick();
    await expect(ends(page)).toHaveText(/^Started 2 threads\./, { timeout: 30_000 });
    await expect(popup(page)).toHaveCount(0);
    await expect(started(page)).toHaveText([/^Scene 1: the lamp room\s*Done$/, /^Scene 2: the cliff path\s*Done$/, /^The music\s*Not started$/], { timeout: 30_000 });
    const all = (await threads(page, world)).threads;
    expect(all.length).toBe(3); // a double press started each one once
    const second = all.find((one: { title: string }) => one.title === "Scene 2: the cliff path");
    expect([second.of, second.messages[0].by.role, second.messages[0].text]).toEqual([["e01/s02"], "director", TASK]);
    // Its step waits: the talk above says so, and a press opens it at its scene.
    offer({ dir: world.dir, thread: second.id }, "{kind: make, makes: keyframe, of: {e01/s02/sh010: ''}}", "Now its first shot.");
    await expect(started(page).nth(1)).toHaveText(/Needs you$/, { timeout: 30_000 });
    await page.screenshot({ path: path.join(shots, "step_threads_started.png") });
    await page.getByTestId("step-thread-open").nth(1).click();
    await expect(page).toHaveURL(new RegExp(`/direct/e01/s02/${second.id}$`));
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      await expect(page.getByTestId("talk")).toContainText(TASK);
      await expect(page.locator(".olf-panel-head")).toContainText("Scene 2: the cliff path");
      await expect(page.getByTestId("crumb-scene")).toHaveText("Scene 2");
      await expect(page.locator('[data-scene="e01/s02"]')).toBeInViewport();
      await expect(popup(page)).toContainText("Draw 1 picture");
    }
    // The list of the threads came by itself. It opens the thread at the same place.
    await page.goBack();
    await expect(started(page)).toHaveCount(3);
    await page.getByTestId("activity-row").filter({ hasText: "Scene 2: the cliff path" }).click();
    await expect(page).toHaveURL(new RegExp(`/direct/e01/s02/${second.id}$`));
    expect(world.errors).toEqual([]);
  });

  test("a budget for all of them, Not now, and a refusal that starts none", async ({ page }) => {
    const world = await boot(page);
    await about(page);
    offer(world, PARTS);
    await popup(page).getByRole("button", { name: "Set a budget" }).click();
    await expect(popup(page)).toContainText("These threads need about $2.30.");
    await expect(page.getByTestId("budget-option")).toHaveText(["$5.00", "$10.00", "$25.00"]);
    await page.getByTestId("budget-option").nth(1).click();
    await expect(page.getByTestId("budget-set")).toHaveText("Set $10.00 and start 3");
    await page.getByTestId("budget-back").click(); // nothing is set
    expect((await threads(page, world)).budget).toBeNull();
    const refuse = { status: 400, json: { detail: "Cursor Agent is not installed on this computer" } };
    await page.route("**/olf/step", (route) => route.fulfill(refuse), { times: 1 });
    await settle(page);
    await start(page).click();
    await expect(popup(page).getByRole("alert")).toHaveText("Cursor Agent is not installed on this computer");
    expect((await threads(page, world)).threads.length).toBe(1);
    await popup(page).getByRole("button", { name: "Set a budget" }).click();
    await page.getByTestId("budget-set").click();
    await expect(ends(page)).toHaveText(/^Started 3 threads\./, { timeout: 30_000 });
    expect((await threads(page, world)).budget.limit).toBe(10);
    await expect(page.getByTestId("budget-pill")).toHaveText("Budget$0 of $10.00");
    // The next ones say what is left. Not now starts none, and the agent asks what to change.
    offer(world, PARTS);
    await expect(page.getByTestId("propose-money")).toHaveText("Your budget pays for them: $10.00 left of $10.00.");
    await expect(page.getByTestId("step-budget")).toHaveText("Change the budget");
    await settle(page);
    await popup(page).getByRole("button", { name: "Not now" }).click();
    await expect(ends(page).last()).toHaveText(/^Not now\./);
    await expect(page.getByTestId("step").last()).toContainText("Start 3 threads · Scene 1: the lamp room, Scene 2: the cliff path and The music");
    await expect(page.getByTestId("thread-message").last()).toContainText("What should I change first?", { timeout: 30_000 });
    expect((await threads(page, world)).threads.length).toBe(4);
    expect(world.errors).toEqual([]);
  });

  test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the buttons stay in view with room for a thumb, and nothing goes sideways", async ({ page }) => {
      const world = await boot(page);
      await about(page);
      offer(world, PARTS);
      await expect(rows(page)).toHaveCount(3);
      for (const button of [page.getByTestId("step-budget"), page.getByTestId("step-no"), start(page), rows(page).first().locator("label")]) {
        const box = (await button.boundingBox())!;
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.y + box.height).toBeLessThanOrEqual(844);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
      await page.screenshot({ path: path.join(shots, "step_threads_phone.png") });
      await settle(page);
      await start(page).tap();
      await expect(started(page)).toHaveCount(3);
      expect(world.errors).toEqual([]);
    });
  });
});

test.describe("an approval", () => {
  /** Three shots have a picture, and the agent asks if they are right. */
  async function asked(page: Page): Promise<World> {
    const world = await boot(page);
    await post(page, "/olf/cast", { path: world.dir, yes: true, max_total: 0 });
    for (const shot of SHOTS) await post(page, "/olf/render", { path: world.dir, shot, kind: "keyframe" });
    offer(world, `{kind: approve, takes: [${SHOTS.map((shot) => `${shot}/kf1`).join(", ")}]}`, "Are they right?");
    await expect(popup(page)).toContainText("Approve 3 pictures");
    return world;
  }
  const approved = async (page: Page, world: World) => Object.entries<{ status: string }>((await read(page, world)).takes).flatMap(([id, take]) => (take.status === "approved" ? [id] : []));

  test("each picture opens large, one that another window approved is out, and one press approves the others", async ({ page }) => {
    const world = await asked(page);
    const pictures = popup(page).getByTestId("step-picture");
    await expect(pictures).toHaveText(["Shot 01", "Shot 02", "Shot 03"]);
    await expect(popup(page).getByRole("button")).toHaveText(["⌄", "Shot 01", "Shot 02", "Shot 03", "Not now", "Approve 3"]);
    await expect(popup(page).getByTestId("step-budget")).toHaveCount(0); // it costs nothing
    await pictures.last().click();
    const large = page.getByRole("dialog");
    await expect(large.locator("img")).toHaveAttribute("src", /sh030/);
    await page.keyboard.press("ArrowRight"); // round to the first
    await expect(large.locator("img")).toHaveAttribute("src", /sh010/);
    await page.keyboard.press("Escape");
    await expect(large).toHaveCount(0);
    await expect(pictures.last()).toBeFocused();
    await expect(popup(page)).toBeVisible(); // Escape closed only the large view
    const elsewhere = async (shot: string) => expect((await page.request.patch("/vinci-api/olf/take", { data: { path: world.dir, take: `${shot}/kf1`, status: "approved" } })).ok()).toBe(true);
    await elsewhere(SHOTS[1]);
    await expect(popup(page)).toContainText(/Approve 2 pictures.*Shots 01 and 03/s);
    // The engine approves one take after the other. The popup stays as it was at the press: with 25 videos it counted down
    // (found before release in a test with a real agent, 0 reports).
    await page.route("**/olf/step", (route) => new Promise((go) => setTimeout(go, 5000)).then(() => route.continue()), { times: 1 });
    await settle(page);
    await page.getByTestId("step-approve").dblclick();
    await elsewhere(SHOTS[0]);
    await page.waitForResponse((res) => res.url().includes("/olf/threads?"));
    await page.waitForResponse((res) => res.url().includes("/olf/threads?"));
    await expect(page.getByTestId("step-approve")).toHaveText("Approving…");
    await expect(popup(page)).toContainText(/Approve 2 pictures.*Shots 01 and 03/s);
    await expect(ends(page)).toHaveText(/^Approved 1 picture\./, { timeout: 30_000 });
    expect(await approved(page, world)).toEqual(SHOTS.map((shot) => `${shot}/kf1`));
    await expect(popup(page)).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });

  test("Not now approves nothing; a second window that answered it takes the popup away", async ({ page, context }) => {
    const world = await asked(page);
    const second = await context.newPage();
    await second.goto(page.url());
    await expect(popup(second)).toContainText("Approve 3 pictures");
    await second.route("**/olf/threads?*", (route) => route.abort()); // it does not hear of the answer
    await settle(page);
    await popup(page).getByRole("button", { name: "Not now" }).click();
    await expect(popup(page)).toHaveCount(0);
    await second.unroute("**/olf/threads?*");
    await second.getByTestId("step-approve").click();
    await expect(popup(second)).toHaveCount(0);
    expect(await approved(page, world)).toEqual([]);
    expect(world.errors).toEqual([]);
  });

  test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

    test("the pictures are three in a row, the buttons stay in view with room for a thumb, and it folds", async ({ page }) => {
      const world = await asked(page);
      const boxes = await popup(page).getByTestId("step-picture").evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().y)));
      expect(new Set(boxes).size).toBe(1);
      const buttons: [string, Locator][] = [["Not now", popup(page).getByTestId("step-no")], ["Approve", popup(page).getByTestId("step-approve")], ["Fold", popup(page).getByTestId("step-fold")]];
      for (const [name, button] of buttons) {
        const box = (await button.boundingBox())!;
        expect(box.height, name).toBeGreaterThanOrEqual(44);
        expect(box.y + box.height, name).toBeLessThanOrEqual(844);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await popup(page).getByTestId("step-fold").tap();
      await expect(popup(page)).toHaveCount(0);
      await expect(page.getByTestId("step-pill")).toHaveText("Approve 3 pictures");
      await page.getByTestId("step-pill").tap();
      await settle(page);
      await page.getByTestId("step-approve").tap();
      await expect(ends(page)).toHaveText(/^Approved 3 pictures\./, { timeout: 30_000 });
      await expect(field(page)).not.toBeFocused(); // no keyboard comes up
      expect(world.errors).toEqual([]);
    });
  });
});
