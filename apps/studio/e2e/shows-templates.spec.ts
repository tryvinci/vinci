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

const templates = (page: Page) => page.getByTestId("template");
const field = (page: Page) => page.getByTestId("composer-text");
/** Press a button that just came: in its first 400 ms a step takes no press, so a double click is one press (`ARM_MS`). */
const pressNew = async (button: Locator) => (await button.page().waitForTimeout(450), await button.click());
const grid = (page: Page) => page.getByTestId("grid-card");
const scenes = (page: Page) => page.getByTestId("scene-card");
const shots = (page: Page) => page.getByTestId("direct-card");
/** The heading of a grid. */
const title = (page: Page) => page.locator('[data-testid="grid-page"] h1, [data-testid="direct-page"] h1');
/** The fake agent changes the plan in a new thread about the whole show. */
async function replan(page: Page, dir: string, words: string, plan: Record<string, unknown>): Promise<void> {
  const { thread } = await post(page, "/olf/threads", { path: dir, parts: [`${words}\n!${JSON.stringify({ tool: "plan", ...plan })}`], cites: [] });
  await post(page, "/olf/threads/agent", { path: dir, thread, agent: "cursor_agent" });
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
    // Its first page: the films by name, with their length and state.
    await page.getByTestId("crumb-show").click();
    await expect(title(page)).toHaveText("Pellow");
    await expect(page.getByTestId("grid-summary")).toHaveText("0 of 3 films approved");
    await expect(grid(page)).toContainText([/First rain.*30 s · Not started/s, /Rooftops.*30 s/s, /Last light.*30 s/s]);
    expect(errors).toEqual([]);
  });

  test("an ad campaign: the grid of films, a film, a shot, Find and the full cut say no code", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { at } = await planned(page, project, "Three films for a shoe", "ad");
    await visit(page, project, at);
    await expect(grid(page)).toHaveCount(3);
    await expect(page.getByTestId("grid-summary")).toHaveText("0 of 3 films approved");
    await expect(grid(page).nth(0)).toContainText("30 s · 1 to decide");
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

  test("the page of a film draws its people first, and says it one time", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad", false);
    await visit(page, project, at);
    await expect(page.getByTestId("shows-undrawn")).toHaveText(/^The runner has no picture yet/); // the grid of the films has no step
    await grid(page).nth(1).click();
    await expect(title(page)).toHaveText("Rooftops");
    await expect(page.getByTestId("draw-cast")).toHaveText("Draw The runner");
    await expect(page.getByTestId("shows-undrawn")).toHaveCount(0);
    await page.getByTestId("draw-cast").click();
    await expect(page.getByTestId("draw-pictures")).toHaveText("Draw 3 shots", { timeout: 30_000 });
    expect(Object.keys((await read(page, dir)).takes)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("the page of a film draws the shots that have no picture", async ({ page }) => {
    // Bug fixed (found in a review before the release, 0 reports, COREPRODUC-1041): only the first talk had the button.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    const draw = page.getByTestId("draw-pictures");
    await visit(page, project, at);
    await grid(page).nth(1).click();
    await expect(title(page)).toHaveText("Rooftops");
    await expect(draw).toHaveText("Draw 3 shots");
    // The page loads again after the first of them: the rest is offered.
    let left = 1;
    await page.route("**/vinci-api/olf/render", (route) => (left-- > 0 ? route.continue() : new Promise(() => undefined)));
    await draw.click();
    await expect(draw).toContainText("Drawing 2 of 3", { timeout: 30_000 });
    await page.reload();
    await page.unroute("**/vinci-api/olf/render");
    await expect(draw).toHaveText("Draw 2 shots");
    // While another window draws one of them, this one waits.
    const second = `/vinci-api/olf/project?path=${encodeURIComponent(dir)}`;
    await page.route(`**${second}*`, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), renders: [{ shot: "e02/s01/sh020", kind: "keyframe" }] } }).catch(() => undefined); // the page reads often: one read can be on its way at `unroute`
    });
    await page.reload();
    await expect(draw).toHaveText("Drawing…");
    await expect(draw).toHaveAttribute("aria-disabled", "true");
    await page.unroute(`**${second}*`);
    await page.reload();
    await expect(draw).toHaveText("Draw 2 shots");
    await draw.click();
    const approve = page.getByTestId("draw-approve");
    await expect(approve).toHaveText("Approve 3 pictures", { timeout: 60_000 });
    await expect(page.getByTestId("direct-summary")).toContainText("3 to decide");
    await expect(shots(page).locator("img")).toHaveCount(3);
    // One press for all, then the videos, and the next film stays as it is (COREPRODUC-1044).
    await pressNew(approve);
    await expect(page.getByTestId("batch-animate")).toHaveText("Render 3 videos · $0");
    await expect(page.getByTestId("plan-step")).toHaveCount(0);
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · 3 in the cut · Nothing to decide");
    // The pressed button keeps the focus while it works, then the title has it. Bug fixed (since the first version, each press,
    // found in a review, 0 reports, COREPRODUC-1044): the focus was nowhere, and Escape did nothing.
    await page.getByTestId("batch-animate").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("batch-animate")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("batch-animate")).toBeFocused();
    await expect(approve).toHaveText("Approve 3 videos", { timeout: 60_000 });
    await expect(title(page)).toBeFocused();
    await pressNew(approve);
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · 3 in the cut · Nothing to decide");
    await expect(page.getByTestId("plan-step")).toHaveCount(0);
    expect(Object.entries<{ status: string }>((await read(page, dir)).takes).filter(([, take]) => take.status === "approved").map(([id]) => id.slice(0, 3))).toEqual(Array(6).fill("e02"));
    expect(errors).toEqual([]);
  });

  test("a talk about the whole show offers the film that it planned", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "A quiet movie about a train", "movie");
    for (const shot of Object.keys((await read(page, dir)).shots)) if (!Object.keys((await read(page, dir)).takes).some((take) => take.startsWith(shot))) await post(page, "/olf/render", { path: dir, shot, kind: "keyframe" });
    await visit(page, project, `${at}/thread/new`);
    await expect(field(page)).toBeVisible();
    await expect(page.getByTestId("plan-step")).toHaveCount(0);
    await field(page).fill("one more episode");
    await page.getByTestId("composer-send").click();
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("thread-message").last()).toContainText("I added the episode Low Tide", { timeout: 30_000 });
    await expect(page.getByTestId("draw-pictures")).toHaveText("Draw the pictures of Low Tide");
    await page.getByTestId("draw-pictures").click();
    await expect(page.getByTestId("plan-step")).toHaveCount(0, { timeout: 60_000 });
    expect((await read(page, dir)).takes["e02/s01/sh010/kf1"]).toBeTruthy();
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
    await expect(page).toHaveURL(/\/season$/);
    await expect(grid(page)).toHaveCount(2);
    await visit(page, project, `${at}/e02/cut`);
    await expect(page.getByTestId("crumb-episode")).toHaveText("Rooftops");
    await takeOut(page, dir, "e02");
    await expect(gone(page)).toBeVisible({ timeout: 15_000 });
    await expect(title(page)).toHaveText("First rain"); // one film: its page is the start of the show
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

  test("a shot with an open note waits: the step says so and opens it, and a newer take is the answer", async ({ page }) => {
    // Bug fixed before release (found in a review, 0 reports, COREPRODUC-1044): each open note kept its shot out until a person
    // settled it. After the change, and for each video, no button came back, and the page did not say why.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    const [one, two, three] = ["sh010", "sh020", "sh030"].map((id) => `e02/s01/${id}`);
    const again = (shot: string) => post(page, "/olf/render", { path: dir, shot, kind: "keyframe" });
    await post(page, "/olf/batch", { path: dir, episode: "e02", mode: "keyframes", yes: true });
    const notes = [];
    for (const shot of [one, two, three]) notes.push((await post(page, "/olf/threads", { path: dir, shot, parts: ["Too dark."], cites: [] })).thread);
    await visit(page, project, `${at}/e02`);
    const [step, way, approve, videos] = ["plan-step", "next-way", "draw-approve", "batch-animate"].map((id) => page.getByTestId(id));
    await expect(step).toContainText("3 shots have an open note.");
    await expect(way).toHaveText("Open Shot 01");
    // Found in a review (0 reports, COREPRODUC-1044): the button was lower than its sentence, and at the right of it.
    const [said, button] = await Promise.all([page.getByTestId("plan-error").boundingBox(), way.boundingBox()]);
    expect(Math.abs(said!.y + said!.height / 2 - button!.y - button!.height / 2)).toBeLessThan(2);
    await way.click();
    await expect(page).toHaveURL(new RegExp(`/direct/${one}`));
    await expect(page.getByTestId("thread-message")).toContainText("Too dark.");
    await page.waitForTimeout(1000); // the times of notes and takes are in whole seconds
    await Promise.all([again(one), again(two)]);
    await page.getByTestId("direct-back").click();
    await expect(approve).toHaveText("Approve the other 2 pictures");
    // The engine starts again while the page asks for the price: the button comes back with no reload of the page. Found in a
    // review (0 reports, COREPRODUC-1044): it stayed away until the show changed.
    await page.route("**/vinci-api/olf/batch", (route) => route.fulfill({ status: 500, body: "Internal Server Error" }));
    await pressNew(approve);
    await expect(page.getByTestId("shows-notice")).toBeVisible();
    await expect(videos).toHaveCount(0);
    await page.unroute("**/vinci-api/olf/batch");
    // Another window makes one of the two videos: that is no failure.
    await expect(videos).toHaveText("Render 2 videos · $0", { timeout: 15_000 });
    await page.route("**/vinci-api/olf/render", (route) => (route.request().postData()?.includes(one) ? route.fulfill({ status: 412, json: { detail: "made in another window" } }) : route.continue()));
    await videos.click();
    await expect(page.getByTestId("shows-notice")).toContainText("1 left out: it changed in the meantime", { timeout: 60_000 });
    await page.unroute("**/vinci-api/olf/render");
    await expect(videos).toHaveText("Render 1 video · $0");
    await videos.click();
    await expect(approve).toHaveText("Approve the other 2 videos", { timeout: 60_000 }); // the notes from before them are open
    await pressNew(approve);
    await expect(step).toContainText("Shot 03 has an open note.");
    await expect(way).toHaveText("Open Shot 03");
    expect((await page.request.patch("/vinci-api/olf/threads", { data: { path: dir, thread: notes[2], settled: true } })).ok()).toBe(true);
    await expect(approve).toHaveText("Approve 1 picture");
    expect(errors).toEqual([]);
  });

  test("a new person of another film has no picture: a film with videos to render offers to draw them", async ({ page }) => {
    // Bug fixed (since the batch buttons, each time; found with a show of v0.5.2, 0 reports, COREPRODUC-1044): nothing renders
    // while the show has an error, and the page of the film had no button for its videos and no reason.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "Three films for a shoe", "ad");
    await post(page, "/olf/batch", { path: dir, episode: "e02", mode: "keyframes", yes: true });
    await visit(page, project, `${at}/e02`);
    const [cast, approve, videos] = ["draw-cast", "draw-approve", "batch-animate"].map((id) => page.getByTestId(id));
    await expect(approve).toHaveText("Approve 3 pictures");
    const tomas = { kind: "character", name: "Tomas", description: "A postman of 60 with a grey beard." };
    await replan(page, dir, "Tomas brings the shoes.", { entries: [tomas], shots: { "e03/s01/sh010": ["Tomas"] } });
    await expect.poll(async () => (await read(page, dir)).issues.filter((one: { level: string }) => one.level === "error").length, { timeout: 30_000 }).toBe(1);
    await pressNew(approve); // an approval does not need him
    await expect(cast).toHaveText("Draw Tomas");
    await expect(videos).toHaveCount(0);
    await pressNew(cast);
    await expect(videos).toHaveText("Render 3 videos · $0", { timeout: 60_000 });
    await expect(cast).toHaveCount(0);
    const scene = path.join(dir, "episodes/e03/scenes/s01.yaml"); // any other error: World has it
    writeFileSync(scene, readFileSync(scene, "utf8").replace(/^location: .*$/m, "location: loc/attic"));
    await expect(page.getByTestId("plan-error")).toHaveText("This show has errors.", { timeout: 15_000 });
    await page.getByTestId("next-way").click();
    await expect(page).toHaveURL(/\/world$/);
    expect(errors).toEqual([]);
  });

  test("a movie: the pictures are approved scene by scene, on the page that shows them", async ({ page }) => {
    // Bug fixed before release (found in two reviews, 0 reports, COREPRODUC-1044): one press on the first page approved all
    // the pictures of the movie, and it shows one of each scene.
    const { errors, project } = await boot(page);
    const { dir, at } = await planned(page, project, "An old man gives his ticket away", "movie");
    await post(page, "/olf/batch", { path: dir, episode: "e01", mode: "keyframes", yes: true });
    const approved = async () => Object.values<{ status: string }>((await read(page, dir)).takes).filter((take) => take.status === "approved").length;
    await visit(page, project, at);
    const approve = page.getByTestId("draw-approve");
    await expect(approve).toHaveText("Look at 8 pictures");
    await page.waitForTimeout(450);
    await approve.dblclick(); // the second click is on the page of the scene
    let done = 0;
    for (const [scene, count] of [["Market street", 2], ["Tea stall", 3], ["Night train", 1], ["Platform", 2]] as const) {
      await expect(title(page)).toHaveText(scene);
      await expect(shots(page)).toHaveCount(count);
      await expect(approve).toHaveText(`Approve ${count} ${count === 1 ? "picture" : "pictures"}`);
      expect(await approved()).toBe(done);
      if (done + count === 8) await page.route("**/vinci-api/olf/batch", (route) => new Promise((go) => setTimeout(go, 1500)).then(() => route.continue()));
      await pressNew(approve);
      done += count;
      if (done === 8) break;
      await expect(approve).toHaveText(`Look at ${8 - done} pictures`);
      await pressNew(approve);
    }
    // The way goes on where the person is: the videos of the whole movie. It ended here, on a page with no button. And the
    // button had the number from before the last approval (found in a review, 0 reports): a quick press left a scene out.
    await expect(page.getByTestId("batch-animate")).toHaveText("Checking…");
    await expect(page.getByTestId("batch-animate")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("batch-animate")).toContainText("Render 8 videos");
    await page.unroute("**/vinci-api/olf/batch");
    await expect(page.getByTestId("plan-step")).toHaveCount(0);
    expect(await approved()).toBe(8);
    await expect(title(page)).toBeFocused(); // the button went with its press, and Escape still works
    await page.keyboard.press("Escape");
    await expect(title(page)).toHaveText("The Last Train");
    await expect(page.getByTestId("batch-animate")).toContainText("Render 8 videos");
    expect(errors).toEqual([]);
  });

  test("a movie: the grid of scenes, the shots of one, and the way back", async ({ page }) => {
    const { errors, project } = await boot(page);
    const { at } = await planned(page, project, "An old man gives his ticket away", "movie");
    await visit(page, project, at);
    await expect(title(page)).toHaveText("The Last Train");
    await expect(page.getByTestId("direct-summary")).toHaveText("0 of 4 scenes approved");
    await expect(scenes(page)).toContainText([/Market street.*Scene 1 · Night · 2 shots · 1 to decide/s, /Tea stall.*Scene 2 · Night · 3 shots/s, /Night train.*Scene 3 · Night · 1 shot/s, /Platform.*Scene 4 · Dawn · 2 shots/s]);
    const seen = [await said(page)];
    await scenes(page).nth(1).press("Enter");
    await expect(page).toHaveURL(/\/direct\/e01\/s02$/);
    await expect(title(page)).toHaveText("Tea stall");
    await expect(shots(page)).toHaveCount(3);
    await expect(page.getByTestId("crumb-scene")).toHaveText("Scene 2");
    seen.push(await said(page));
    await shots(page).nth(1).press("Enter");
    await expect(page).toHaveURL(/\/direct\/e01\/s02\/sh020$/);
    await expect(page.getByTestId("direct-back")).toHaveAccessibleName(/Scene 2/);
    seen.push(await said(page));
    // Back goes to the shots of the scene, then to the scenes; the card that was open has the focus.
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(/\/direct\/e01\/s02$/);
    await expect(shots(page).nth(1)).toBeFocused();
    await page.reload();
    await expect(title(page)).toHaveText("Tea stall");
    await page.keyboard.press("Escape");
    await expect(scenes(page)).toHaveCount(4);
    await expect(scenes(page).nth(1)).toBeFocused();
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
    await showAction(page, "Close show");
    await expect(page.getByTestId("show-card")).toContainText("4 scenes");
    expect(errors).toEqual([]);
  });

  test("no choice: the agent takes the template from the words, or asks when nothing fits", async ({ page }) => {
    const { errors, project } = await boot(page);
    await field(page).fill("I need an ad for a running shoe");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message").last()).toContainText("I set this up as an ad campaign.", { timeout: 30_000 });
    await expect(page.getByTestId("question-card")).toHaveCount(0);
    await visit(page, project, "/new");
    await field(page).fill("I want to make something with my dog");
    await page.getByTestId("composer-send").click();
    const question = page.getByTestId("question-card");
    await expect(question).toContainText("Which of these is nearest?", { timeout: 30_000 });
    await question.getByText("Movie", { exact: true }).click();
    await question.getByRole("button", { name: /^Submit/ }).click();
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
  });
});
