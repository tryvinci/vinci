import { type Locator, type Page, expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showAction } from "./cite";
import { showKey } from "./lamp-oil";
import { pageErrors } from "./page-errors";

/**
 * The templates of a show (COREPRODUC-1013): the cards of the start page, the grid of films of an ad campaign, the grid
 * of scenes of a movie, and the words on each page. Each test has a project of its own. The agent is the fake one of
 * e2e/fake-cli and every picture is a $0 mock: no real agent and no paid model runs.
 */

type World = { errors: string[]; project: string };

/** The Studio on the start page of a new project, with the console watched. */
async function boot(page: Page): Promise<World> {
  const errors = pageErrors(page, /Failed to load resource/);
  const project = String((await post(page, "/projects", { name: `Templates ${Date.now()}` })).id);
  await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  await visit(page, project);
  return { errors, project };
}

/** Go to a Shows link, when the Studio's boot is over. */
async function visit(page: Page, project: string, hash = ""): Promise<void> {
  await page.goto(`/?project=${project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${project}#shows${hash}`);
}

async function post(page: Page, route: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
}

const read = async (page: Page, dir: string) => (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(dir)}`)).json();

/** A show that the fake agent planned, with its characters drawn and one first picture, so that it is no draft. Its address and folder. */
async function planned(page: Page, project: string, words: string, template?: string, drawn = true): Promise<{ dir: string; at: string }> {
  const { path: dir } = await post(page, "/olf/start", { agent: "cursor_agent", text: words, template, project_id: project });
  await expect.poll(async () => (await read(page, dir)).episodes.length, { timeout: 20_000 }).toBe(template === "movie" ? 1 : 3);
  await expect.poll(async () => Object.keys((await read(page, dir)).shots).length, { timeout: 20_000 }).toBe(template === "movie" ? 8 : 10);
  if (!drawn) return { dir, at: `/x-${showKey(dir)}/direct` };
  const first = Object.keys((await read(page, dir)).shots)[0];
  await post(page, "/olf/cast", { path: dir, yes: true, max_total: 0 });
  await post(page, "/olf/render", { path: dir, shot: first, kind: "keyframe" });
  expect((await read(page, dir)).issues.filter((one: { level: string }) => one.level === "error")).toEqual([]);
  return { dir, at: `/x-${showKey(dir)}/direct` };
}

/** The approved takes, in their order. */
const approved = async (page: Page, dir: string): Promise<string[]> =>
  Object.entries<{ status: string }>((await read(page, dir)).takes).flatMap(([id, take]) => (take.status === "approved" ? [id] : []));
/** Each shot of a film has one picture, and it is approved, as the page of a shot does it. */
async function pictured(page: Page, dir: string, film: string): Promise<void> {
  for (const shot of Object.keys((await read(page, dir)).shots).filter((id) => id.startsWith(`${film}/`))) {
    await post(page, "/olf/render", { path: dir, shot, kind: "keyframe" });
    for (const [route, data] of [["select", { shot, choices: { keyframe: "kf1" } }], ["take", { take: `${shot}/kf1`, status: "approved", cut: true }]] as const)
      expect((await page.request.patch(`/vinci-api/olf/${route}`, { data: { path: dir, ...data } })).ok()).toBe(true);
  }
}

const templates = (page: Page) => page.getByTestId("template");
const field = (page: Page) => page.getByTestId("composer-text");
/** The step that an agent offers (shows-step.spec.ts). */
const popup = (page: Page) => page.getByTestId("step-card");
const approve = (page: Page) => page.getByTestId("step-approve");
/** Say something in the talk. */
const say = async (page: Page, words: string) => (await field(page).fill(words), await page.getByTestId("composer-send").click());
/** Press a button that just came: in its first 400 ms it takes no press, so a double click is one press (`ARM_MS`). */
async function pressNew(button: Locator): Promise<void> {
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.page().waitForTimeout(450);
  await button.click();
}
const grid = (page: Page) => page.getByTestId("grid-card");
/** The films on the board of a campaign: a row for each one. */
const films = (page: Page) => page.getByTestId("board-film");
const scenes = (page: Page) => page.getByTestId("story-scene");
const story = (page: Page) => page.getByTestId("story-shot");
const shots = (page: Page) => page.getByTestId("direct-card");
/** The heading of a grid. */
const title = (page: Page) => page.locator('[data-testid="grid-page"] h1, [data-testid="direct-page"] h1');
/** The fake agent changes the plan in a new thread about the whole show. */
async function replan(page: Page, dir: string, words: string, plan: Record<string, unknown>): Promise<void> {
  const { thread } = await post(page, "/olf/threads", { path: dir, parts: [`${words}\n!${JSON.stringify({ tool: "plan", ...plan })}`], cites: [] });
  await post(page, "/olf/threads/agent", { path: dir, thread, agent: "cursor_agent" });
}
/** Words of a page without the lines of the fake agent: its orders and its answers are JSON, with the IDs of the engine. */
const plain = (words: string) => words.replace(/^.*"(?:tool|changed)".*$/gm, "");
/** The fake agent makes a film once more: `{ of: "e01", frame: "9:16" }`, or `{ of: "e01" }` for another version. */
async function again(page: Page, dir: string, episode: Record<string, string>): Promise<void> {
  const before = (await read(page, dir)).episodes.length;
  await replan(page, dir, "Once more, please.", { episode });
  await expect.poll(async () => (await read(page, dir)).episodes.length, { timeout: 30_000 }).toBe(before + 1);
}
/** The fake agent takes a film out of the plan, as "We do not need this one" does. */
async function takeOut(page: Page, dir: string, id: string): Promise<void> {
  await replan(page, dir, "We do not need this one.", { episode: { id, remove: true } });
  await expect.poll(async () => (await read(page, dir)).episodes.map((ep: { id: string }) => ep.id), { timeout: 30_000 }).not.toContain(id);
}
const gone = (page: Page) => page.getByTestId("shows-notice").filter({ hasText: "That film is not in the show any more." });
const talkUrl = /#shows\/[^/]+\/direct\/thread\/th-/;
/** All words that a person can see or hear on the page. */
const said = (page: Page) =>
  page.evaluate(() => {
    const words = [document.body.innerText];
    for (const el of document.querySelectorAll("[aria-label], [title], [placeholder]")) if (el.checkVisibility()) words.push(el.getAttribute("aria-label") || "", el.getAttribute("title") || "", el.getAttribute("placeholder") || "");
    return words.join("\n");
  });

test.describe("Templates of a show (COREPRODUC-1013)", () => {
  test.skip(!!process.env.PLAYWRIGHT_BASE_URL, "local Studio only: starts agents on the daemon's computer");

  test("three cards: a choice of one that a second press takes back, and that sends nothing", async ({ page }) => {
    const { errors, project } = await boot(page);
    const sent: string[] = [];
    page.on("request", (one) => one.url().endsWith("/olf/start") && sent.push(one.postData() || ""));
    await expect(page.getByRole("radiogroup", { name: "Template" }).getByRole("radio")).toHaveText([/^Ad campaign\s*One film or more for a brand$/, /^Movie\s*One story, scene by scene$/, /^Series\s*Seasons and episodes$/]);
    await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
    await templates(page).nth(0).click();
    await expect(templates(page).nth(0)).toBeChecked();
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveAttribute("placeholder", "Tell me about the brand and the film");
    await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "false");
    await templates(page).nth(1).click();
    await expect(templates(page).nth(0)).not.toBeChecked();
    // The choice stays over a reload, as the words do.
    await page.reload();
    await expect(templates(page).nth(1)).toBeChecked();
    await templates(page).nth(1).click();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(field(page)).toHaveAttribute("placeholder", "Say it in your words, or attach a script or pictures");
    await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");

    // Only the keyboard: one Tab stop, the arrows move, Space chooses and the field has the focus.
    await templates(page).nth(0).focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(templates(page).nth(2)).toBeFocused();
    await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
    await page.keyboard.press("Space");
    await expect(templates(page).nth(2)).toBeChecked();
    await expect(field(page)).toBeFocused();
    expect(sent).toEqual([]);
    // The thread of a show that exists has no cards.
    const { path: dir } = await post(page, "/olf/new", { title: "Low Tide", project_id: project });
    await visit(page, project, `/low-tide-${showKey(dir)}/direct/thread/new`);
    await expect(field(page)).toBeVisible();
    await expect(templates(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("a card alone starts the talk: the agent asks, and plans the films", async ({ page }) => {
    const { errors } = await boot(page);
    await templates(page).nth(0).click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("thread-message").first()).toContainText("I want to make an ad campaign.");
    const question = page.getByTestId("question-card");
    await question.getByText("A running shoe").click({ timeout: 30_000 });
    await question.getByText("Three films").click();
    await question.getByRole("button", { name: "Submit answers" }).click();
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned 3 films for Pellow", { timeout: 30_000 });
    await expect(page.getByTestId("plan").locator("h3")).toHaveText(["Characters", "First rain", "Rooftops", "Last light"]);
    expect(await said(page)).not.toMatch(/\bE\d\d\b|episode|season/i);
    // The project on a page of its own: the films by name, with their length and state. The way back goes to the talk.
    await page.getByTestId("panel-grow").click();
    await expect(title(page)).toHaveText("Pellow");
    await expect(page.getByTestId("grid-summary")).toHaveText("0 of 3 films approved");
    await expect(films(page)).toContainText([/First rain\s*30 s · 4 shots.*Not started\s*Not made\s*Not made/s, /Rooftops\s*30 s/, /Last light\s*30 s/]);
    await page.getByTestId("show-talk").click();
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned 3 films for Pellow");
    expect(errors).toEqual([]);
  });

  test("an ad campaign: the grid of films, a film, a shot, Find and the full cut say no code", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { at } = await planned(page, project, "Three films for a shoe", "ad");
    await visit(page, project, at);
    await expect(grid(page)).toHaveCount(3);
    await expect(page.getByTestId("grid-summary")).toHaveText("0 of 3 films approved");
    await expect(films(page).nth(0)).toContainText(/First rain\s*30 s · 4 shots.*1 to decide/s);
    await expect(grid(page).nth(1)).toContainText("A runner jumps from one wet roof to the next.");
    await expect(page.getByTestId("new-episode")).toHaveText(/New film/);
    const seen = [await said(page)];
    await grid(page).nth(0).press("Enter");
    await expect(title(page)).toHaveText("First rain");
    await expect(page.getByTestId("crumb-episode")).toHaveText("First rain");
    await expect(page.getByTestId("crumb-season")).toHaveCount(0);
    seen.push(await said(page));
    await shots(page).nth(0).press("Enter");
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", /sh010$/);
    seen.push(await said(page));
    await page.keyboard.press("Escape");
    await page.getByTestId("direct-play-cut").click();
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
    seen.push(await said(page));
    await page.keyboard.press("Escape");
    await page.getByTestId("find-episode").click();
    await expect(page.getByTestId("find-result")).toHaveText(["First rainHere", "Rooftops", "Last light"]);
    seen.push(await said(page));
    await page.getByTestId("find-query").fill("roof");
    await page.keyboard.press("Enter");
    await expect(title(page)).toHaveText("Rooftops");
    for (const words of seen) expect(words).not.toMatch(/\bE\d\d\b|\bS\d\d?\b|\bsh\d{3}\b|episode|season/i);
    // The list of shows counts films.
    await showAction(page, "Close show");
    await expect(page.getByTestId("show-card")).toContainText("3 films");
    expect(errors).toEqual([]);
  });

  test("the board of a campaign: each film in its formats and versions, and a wish for the ones that are not made (COREPRODUC-1060)", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await pictured(page, dir, "e02");
    await again(page, dir, { of: "e02", title: "Rooftops, a slow end" });
    await again(page, dir, { of: "e02", frame: "9:16" });
    const roofs = films(page).nth(1);
    await visit(page, project, at);
    await expect(films(page)).toHaveCount(3); // another version and a tall one are no films of their own
    await expect(page.getByTestId("grid-summary")).toHaveText("0 of 3 films approved"); // the tall one has no pictures yet
    await expect(roofs).toContainText(/Rooftops\s*30 s · 3 shots\s*B\s*A\s*Approved.*Not started\s*Not made/s);
    await expect(roofs.getByTestId("board-none")).toHaveCount(1);
    // A shot of version B changes: its approved picture is of the old plan, and the board says so.
    const file = path.join(dir, "episodes/e04/scenes/s01.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/framing: \w+/, "framing: extreme_close_up"));
    await expect(roofs).toContainText(/B\s*A\s*Approved · 1 stale/);
    const seen = [await said(page)];
    // The picture opens the newest version; the letters and the buttons on its page open the others.
    await roofs.getByTestId("grid-card").nth(0).click();
    await expect(title(page)).toHaveText("Rooftops, a slow end · Wide B");
    const formats = page.getByTestId("film-format");
    await expect(formats).toHaveText(["Wide A", "Wide B", "Tall"]);
    await expect(formats.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(shots(page).nth(0)).toContainText("Shot 01");
    await formats.nth(2).click();
    await expect(title(page)).toHaveText("Rooftops · Tall");
    await expect(page.getByTestId("crumb-episode")).toHaveText("Rooftops · Tall");
    await expect(page.getByTestId("direct-grid")).toHaveAttribute("data-frame", "9:16");
    await expect(shots(page)).toHaveCount(3);
    seen.push(await said(page));
    await visit(page, project, at);
    // The arrow keys move over the pictures of the board.
    await grid(page).nth(0).focus();
    await page.keyboard.press("ArrowRight");
    await expect(films(page).nth(0).getByTestId("board-none").nth(0)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(roofs.getByTestId("grid-card").nth(1)).toBeFocused();
    await page.getByTestId("board-version").nth(1).click();
    await expect(title(page)).toHaveText("Rooftops"); // version A, the first one
    // One picture of the tall film: a dot on its button and on the board says that it waits.
    const tall = Object.keys((await read(page, dir)).shots).filter((id) => id.startsWith("e05/"));
    await post(page, "/olf/render", { path: dir, shot: tall[0], kind: "keyframe" });
    await visit(page, project, at);
    await expect(roofs.getByTestId("board-cell").nth(1).getByTestId("card-dot")).toHaveAttribute("data-tone", "decide");
    await expect(roofs).toContainText("1 to decide");
    // What is not made is a wish in the message field of the talk, below the words that are there. Nothing is sent.
    await page.getByTestId("show-talk").click();
    await expect(page).toHaveURL(talkUrl);
    await field(page).fill("One more thing.");
    await films(page).nth(0).getByTestId("board-none").nth(0).click();
    await expect(field(page)).toHaveValue("One more thing.\nMake First rain tall too (9:16).");
    await expect(field(page)).toBeFocused();
    await expect(films(page)).toHaveCount(3); // the project stays beside the talk
    seen.push(await said(page));
    for (const words of seen) expect(plain(words)).not.toMatch(/\bE\d\d\b|\bS\d\d?\b|\bsh\d{3}\b|episode|season/i);
    // The same from the wide page: it goes to the talk.
    await field(page).fill("");
    await page.getByTestId("panel-grow").click();
    await films(page).nth(2).getByTestId("board-none").nth(1).click();
    await expect(page).toHaveURL(talkUrl);
    await expect(field(page)).toHaveValue("Make Last light square too (1:1).");
    expect(errors).toEqual([]);
  });

  test("a tall film is exported whole, with no tall copy of it (COREPRODUC-1060)", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await pictured(page, dir, "e01");
    await again(page, dir, { of: "e01", frame: "9:16" });
    await pictured(page, dir, "e04");
    await post(page, "/olf/render", { path: dir, shot: "e04/s01/sh010", kind: "video" });
    expect((await page.request.patch("/vinci-api/olf/take", { data: { path: dir, take: "e04/s01/sh010/v1", status: "approved", cut: true } })).ok()).toBe(true);
    await visit(page, project, `${at}/e04/cut`);
    // The viewer has the shape of the film (COREPRODUC-1072), and fits in the page. On a phone it is behind its bar.
    const picture = page.getByTestId("player-picture");
    for (const [width, height] of [[1024, 600], [390, 844], [1280, 800]]) {
      await page.setViewportSize({ width, height });
      if (width === 390) await page.getByTestId("takes-toggle").click();
      await expect.poll(async () => { const box = await picture.boundingBox(); return box ? Math.round((box.width / box.height) * 100) : 0; }, `${width}x${height}`).toBe(56);
    }
    await showAction(page, "Export film");
    const dialog = page.getByTestId("export-dialog");
    await expect(dialog).toContainText(/First rain · Tall.*Film\s*1080 × 1920/s);
    await expect(dialog.getByTestId("export-tall")).toHaveCount(0);
    await dialog.getByTestId("export-run").click();
    const files = dialog.getByTestId("export-files");
    await expect(files.getByRole("listitem").first()).toContainText("Film", { timeout: 60_000 });
    await expect(files).not.toContainText("Tall copy");
    await expect(files.getByTestId("export-save").first()).toHaveAttribute("download", "Pellow First rain Tall.mp4");
    expect(errors).toEqual([]);
  });

  test("an ad campaign: its pages say who has no picture, and the talk draws film by film", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad", false);
    const undrawn = page.getByTestId("shows-undrawn");
    await visit(page, project, at);
    await expect(undrawn).toContainText("The runner has no picture yet. The characters are drawn before the shots.");
    await grid(page).nth(1).click();
    await expect(title(page)).toHaveText("Rooftops");
    await expect(page.getByTestId("batch-animate")).toHaveCount(0);
    await undrawn.getByRole("button", { name: "Open the talk" }).click();
    await expect(page).toHaveURL(talkUrl);
    await say(page, "Good. Draw it.");
    await expect(popup(page)).toContainText(/Approve 4 pictures.*First rain · Shots 01–04.*Shot 01\s*Shot 02\s*Shot 03\s*Shot 04/s, { timeout: 60_000 });
    expect(await said(page)).not.toMatch(/\bE\d\d\b|\bsh\d{3}\b|episode|season/i);
    await pressNew(approve(page));
    await expect(popup(page)).toContainText("Approve 4 videos", { timeout: 60_000 });
    await pressNew(approve(page));
    // The first film is ready: the second one.
    await expect(popup(page)).toContainText(/Approve 3 pictures.*Rooftops · Shots 01–03/s, { timeout: 60_000 });
    expect((await approved(page, dir)).map((id) => id.slice(0, 3))).toEqual(Array(8).fill("e01"));
    expect(errors).toEqual([]);
  });

  test("the videos of one film: the pressed button keeps the focus, then the title has it", async ({ page }) => {
    // Bug fixed (since the first version, each press, found in a review, 0 reports, COREPRODUC-1044): the focus was nowhere, and
    // Escape did nothing.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await pictured(page, dir, "e02");
    await visit(page, project, `${at}/e02`);
    const videos = page.getByTestId("batch-animate");
    await expect(videos).toHaveText("Render 3 videos · $0");
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · 3 in the cut · Nothing to decide");
    await videos.focus();
    await page.keyboard.press("Enter");
    await expect(videos).toHaveAttribute("aria-disabled", "true");
    await expect(videos).toBeFocused();
    await expect(page.getByTestId("direct-summary")).toContainText("3 to decide", { timeout: 60_000 });
    await expect(title(page)).toBeFocused();
    await expect(videos).toHaveCount(0);
    const { takes } = await read(page, dir);
    expect(Object.keys(takes).filter((id) => /\/v\d$/.test(id)).map((id) => id.slice(0, 3))).toEqual(Array(3).fill("e02"));
    expect(errors).toEqual([]);
  });

  test("a talk about the whole show offers the next step too, and a film that it adds comes last", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "A quiet movie about a train", "movie");
    await visit(page, project, `${at}/thread/new`);
    await say(page, "one more episode");
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("thread-message").last()).toContainText("I added the episode Low Tide", { timeout: 30_000 });
    await expect(popup(page)).toHaveCount(0); // it offers nothing by itself
    await say(page, "Good. Draw it.");
    await expect(popup(page)).toContainText(/Approve 8 pictures.*Shots 01–08/s, { timeout: 60_000 });
    await pressNew(approve(page));
    await expect(popup(page)).toContainText("Approve 8 videos", { timeout: 60_000 });
    await pressNew(approve(page));
    await expect(popup(page)).toContainText(/Approve 1 picture.*Low Tide · Shot 01/s, { timeout: 60_000 });
    expect((await approved(page, dir)).length).toBe(16);
    expect(errors).toEqual([]);
  });

  test("a film that an agent takes out: its page and its full cut open what is left, with a sentence", async ({ page }) => {
    // Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1042): the page said "This show
    // has no films yet", with no way to the others.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await visit(page, project, `${at}/e03`);
    await expect(shots(page)).toHaveCount(3);
    await takeOut(page, dir, "e03");
    await expect(gone(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(talkUrl); // the talk of the show, with what is left beside it
    await expect(grid(page)).toHaveCount(2);
    await visit(page, project, `${at}/e02/cut`);
    await expect(page.getByTestId("crumb-episode")).toHaveText("Rooftops");
    await takeOut(page, dir, "e02");
    await expect(gone(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(talkUrl);
    await expect(shots(page).first()).toBeVisible(); // one film: its shots are below its row of the board
    await expect(films(page)).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("a film that goes out of a plan: a shot with its note opens the note, and the film opens the talk", async ({ page }) => {
    // Bugs fixed before release (found in a review, 0 reports, COREPRODUC-1042): with a note in the address the page said
    // "This show has no films yet", and the page of a talk lost the sentence.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad", false);
    const { thread } = await post(page, "/olf/threads", { path: dir, shot: "e03/s01/sh010", parts: ["Too dark."], cites: [] });
    await visit(page, project, `${at}/e03/s01/sh010/${thread}`);
    await expect(page.getByTestId("thread-message")).toContainText("Too dark.");
    await takeOut(page, dir, "e03");
    await expect(gone(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(new RegExp(`/direct/thread/${thread}$`));
    await expect(page.getByTestId("thread-message")).toContainText("Too dark.");
    await visit(page, project, `${at}/e02`);
    await expect(shots(page)).toHaveCount(3);
    await takeOut(page, dir, "e02");
    await expect(gone(page)).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("plan-episode")).toHaveCount(1);
    await page.waitForTimeout(1500); // the page of the talk changes its own address: the sentence stays
    await expect(gone(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the price of the videos comes back after a stop of the engine, and a video of another window is no failure", async ({ page }) => {
    // Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): the button stayed away until the show changed.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await pictured(page, dir, "e02");
    await page.route("**/vinci-api/olf/batch", (route) => route.fulfill({ status: 500, body: "Internal Server Error" }));
    await visit(page, project, `${at}/e02`);
    await expect(shots(page)).toHaveCount(3);
    const videos = page.getByTestId("batch-animate");
    await expect(videos).toHaveCount(0);
    await page.unroute("**/vinci-api/olf/batch");
    await expect(videos).toHaveText("Render 3 videos · $0", { timeout: 15_000 });
    const one = "e02/s01/sh010";
    await page.route("**/vinci-api/olf/render", (route) => (route.request().postData()?.includes(one) ? route.fulfill({ status: 412, json: { detail: "made in another window" } }) : route.continue()));
    await videos.click();
    await expect(page.getByTestId("shows-notice")).toContainText("1 left out: it changed in the meantime", { timeout: 60_000 });
    await page.unroute("**/vinci-api/olf/render");
    await expect(videos).toHaveText("Render 1 video · $0");
    expect(errors).toEqual([]);
  });

  test("a new person with no picture, or a broken file: the page of a film says why nothing renders, and shows the way", async ({ page }) => {
    // Bug fixed (since the batch buttons, each time; found with a show of v0.5.2, 0 reports, COREPRODUC-1044): nothing renders
    // while the show has an error, and the page of the film had no button for its videos and no reason.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await pictured(page, dir, "e02");
    await visit(page, project, `${at}/e02`);
    const [videos, undrawn, broken] = ["batch-animate", "shows-undrawn", "shows-banner"].map((id) => page.getByTestId(id));
    await expect(videos).toHaveText("Render 3 videos · $0");
    const tomas = { kind: "character", name: "Tomas", description: "A postman of 60 with a grey beard." };
    await replan(page, dir, "Tomas brings the shoes.", { entries: [tomas], shots: { "e03/s01/sh010": ["Tomas"] } });
    await expect(undrawn).toContainText("Tomas has no picture yet. The characters are drawn before the shots.", { timeout: 30_000 });
    await expect(broken).toHaveCount(0); // he is no fault
    await expect(videos).toHaveCount(0);
    await undrawn.getByRole("button", { name: "Open World" }).click();
    await expect(page).toHaveURL(/\/world$/);
    await expect(undrawn).toHaveCount(0);
    const card = page.locator('.w-card[data-id="char/tomas"]');
    await card.locator(".olf-gcard").click();
    await pressNew(page.getByRole("button", { name: "Draw it" }));
    await expect(page.getByTestId("world-entry").locator("img").first()).toBeVisible({ timeout: 30_000 });
    await visit(page, project, `${at}/e02`);
    await expect(videos).toHaveText("Render 3 videos · $0", { timeout: 15_000 });
    await expect(undrawn).toHaveCount(0);
    // An error in a file, also one that a card of World shows.
    const file = path.join(dir, "bible/characters/tomas/tomas.yaml");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nsheets: 5\n`);
    await expect(broken).toContainText("This show has 1 error. Render stays off until you fix the files.", { timeout: 15_000 });
    await expect(videos).toHaveCount(0);
    await broken.getByRole("button", { name: "Show them" }).click();
    await expect(page).toHaveURL(/\/world$/);
    await expect(broken).toHaveCount(0); // the card has it
    await expect(card).toContainText("Vinci cannot read it");
    expect(errors).toEqual([]);
  });

  test("a movie: its story scene by scene on a page of its own, the shots of one scene, and the way back", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { at } = await planned(page, project, "An old man gives his ticket away", "movie");
    await visit(page, project, at);
    await expect(title(page)).toHaveText("The Last Train");
    await expect(page.getByTestId("direct-summary")).toHaveText("0 of 4 scenes approved");
    await expect(scenes(page)).toContainText([/Scene 1\s*Market street, night/s, /Scene 2\s*Tea stall, night/s, /Scene 3\s*Night train, night/s, /Scene 4\s*Platform, dawn/s]);
    await expect(story(page)).toHaveCount(8);
    const seen = [await said(page)];
    // The arrows move over the shots of all scenes, and a press opens one.
    await story(page).nth(0).focus();
    await page.keyboard.press("End");
    await expect(story(page).nth(7)).toBeFocused();
    await story(page).nth(3).press("Enter");
    await expect(page).toHaveURL(/\/direct\/e01\/s02\/sh020$/);
    await expect(page.getByTestId("direct-back")).toHaveAccessibleName(/Scene 2/);
    await expect(page.getByTestId("crumb-scene")).toHaveText("Scene 2");
    seen.push(await said(page));
    // Back goes to the shots of the scene, then to the story at that scene; the shot that was open has the focus.
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/direct\/e01\/s02$/);
    await expect(title(page)).toHaveText("Tea stall");
    await expect(shots(page)).toHaveCount(3);
    await expect(shots(page).nth(1)).toBeFocused();
    seen.push(await said(page));
    await page.reload();
    await expect(title(page)).toHaveText("Tea stall");
    await page.keyboard.press("Escape");
    await expect(scenes(page)).toHaveCount(4);
    await expect(scenes(page).nth(1).getByTestId("story-shot").first()).toBeFocused();
    await page.goBack();
    await expect(title(page)).toHaveText("Tea stall");
    // Another scene from the path, and a new scene from the first page.
    await page.getByTestId("crumb-menu").click();
    await page.getByTestId("crumb-option").filter({ hasText: "Scene 4 · Platform" }).click();
    await expect(title(page)).toHaveText("Platform");
    await page.getByTestId("add-shot").click();
    await expect(page.getByTestId("add-shot-scene")).toHaveValue("e01/s04");
    await page.keyboard.press("Escape");
    await page.getByTestId("crumb-show").click();
    await page.getByTestId("add-shot").click();
    await expect(page.getByRole("dialog", { name: "Add a scene" }).getByTestId("add-scene-heading")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("direct-play-cut").click();
    await expect(page.getByTestId("direct-back")).toHaveAccessibleName(/scenes/i);
    seen.push(await said(page));
    for (const words of seen) expect(words).not.toMatch(/\bE\d\d\b|\bS\d\d?\b|\bsh\d{3}\b|episode|season/i);
    // A scene that is not there is an unknown place.
    await visit(page, project, `${at}/e01/s09`);
    await expect(page.getByText("That place is not in this show.")).toBeVisible();
    await expect(scenes(page)).toHaveCount(4);
    // Beside the talk a scene of the path is a place in the story.
    await page.getByTestId("show-talk").click();
    await expect(page).toHaveURL(talkUrl);
    await story(page).nth(0).click();
    await expect(page).toHaveURL(/\/direct\/e01\/s01\/sh010\/th-/);
    await page.getByTestId("crumb-menu").click();
    await page.getByTestId("crumb-option").filter({ hasText: "Scene 4 · Platform" }).click();
    await expect(page.getByTestId("crumb-scene")).toHaveText("Scene 4");
    await expect(scenes(page).nth(3)).toBeInViewport();
    await expect(page.getByTestId("talk")).toBeVisible();
    await showAction(page, "Close show");
    await expect(page.getByTestId("show-card")).toContainText("4 scenes");
    expect(errors).toEqual([]);
  });

  test("a movie that is tall too keeps its story as the first page (COREPRODUC-1060)", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "An old man gives his ticket away", "movie");
    await again(page, dir, { of: "e01", frame: "9:16" });
    await visit(page, project, at);
    await expect(title(page)).toHaveText("The Last Train");
    await expect(scenes(page)).toHaveCount(4);
    await expect(page.getByTestId("film-format")).toHaveText(["Wide", "Tall"]);
    await expect(page.getByTestId("find-episode")).toHaveCount(0); // one movie: nothing to find
    await page.getByTestId("film-format").nth(1).click();
    await expect(title(page)).toHaveText("The Last Train · Tall");
    await expect(page.getByTestId("crumb-episode")).toHaveText("Tall");
    await expect(page.getByTestId("story")).toHaveAttribute("data-frame", "9:16");
    await story(page).nth(3).click();
    await expect(page).toHaveURL(/\/direct\/e02\/s02\/sh020$/);
    await expect(page.locator(".olf-crumbs")).toHaveText(/The Last Train\s*\/\s*Tall\s*\/\s*Scene 2/);
    expect(plain(await said(page))).not.toMatch(/\bE\d\d\b|\bS\d\d?\b|\bsh\d{3}\b|episode|season/i);
    await page.keyboard.press("Escape");
    await expect(title(page)).toHaveText("Tea stall");
    await page.keyboard.press("Escape");
    await expect(title(page)).toHaveText("The Last Train · Tall");
    // Beside the talk: the same two buttons, and Wide is the first page of the project again.
    await page.getByTestId("show-talk").click();
    await expect(page.getByTestId("talk")).toBeVisible();
    await expect(page.getByTestId("plan")).toHaveAttribute("data-film", "e02");
    await page.getByTestId("film-format").nth(0).click();
    await expect(page.getByTestId("plan")).not.toHaveAttribute("data-film", /./);
    await expect(scenes(page)).toHaveCount(4);
    // The list of shows counts one movie.
    await showAction(page, "Close show");
    await expect(page.getByTestId("show-card")).toContainText("4 scenes");
    expect(errors).toEqual([]);
  });

  test("a second film with no shots yet is on the first page beside the first one", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "An old man gives his ticket away", "movie");
    await post(page, "/olf/episode", { path: dir, title: "The way back" });
    await visit(page, project, `${at}/thread/new`);
    await expect(page.getByTestId("project-episodes").getByTestId("grid-card")).toContainText([/8 shots|1:|\d+ s/, /The way back/]);
    await page.getByTestId("project-episodes").getByTestId("grid-card").nth(1).click();
    await expect(page.getByTestId("plan")).toContainText("No shots yet.");
    expect(errors).toEqual([]);
  });

  test("no choice: the agent takes the template from the words, or asks with the three pictures", async ({ page }) => {
    const { errors, project } = await boot(page);
    await field(page).fill("I need an ad for a running shoe");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message").last()).toContainText("I set this up as an ad campaign.", { timeout: 30_000 });
    await expect(page.getByTestId("template-card")).toHaveCount(0);
    await visit(page, project, "/new");
    await field(page).fill("I want to make something with my dog");
    await page.getByTestId("composer-send").click();
    // Its own choice is on. The person can take it with one press, choose another one, or write (COREPRODUC-1060).
    const [question, submit] = [page.getByTestId("template-card"), page.getByTestId("template-submit")];
    await expect(question).toContainText(/What do we make\?\s*Claude Code/, { timeout: 30_000 });
    await expect(page.getByTestId("thread-message").nth(1)).toContainText("I would take the campaign");
    await expect(templates(page)).toHaveText([/^Ad campaign/, /^Movie/, /^Series/]);
    await expect(templates(page).first()).toHaveAttribute("aria-checked", "true");
    await expect(submit).toHaveText("Make an ad campaign");
    await templates(page).nth(1).click();
    await templates(page).nth(1).click(); // a second press takes nothing back: one is always on
    await expect(submit).toHaveText("Make a movie");
    await page.reload();
    await expect(submit).toHaveText("Make a movie");
    await submit.click();
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId("thread-message").last()).toContainText("four scenes", { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test("a change of mind: the talk makes it a movie, and the takes stay", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "An old man gives his ticket away", "movie");
    const before = Object.keys((await read(page, dir)).takes);
    await visit(page, project, `${at}/thread/new`);
    await field(page).fill("Make it a series");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message").last()).toContainText("This is a series now.", { timeout: 30_000 });
    await visit(page, project, `${at}/e01/s02`); // an old link of the movie: the episode
    await expect(shots(page)).toHaveCount(8);
    await expect(page.getByTestId("crumb-episode")).toHaveText("E01");
    const [show] = [await read(page, dir)];
    expect(Object.keys(show.takes)).toEqual(before);
    expect(Object.values(show.takes).some((take) => (take as { stale?: boolean }).stale)).toBe(false);
    expect(errors).toEqual([]);
  });

  test("a show with strange names has them on every page", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    const file = path.join(dir, "bible/show.yaml");
    const text = readFileSync(file, "utf8");
    for (const word of ["Campaigns", "Films"]) expect(text).toContain(word);
    writeFileSync(file, text.replaceAll("Campaigns", "Aaas").replaceAll("Campaign", "Aaa").replaceAll("Films", "Bbbs").replaceAll("Film", "Bbb"));
    const old = /\bE\d\d\b|\bS\d\d?\b|\bsh\d{3}\b|episode|season|campaign|(?<!Export |No |the |in the |whole )\bfilms?\b/i;
    const pages: [string, RegExp][] = [["", /0 of 3 bbbs approved/], ["/e01", /First rain/], ["/e01/s01/sh010", /First rain · Shot 01/], ["/e01/cut", /First rain/], ["/thread/new", /a new bbb/]];
    for (const [place, want] of pages) {
      await visit(page, project, at + place);
      await expect(page.getByTestId("crumb-show")).toHaveText("Pellow");
      await expect.poll(() => said(page)).toMatch(want);
      expect((await said(page)).replaceAll("Three films for a shoe", ""), place).not.toMatch(old);
    }
    await visit(page, project, at);
    await page.getByTestId("new-episode").click();
    await expect(page.getByRole("dialog", { name: "Add a bbb" }).getByRole("button", { name: "Add bbb" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("find-episode").click();
    await expect(page.getByRole("heading", { name: "Find a bbb" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByTestId("activity-button").click();
    await expect(page.getByTestId("activity")).toBeVisible();
    expect((await said(page)).replaceAll("Three films for a shoe", "").replace(/I planned.*/g, "")).not.toMatch(old);
    // With seasons on the first page: two of them, one with no name.
    await post(page, "/olf/episode", { path: dir, title: "Harbor", season: null }).catch(() => undefined);
    await showAction(page, "Close show");
    await expect(page.getByTestId("show-card")).toContainText("bbbs");
    expect(errors).toEqual([]);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test("the cards are one row that scrolls, with the field and Send above them", async ({ page }) => {
      const { errors } = await boot(page);
      await expect(templates(page)).toHaveCount(3);
      const [first, last, send] = await Promise.all([templates(page).nth(0).boundingBox(), templates(page).nth(2).boundingBox(), page.getByTestId("composer-send").boundingBox()]);
      expect(first!.y).toBe(last!.y);
      expect(last!.x).toBeGreaterThan(390);
      expect(send!.y + send!.height).toBeLessThan(844);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await templates(page).nth(2).scrollIntoViewIfNeeded();
      await templates(page).nth(2).tap();
      await expect(field(page)).toHaveAttribute("placeholder", "Tell me about the world and the people in it");
      expect(errors).toEqual([]);
    });

    test("the board of a campaign: three formats in a row, with room for a thumb, and a wish closes the project (COREPRODUC-1060)", async ({ page }) => {
      const { errors, project } = await boot(page);
      const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
      await pictured(page, dir, "e01");
      await again(page, dir, { of: "e01" });
      const { thread } = (await (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json()).threads.map((row: { id: string }) => ({ thread: row.id }))[0];
      await visit(page, project, `${at}/thread/${thread}`);
      await page.getByTestId("crumb-show").tap(); // on a phone the project is behind its name
      await expect(films(page)).toHaveCount(3);
      const cells = await films(page).nth(0).getByTestId("board-cell").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect));
      expect(new Set(cells.map((one) => Math.round(one.top))).size).toBe(1);
      expect(cells[2].right).toBeLessThanOrEqual(390);
      for (const box of await page.getByTestId("board-version").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect))) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.9);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
      await films(page).nth(1).getByTestId("board-none").first().tap();
      await expect(page.getByTestId("board")).toBeHidden();
      await expect(field(page)).toHaveValue("Make Rooftops tall too (9:16).");
      expect(errors).toEqual([]);
    });
  });
});
