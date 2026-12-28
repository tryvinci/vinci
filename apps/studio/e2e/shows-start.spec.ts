import { type Locator, type Page, expect, test } from "@playwright/test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pageMenu, showAction } from "./cite";
import { pageErrors } from "./page-errors";

/**
 * New show is a talk with an agent (COREPRODUC-1013): the start page, the plan beside the talk, its next step, the
 * list and the guide. Each test has a project of its own, with no show. The agent is the fake one of e2e/fake-cli and
 * every picture is a $0 mock: no real agent and no paid model runs.
 */

const SAMPLE = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const IDEA = "A lighthouse keeper finds that the lamp burns something older than oil.";

type World = { errors: string[]; project: string };

/** The Studio on the Shows page of a new project, with the console watched. `guide`: a person who never saw the guide. */
async function boot(page: Page, { hash = "", guide = false } = {}): Promise<World> {
  const errors = pageErrors(page, /Failed to load resource/);
  const res = await page.request.post("/vinci-api/projects", { data: { name: `Start ${Date.now()}` } });
  const project = String((await res.json()).id);
  await page.addInitScript((keys) => keys.forEach((key) => localStorage.setItem(key, "done")), ["vinci-onboard-v1", ...(guide ? [] : ["vinci-shows-guide-v1"])]);
  await visit(page, project, hash);
  return { errors, project };
}

/** Go to a Shows link and wait until the Studio's boot is over (Next.js writes its own URL back while it starts). */
async function visit(page: Page, project: string, hash = ""): Promise<void> {
  await page.goto(`/?project=${project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${project}#shows${hash}`);
}

/** The shows of the project, as the list has them. */
const listed = async (page: Page, project: string): Promise<{ path: string; title: string; start: string }[]> =>
  (await (await page.request.get(`/vinci-api/olf/shows?project=${project}`)).json()).shows;

const field = (page: Page) => page.getByTestId("composer-text");
/** Press a button that just came: in its first 400 ms a step takes no press, so a double click is one press (`ARM_MS`). */
const pressNew = async (button: Locator) => (await button.page().waitForTimeout(450), await button.click());
const line = (page: Page) => page.getByTestId("stage-line");
const cards = (page: Page) => page.getByTestId("direct-card");
const people = (page: Page) => page.getByTestId("plan-character");
const question = (page: Page) => page.getByTestId("question-card");
const talkUrl = /#shows\/[^/]+\/direct\/thread\/th-/;

/** Close the open show: the list of shows. */
async function toList(page: Page): Promise<void> {
  await showAction(page, "Close show");
  await expect(page).toHaveURL(/#shows$/);
}

/** Write the first message and send it; the page of the talk opens. */
async function start(page: Page, words: string): Promise<void> {
  await field(page).fill(words);
  await page.getByTestId("composer-send").click();
  await expect(page).toHaveURL(talkUrl);
}

/** Say something in the talk, and wait for the agent's answer. */
async function say(page: Page, words: string, answer: string): Promise<void> {
  await field(page).fill(words);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message").last()).toContainText(answer, { timeout: 30_000 });
}

/** The question of the fake agent, answered: the boat comes home, for a phone. */
async function answer(page: Page): Promise<void> {
  await question(page).getByText("The boat comes home").click();
  await question(page).getByText("Vertical, 9:16").click();
  await question(page).getByRole("button", { name: "Submit answers" }).click();
  await expect(page.getByTestId("thread-message").last()).toContainText("I changed the plan", { timeout: 30_000 });
}

/** Give a data file to the field, as the clipboard of a person does. */
const paste = (page: Page, text: string) =>
  field(page).evaluate((box, words) => {
    const data = new DataTransfer();
    data.setData("text/plain", words);
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

test.describe("New show is a talk with an agent (COREPRODUC-1013)", () => {
  test.skip(!!process.env.PLAYWRIGHT_BASE_URL, "local Studio only: starts agents on the daemon's computer");

  test("an idea becomes a plan, then characters, then first pictures", async ({ page }) => {
    const { errors, project } = await boot(page);
    // A computer with no show: the Shows page is the start page, with the other ways as links.
    await expect(page.getByRole("heading", { name: "What do you want to make?" })).toBeVisible();
    await expect(field(page)).toHaveAttribute("placeholder", "Say it in your words, or attach a script or pictures");
    for (const way of ["shows-open-sample", "shows-import", "shows-open-folder"]) await expect(page.getByTestId(way)).toBeVisible();
    await expect(page.getByTestId("shows-new")).toHaveCount(0);
    // The first ready agent answers; a show cannot start with nobody.
    await expect(page.getByTestId("agent-chosen")).toHaveText("Claude Code");
    await page.getByTestId("agent-chosen").click();
    await expect(page.getByTestId("agent-option").filter({ hasText: "No agent" })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await start(page, `${IDEA} slowly`);
    // Empty dimmed cards until the agent wrote the first shot; no price while it works.
    await expect(line(page)).toHaveText("Plan · nothing is made yet");
    await expect(page.getByTestId("plan-blank").first()).toBeVisible();
    await expect(page.getByTestId("next-price")).toHaveCount(0);
    // The plan comes in parts, with no reload.
    await expect(page.locator(".olf-stage h2")).toHaveText("The Last Light");
    await expect(people(page)).toHaveCount(2);
    await expect(people(page).first()).toContainText("No picture yet");
    await expect(cards(page)).toHaveCount(8);
    await expect(page.getByTestId("plan-blank")).toHaveCount(0);
    await expect(line(page)).toHaveText("Plan · nothing is made yet · 2D anime · 16:9");
    await expect(cards(page).nth(0)).toContainText("The great lamp turns slowly above a dark sea.");
    await expect(cards(page).nth(3)).toContainText("Mira: “You are late again.”");
    // The path has only the show: the talk is about all of it, not about E01, whose cut loads there.
    await expect(page.getByTestId("crumb-show")).toHaveText("The Last Light");
    await expect(page.getByTestId("crumb-episode")).toHaveCount(0);
    const wide = (await cards(page).first().locator(".olf-gcard-still").boundingBox())!;
    expect(wide.width / wide.height).toBeCloseTo(16 / 9, 1);
    // The first note is on this page: Activity stays closed.
    await expect(page.getByTestId("activity-button")).toHaveAttribute("aria-expanded", "false");
    // No part of the plan is a field or a menu: the person says it.
    await expect(page.locator(".olf-stage").locator("input, select, textarea")).toHaveCount(0);

    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    // The questions are on the page one time, on the card: the talk has one line that unfolds their text.
    const asked = page.getByTestId("asked");
    await expect(asked).toHaveText(/^Asked 2 questions/);
    await expect(page.getByText("How does it end?")).toHaveCount(1);
    await asked.press("Enter");
    await expect(asked).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("thread-message").filter({ has: asked })).toContainText("The boat comes home: A warm and quiet end");
    await expect(page.getByTestId("thread-message").getByText("How does it end?")).toBeInViewport(); // not below the card
    await asked.press("Enter");
    await expect(asked).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("How does it end?")).toHaveCount(1);
    await answer(page);
    await expect(line(page)).toHaveText("Plan · nothing is made yet · 2D anime · 9:16");
    // The cards have the frame of the show, also with no picture; a character keeps its wide sheet.
    const [tall, person] = [cards(page).first().locator(".olf-gcard-still"), people(page).first().locator(".olf-gcard-still")];
    await expect.poll(async () => { const box = (await tall.boundingBox())!; return Math.round((box.width / box.height) * 100); }).toBe(56);
    const sheet = (await person.boundingBox())!;
    expect(sheet.width / sheet.height).toBeCloseTo(16 / 9, 1);
    await expect(cards(page).last()).toContainText("The boat lies safe below the lamp.");

    // One next step with its price. What costs nothing starts at once.
    await expect(page.getByTestId("next-price")).toHaveText("$0");
    await page.getByTestId("draw-cast").click();
    await expect(people(page).locator("img")).toHaveCount(2, { timeout: 30_000 });
    await people(page).first().click(); // a press opens the picture
    await expect(page.getByRole("dialog").locator("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(people(page).first()).toBeFocused();

    await page.getByTestId("draw-pictures").click();
    await expect(cards(page).locator("img")).toHaveCount(8, { timeout: 60_000 });
    await expect(line(page)).toHaveText("8 shots · 8 to decide · 2D anime · 9:16");
    await expect(page.getByTestId("draw-approve")).toHaveText("Approve 8 pictures"); // the next step of the film
    await expect(page.getByTestId("next-price")).toHaveCount(0);
    const [show] = await listed(page, project);
    expect([show.title, show.start]).toEqual(["The Last Light", ""]);
    expect(readdirSync(path.join(show.path, "takes/e01/s01/sh010")).filter((name) => name.endsWith(".yaml"))).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  test("the rail's Shows leaves the start page, and its words wait there; a link into a show never shows the list", async ({ page }) => {
    const { errors, project } = await boot(page);
    const made = await page.request.post("/vinci-api/olf/new", { data: { title: "Low Tide", project_id: project } });
    const { path: dir } = await made.json();
    await visit(page, project, "/new");
    await field(page).fill(IDEA);
    const rail = page.getByRole("button", { name: "Shows", exact: true }).first();
    await rail.click();
    await expect(page).toHaveURL(/#shows$/);
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    await page.getByTestId("shows-new").click();
    await expect(field(page)).toHaveValue(IDEA);
    await page.goBack();
    await page.getByTestId("show-card").click();
    await expect(page.getByTestId("crumb-show")).toHaveText("Low Tide");

    // A slow load: an empty page, with "Opening…" after half a second. The list never comes between.
    await page.addInitScript(() => {
      const seen = ((window as unknown as { seen: string[] }).seen = [] as string[]);
      new MutationObserver(() => {
        for (const id of ["shows-grid", "shows-listing"]) if (document.querySelector(`[data-testid="${id}"]`) && !seen.includes(id)) seen.push(id);
      }).observe(document, { childList: true, subtree: true });
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    let go: () => void = () => undefined;
    const hold = new Promise<void>((done) => (go = done));
    await page.route("**/vinci-api/olf/project?**", async (route) => (await hold, route.continue()));
    await page.reload();
    const words = page.getByTestId("shows-switching").getByText("Opening…");
    await expect(words).toBeVisible();
    expect(await words.evaluate((el) => getComputedStyle(el).animationDelay)).toBe("0.5s");
    expect(await seen()).toEqual([]);
    go();
    await expect(page.getByTestId("crumb-show")).toHaveText("Low Tide");
    expect(await seen()).toEqual([]);
    // Shows in the rail stops a slow load: the list, and nothing comes back over it.
    let later: () => void = () => undefined;
    const wait = new Promise<void>((done) => (later = done));
    await page.unroute("**/vinci-api/olf/project?**");
    await page.route("**/vinci-api/olf/project?**", async (route) => (await wait, route.continue()));
    await page.reload();
    await expect(words).toBeVisible();
    await rail.click();
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    later();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/#shows$/);
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    // An error goes to the list, with its words.
    await page.unroute("**/vinci-api/olf/project?**");
    await page.getByTestId("show-card").click();
    await expect(page.getByTestId("crumb-show")).toHaveText("Low Tide");
    await page.route("**/vinci-api/olf/project?**", (route) => route.fulfill({ status: 400, json: { detail: `${dir}: broken` } }));
    await page.reload();
    await expect(page.getByTestId("shows-error")).toContainText("broken");
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("the photo of a product is in the pictures of its shots", async ({ page }) => {
    // Bug fixed (first occurrence, found in the first real test, 0 reports, COREPRODUC-1039): it was in no shot.
    const { errors, project } = await boot(page);
    const photo = readFileSync(path.join(SAMPLE, "bible/characters/mira/sheet.png"));
    await page.getByTestId("composer").locator("input[type=file]").setInputFiles({ name: "can.png", mimeType: "image/png", buffer: photo });
    await expect(page.getByTestId("composer")).toContainText("can.png");
    await start(page, "An ad for our cold coffee in a can");
    const things = page.getByTestId("plan-thing");
    await expect(things).toHaveCount(2, { timeout: 30_000 });
    await expect(page.getByTestId("plan").locator("h3")).toHaveText(["Characters", "Things", "Shots"]);
    await expect(people(page)).toContainText("Meera"); // the agent wrote MEERA
    await expect(things.filter({ hasText: "Monsoon Brew can" }).locator("img")).toHaveCSS("object-fit", "contain"); // all of a tall can
    await expect(things.filter({ hasText: "Red umbrella" })).toContainText("No picture yet");
    await expect(page.getByTestId("draw-cast")).toHaveText("Draw the characters and things");
    await page.getByTestId("draw-cast").click();
    await expect(things.locator("img")).toHaveCount(2, { timeout: 30_000 });
    await expect(line(page)).toHaveText("Plan · no shot is drawn yet · Live-action · 16:9");
    await page.getByTestId("draw-pictures").click();
    await expect(page.getByTestId("draw-approve")).toHaveText("Approve 5 pictures", { timeout: 60_000 });
    const [show] = await listed(page, project);
    const words = (shot: string) => readFileSync(path.join(show.path, `takes/e01/s01/${shot}/kf1.yaml`), "utf8");
    for (const shot of ["sh030", "sh040", "sh050"]) expect(words(shot)).toMatch(/shows the Monsoon Brew can: use it for its shape, material and colours/);
    expect(words("sh050")).not.toContain("Meera"); // the can alone
    expect(words("sh020")).toContain("shows the Red umbrella"); // its words say the whole name
    expect(words("sh010")).not.toMatch(/Meera|Monsoon/);
    expect(errors).toEqual([]);
  });

  test("the button of the plan goes on: it approves the pictures, renders the videos and approves them", async ({ page }) => {
    // It ended with the pictures (found in a real test, 0 reports, COREPRODUC-1044): each shot had to be opened, approved and rendered.
    const { errors, project } = await boot(page);
    const script = "INT. HARBOR OFFICE - DAY\n\nThe clerk counts nine keys.\n\nTen hooks hang on the wall.\n\nRain runs down the window.\n";
    await page.getByTestId("composer").locator("input[type=file]").setInputFiles({ name: "keys.fountain", mimeType: "application/octet-stream", buffer: Buffer.from(script) });
    await start(page, "This is my script");
    await expect(cards(page)).toHaveCount(3, { timeout: 30_000 });
    const [step, approve, play] = [page.getByTestId("plan-step"), page.getByTestId("draw-approve"), page.getByTestId("draw-play")];
    await expect(step.getByRole("button")).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
    await expect(page.getByTestId("next-use")).toBeVisible(); // the agent suggests a note
    if (await page.getByTestId("draw-cast").count()) await page.getByTestId("draw-cast").click();
    await page.getByTestId("draw-pictures").dblclick({ timeout: 30_000 }); // the second click approves nothing: nobody saw the pictures
    await expect(approve).toHaveText("Approve 3 pictures", { timeout: 60_000 });
    await expect(page.getByTestId("next-use")).toHaveCount(0); // it was a thought from before the pictures ("draw them")
    const [show] = await listed(page, project);
    const takes = async () => Object.entries<{ status: string }>((await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(show.path)}`)).json()).takes).filter(([, take]) => take.status === "approved").map(([id]) => id.split("/").slice(2).join("/")).sort();
    expect(await takes()).toEqual([]);
    // The person takes the other picture of the first shot: the step has the rest.
    const [shot, url] = ["e01/s01/sh010", "/vinci-api/olf"];
    expect((await page.request.patch(`${url}/select`, { data: { path: show.path, shot, choices: { keyframe: "kf1" } } })).ok()).toBe(true);
    expect((await page.request.patch(`${url}/take`, { data: { path: show.path, take: `${shot}/kf1`, status: "approved", cut: true } })).ok()).toBe(true);
    await expect(approve).toHaveText("Approve 2 pictures");
    // A shot with an open note waits for its change, and the others go on without it.
    const note = async (data: Record<string, unknown>) => String((await (await page.request.post(`${url}/threads`, { data: { path: show.path, text: "Darker hooks", ...data } })).json()).thread);
    const settle = async (thread: string) => expect((await page.request.patch(`${url}/threads`, { data: { path: show.path, thread, settled: true } })).ok()).toBe(true);
    const cited = await note({ cites: [{ take: "e01/s01/sh020/kf2", time: 0 }] });
    await expect(approve).toHaveText("Approve the other picture");
    // A full disk: it says so, and offers what is left.
    await page.route("**/vinci-api/olf/take", (route) => (route.request().postData()?.includes("sh030") ? route.fulfill({ status: 500, json: { detail: "disk full" } }) : route.continue()));
    await pressNew(approve);
    await expect(page.getByTestId("plan-failed")).toContainText("disk full");
    await expect(approve).toHaveText("Approve the other picture");
    await page.unroute("**/vinci-api/olf/take");
    // Bug fixed before release (found in two reviews, 0 reports, COREPRODUC-1044): the press approved all of them.
    await pressNew(approve);
    const videos = page.getByTestId("draw-videos");
    await expect(videos).toHaveText("Render 2 videos");
    expect(await takes()).toEqual(["sh010/kf1", "sh030/kf2"]);
    await settle(cited);
    await expect(approve).toHaveText("Approve 1 picture");
    const plain = await note({ shot: "e01/s01/sh020" }); // a note on the page of the shot that cites nothing
    await expect(videos).toHaveText("Render 2 videos");
    await settle(plain);
    await expect(approve).toHaveText("Approve 1 picture");
    // A held key is one press: it does not go on to the videos.
    await page.waitForTimeout(450);
    await approve.focus();
    for (let n = 0; n < 20; n++) await page.keyboard.down("Enter").then(() => page.waitForTimeout(60));
    await page.keyboard.up("Enter");
    await expect(videos).toHaveText("Render 3 videos");
    expect(await takes()).toEqual(["sh010/kf1", "sh020/kf2", "sh030/kf2"]);
    await expect(page.getByTestId("next-price")).toHaveText("$0");
    await pressNew(page.getByTestId("draw-videos"));
    await expect(page.getByTestId("draw-videos")).toContainText("Rendering");
    await expect(approve).toHaveText("Approve 3 videos", { timeout: 60_000 });
    await page.waitForTimeout(450);
    await approve.dblclick(); // the second click plays nothing
    await expect(play).toHaveText("Play the episode");
    await expect(step.getByTestId("next-price")).toHaveCount(0);
    await expect(line(page)).toHaveText(/^3 shots · All approved/);
    await expect(page).toHaveURL(talkUrl);
    const cut = await (await page.request.get(`${url}/cut?path=${encodeURIComponent(show.path)}&episode=e01`)).json();
    expect(cut.clips.map((clip: { take: string }) => clip.take.split("/").slice(2).join("/"))).toEqual(["sh010/v1", "sh020/v1", "sh030/v1"]);
    await pressNew(play);
    await expect(page).toHaveURL(/\/direct\/e01\/cut$/);
    await expect(page.locator("[data-viewer]")).toBeVisible();
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause"); // it plays: no second press
    await expect(page.getByTestId("cut-time")).not.toHaveText("00:00:00", { timeout: 10_000 });
    await page.goBack();
    await expect(play).toBeVisible(); // the talk is one step back
    // The other steps wait while the agent works: they use its plan. The film can be watched.
    await field(page).fill(`!${JSON.stringify({ hold: true })}`);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("agent-stop")).toBeVisible();
    await expect(play).not.toHaveAttribute("aria-disabled", "true");
    await page.getByTestId("agent-stop").click();
    await expect(page.getByTestId("agent-stop")).toHaveCount(0);
    expect(errors.filter((words) => !/500/.test(words))).toEqual([]);
  });

  test("a script file goes in word for word, and a long paste becomes a file", async ({ page }) => {
    const { errors, project } = await boot(page);
    const script = "INT. HARBOR OFFICE - DAY\n\nThe clerk counts nine keys, and there are ten hooks.\n\nCLERK\nWho was here?\n";
    await page.getByTestId("composer").locator("input[type=file]").setInputFiles({ name: "nine keys.fountain", mimeType: "application/octet-stream", buffer: Buffer.from(script) });
    await expect(page.getByTestId("composer")).toContainText("nine keys.fountain");
    await start(page, "This is my script");
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 });
    await expect(cards(page).first()).toContainText("The clerk counts nine keys, and there are ten hooks.");
    const [show] = await listed(page, project);
    expect(readFileSync(path.join(show.path, "episodes/e01/episode.yaml"), "utf8") + readdirSync(path.join(show.path, "episodes/e01"), { recursive: true }).map((name) => String(name)).filter((name) => name.endsWith(".yaml")).map((name) => readFileSync(path.join(show.path, "episodes/e01", name), "utf8")).join("")).toContain("The clerk counts nine keys, and there are ten hooks.");

    await visit(page, project, "/new");
    const long = `INT. ENGINE ROOM - NIGHT\n\n${"The old engine turns over once more, and stops. ".repeat(120)}\n`;
    await paste(page, long);
    await expect(page.getByTestId("composer")).toContainText("Pasted text.txt");
    await expect(field(page)).toHaveValue("");
    await start(page, "Use this");
    await expect(cards(page).first()).toContainText("The old engine turns over once more", { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test("a script in Hindi has its speakers and its places, and the app shows each name whole", async ({ page }) => {
    const { errors, project } = await boot(page);
    const script = "INT. रसोई - रात\n\nरमा दरवाज़ा खोलती है।\n\nरमा\nतुम फिर देर से आए।\n\nमोहन (धीरे से)\nमैंने चाबी समुद्र में फेंक दी।\n\nEXT. समुद्र तट - सुबह\n\nलहरें आती हैं।\n";
    await start(page, script);
    await expect(cards(page)).toHaveCount(4, { timeout: 30_000 });
    await expect(people(page)).toHaveText([/मोहन/, /रमा/]);
    await expect(cards(page).nth(1)).toContainText("रमा: “तुम फिर देर से आए।”"); // what she says, not a picture of an action
    const slug = page.url().match(/#shows\/([^/]+)/)![1];
    await visit(page, project, `/${slug}/world`);
    const names = page.locator(".w-card .olf-gcard-name");
    await expect(names).toHaveText(["मोहन", "रमा", "रसोई", "समुद्र तट", /./]);
    await names.first().click();
    const title = page.getByRole("heading", { name: "मोहन", exact: true }).first();
    await expect(title).toBeVisible();
    // The vowel signs stand above the line, where a box as high as the letters cut them off.
    const height = await title.evaluate((node) => node.clientHeight / Number.parseFloat(getComputedStyle(node).fontSize));
    expect(height).toBeGreaterThan(1.7);
    expect(errors).toEqual([]);
  });

  test("a voice from outside the picture: heard over the shot, off screen in words, and nobody draws the person (COREPRODUC-1047)", async ({ page }) => {
    const { errors, project } = await boot(page);
    const script = "INT. LAMP ROOM - NIGHT\n\nThomas polishes the great lens.\n\nIRA (V.O.)\nThe sea keeps what it takes.\n\nTHOMAS\nWho is there?\n\nCAPTAIN (O.S.)\nThe lamp, old man!\n\nTHE END\n";
    await page.getByTestId("composer").locator("input[type=file]").setInputFiles({ name: "the lamp.fountain", mimeType: "application/octet-stream", buffer: Buffer.from(script) });
    await start(page, "This is my script");
    await expect(cards(page)).toHaveCount(2, { timeout: 30_000 }); // no shot for a voice, and none for THE END
    await expect(cards(page).nth(0)).toContainText("Thomas polishes the great lens. Ira, off screen: “The sea keeps what it takes.”"); // what we see, then what we hear
    await expect(cards(page).nth(1)).toContainText("Thomas: “Who is there?” Captain, off screen: “The lamp, old man!”");
    await expect(people(page)).toHaveCount(3);
    for (const [name, words] of [["Ira", "Only heard"], ["Captain", "Only heard"], ["Thomas", "No picture yet"]]) await expect(people(page).filter({ hasText: name })).toContainText(words);
    // One picture: a voice needs none, and the pictures of the shots do not wait for it.
    await expect(page.getByTestId("plan-step").getByRole("button")).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
    await pressNew(page.getByTestId("draw-cast"));
    await expect(people(page).locator("img")).toHaveCount(1, { timeout: 30_000 });
    await pressNew(page.getByTestId("draw-pictures"));
    await expect(page.getByTestId("draw-approve")).toHaveText("Approve 2 pictures", { timeout: 60_000 });
    const [show] = await listed(page, project);
    const drawn = readFileSync(path.join(show.path, "takes/e01/s01/sh010/kf1.yaml"), "utf8");
    expect(drawn).toContain("Thomas");
    expect(drawn).not.toContain("Ira");
    // The page of the shot has the line in About this shot.
    await cards(page).first().click();
    await expect(page.getByTestId("shot-name")).toHaveText(["Thomas", "Lamp room"]);
    await pageMenu(page, "direct-about");
    await expect(page.getByTestId("direct-desc")).toHaveText("Thomas polishes the great lens.");
    await expect(page.getByTestId("direct-line")).toHaveText("Ira, off screen: “The sea keeps what it takes.”");
    // World: the voice is no fault, its shots are on its page, and a person can still draw it.
    await visit(page, project, `/${page.url().match(/#shows\/([^/]+)/)![1]}/world`);
    const ira = page.locator('[data-testid="world-card"][data-entry="char/ira"]');
    await expect(ira).toContainText("Only heard · 1 shot");
    await ira.click();
    await expect(page.getByTestId("world-heard").getByTestId("world-shot")).toHaveCount(1);
    await expect(page.getByTestId("world-shots")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Draw it/ })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a picture on the note is the picture of the character, and no step draws over it", async ({ page }) => {
    const { errors } = await boot(page);
    // Pasted, as a person does with a picture from another app.
    await field(page).evaluate((box, data) => {
      const files = new DataTransfer();
      files.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], "sheet.png", { type: "image/png" }));
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
    }, readFileSync(path.join(SAMPLE, "bible/characters/mira/sheet.png")).toString("base64"));
    await expect(page.getByTestId("composer-clip")).toHaveCount(1);
    await start(page, "This is Mira, no questions");
    await expect(people(page).first().locator("img")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("draw-cast")).toHaveText("Draw Tom"); // only he has none
    await page.getByTestId("draw-cast").click();
    await expect(page.getByTestId("draw-pictures")).toBeVisible({ timeout: 30_000 });
    await say(page, "Her coat must be red", "Mira's coat is red now");
    await expect(page.getByTestId("draw-pictures")).toBeVisible(); // the person's own picture stays
    expect(errors).toEqual([]);
  });

  /** Paste her picture and start: a plan with Mira, whose picture the person gave. Then the agent proposes her in a uniform. */
  async function proposed(page: Page): Promise<Locator> {
    await field(page).evaluate((box, data) => {
      const files = new DataTransfer();
      files.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], "sheet.png", { type: "image/png" }));
      box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }));
    }, readFileSync(path.join(SAMPLE, "bible/characters/mira/sheet.png")).toString("base64"));
    await start(page, "This is Mira, no questions");
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await field(page).fill("Her clothes are wrong");
    await page.getByTestId("composer-send").click();
    await question(page).getByText("A nurse's uniform").click({ timeout: 30_000 });
    await question(page).getByRole("button", { name: "Submit answers" }).click();
    const card = page.getByTestId("proposal");
    await expect(card).toHaveAttribute("data-state", "open", { timeout: 30_000 });
    return card;
  }

  /** Her picture in the plan. */
  const her = (page: Page) => people(page).first().locator("img").getAttribute("src");

  test("another look of a picture that the person gave, before the first pictures: draw, look, use, and the old one back (COREPRODUC-1040)", async ({ page }) => {
    const { errors, project } = await boot(page);
    const card = await proposed(page);
    await expect(card).toContainText("New look · Mira · character");
    await expect(card).toContainText("a light blue nurse's uniform");
    await expect(card.getByTestId("proposal-state")).toHaveText("Nothing changes until you use it.");
    await expect(card).not.toContainText(/shot|film|take/i);
    const old = await her(page);
    await page.waitForTimeout(450); // a price that just came takes no press
    await card.getByRole("button", { name: "Draw the new picture for $0" }).click();
    await expect(card).toHaveAttribute("data-state", "drawn", { timeout: 30_000 });
    await expect(card.getByTestId("proposal-picture")).toBeVisible();
    expect(await her(page)).toBe(old); // she looks first
    await page.waitForTimeout(450); // a double click is one press
    // The second Enter comes when the button is gone and the focus is on "Put the old picture back": it puts nothing back.
    await card.getByRole("button", { name: "Use it as Mira" }).focus();
    await page.keyboard.press("Enter");
    await expect(card.getByTestId("look-back-put")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card.getByTestId("proposal-state")).toHaveText("This is Mira now.");
    await expect.poll(() => her(page)).not.toBe(old);
    await page.waitForTimeout(500);
    await expect(card).toHaveAttribute("data-state", "used");
    const now = await her(page);
    await expect(card.getByTestId("look-back")).toContainText("New shots get the new picture now.");
    await expect(page.getByTestId("draw-cast")).toHaveText("Draw Tom"); // nobody draws over her
    await page.getByTestId("draw-cast").click();
    await page.getByTestId("draw-pictures").click({ timeout: 30_000 });
    await expect(cards(page).locator("img")).toHaveCount(8, { timeout: 60_000 });
    const [show] = await listed(page, project);
    const file = (name: string) => readFileSync(path.join(show.path, "bible/characters/mira", name));
    expect(file("mira.yaml").toString()).toContain("sheet-2.png");
    expect(file("sheet-2.png").equals(file("sheet.png"))).toBe(false); // both are there
    // The first pictures show her new look: the old one back says how many of them are out of date then.
    await expect(card.getByTestId("look-back")).toContainText(/\d shots show it, and are marked as out of date after this\./);
    await card.getByRole("button", { name: "Put the old picture back" }).click();
    await expect(card).toHaveAttribute("data-state", "drawn");
    await expect(page.getByText(/· Stale/).first()).toBeVisible({ timeout: 30_000 });
    expect(file("mira.yaml").toString()).not.toContain("sheet-2.png");
    expect(now).not.toBe(old);
    // And the new one again: its pictures are fresh.
    await page.waitForTimeout(450);
    await card.getByRole("button", { name: "Use it as Mira" }).click();
    await expect(card).toHaveAttribute("data-state", "used");
    await expect(page.getByText(/· Stale/)).toHaveCount(0, { timeout: 30_000 });
    expect(errors).toEqual([]);
  });

  test("a new look of the first pictures goes back and comes again, for $0 (COREPRODUC-1040)", async ({ page }) => {
    // It had no way back (found in a review, 0 reports): no clip plays these takes, so Use in film was not there, and each paid one stayed out of date.
    const { errors, project } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await page.getByTestId("draw-cast").click({ timeout: 30_000 });
    await page.getByTestId("draw-pictures").click({ timeout: 30_000 });
    await expect(cards(page).locator("img")).toHaveCount(8, { timeout: 60_000 });
    const shown = () => cards(page).locator("img").evaluateAll((all) => all.map((img) => img.getAttribute("src")));
    const first = await shown();
    await field(page).fill(`!${JSON.stringify({ tool: "recast", entry: "char/mira", changes: { description: "A lighthouse keeper of 60 in a long green coat." }, propose: true, text: "In green." })}`);
    await page.getByTestId("composer-send").click();
    const card = page.getByTestId("proposal");
    await expect(card).toHaveAttribute("data-state", "open", { timeout: 30_000 });
    const draw = card.getByRole("button", { name: "Draw the new picture for $0" });
    await expect(draw).toBeVisible({ timeout: 30_000 }); // it can come after the card itself, and takes no press in its first moment
    await page.waitForTimeout(450);
    await draw.click();
    const render = card.getByRole("button", { name: /^Render \d shots for \$0$/ });
    await expect(render).toBeVisible({ timeout: 30_000 });
    const many = Number((await render.textContent())!.match(/\d/)![0]);
    expect(many).toBeGreaterThan(1);
    await page.waitForTimeout(450);
    await render.click();
    const [state, back] = [card.getByTestId("proposal-state"), card.getByTestId("look-back")];
    await expect(state).toHaveText("The new takes are ready. These shots are not in the film yet.", { timeout: 60_000 });
    await expect.poll(async () => (await shown()).filter((src, at) => src !== first[at]).length, { timeout: 30_000 }).toBe(many); // the cards come after the sentence
    const second = await shown();
    // No shot is out of date with one look or the other: each one waits with its draft of the look of now.
    const stale = page.getByText(/· Stale/);
    await expect(stale).toHaveCount(0);
    await expect(back).toHaveText("New shots get the new look now.Put the old look back");
    const press = async (name: string) => {
      await page.waitForTimeout(450);
      await back.getByRole("button", { name }).click();
    };
    await press("Put the old look back");
    await expect(back).toHaveText("New shots get the old look now.Put the new look back", { timeout: 30_000 });
    await expect(card.getByTestId("take-approval")).toHaveCount(0); // nobody approves the takes of the look that went
    await expect.poll(shown, { timeout: 30_000 }).toEqual(first);
    await expect(stale).toHaveCount(0);
    // Her page shows the picture that she has: the old one. The new one has the way back beside it.
    const [show] = await listed(page, project);
    const slug = page.url().match(/#shows\/([^/]+)/)![1];
    const talk = page.url();
    await visit(page, project, `/${slug}/world/char/mira`);
    const looks = page.getByTestId("world-look");
    await expect(looks).toHaveText([/New$/, /Now$/]);
    await expect(looks.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("world-entry").getByTestId("look-back")).toHaveCount(0);
    await looks.first().click();
    await expect(page.getByTestId("world-entry").getByTestId("look-back-put")).toHaveText("Put the new look back");
    await page.goto(talk);
    await press("Put the new look back");
    await expect(back).toHaveText("New shots get the new look now.Put the old look back", { timeout: 30_000 });
    const drafts = card.getByTestId("take-approval");
    await expect(drafts).toHaveText("The new takes are drafts: the page of the episode has the button to approve them.");
    await expect.poll(shown, { timeout: 30_000 }).toEqual(second);
    await expect(stale).toHaveCount(0);
    expect(readFileSync(path.join(show.path, "bible/characters/mira/mira.yaml"), "utf8")).toContain("long green coat");
    // Approved, the new pictures are in the film, and later the videos that start from them. Bugs fixed before release (found
    // in a review, 0 reports, COREPRODUC-1044): the card still said that they are drafts, and that they are not in the film.
    await pressNew(page.getByTestId("draw-approve"));
    await expect(drafts).toHaveCount(0, { timeout: 30_000 });
    await expect(state).toHaveText("✓ In the film");
    await pressNew(page.getByTestId("draw-videos"));
    await expect(page.getByTestId("draw-approve")).toHaveText("Approve 8 videos", { timeout: 90_000 });
    await pressNew(page.getByTestId("draw-approve"));
    await expect(page.getByTestId("draw-play")).toBeVisible({ timeout: 30_000 });
    await expect(state).toHaveText("✓ In the film");
    await expect(drafts).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the first pictures come while the card of a new look waits: they stay, and the card says what is true (COREPRODUC-1040)", async ({ page }) => {
    const { errors } = await boot(page);
    const card = await proposed(page);
    await page.getByTestId("draw-cast").click();
    await page.getByTestId("draw-pictures").click({ timeout: 30_000 });
    await expect(cards(page).locator("img")).toHaveCount(8, { timeout: 60_000 });
    const draw = card.getByRole("button", { name: "Draw the new picture for $0" });
    await expect(draw).toBeVisible({ timeout: 30_000 }); // it can come after the card itself, and takes no press in its first moment
    await page.waitForTimeout(450);
    await draw.click();
    await expect(card.getByTestId("proposal-state")).toHaveText(/^\d shots show it\. Your film stays as it is, and these shots are marked as out of date\.$/, { timeout: 30_000 });
    await page.waitForTimeout(450);
    await card.getByRole("button", { name: "Use it as Mira" }).click();
    await expect(card).toHaveAttribute("data-state", "used");
    await expect(page.getByText(/· Stale/).first()).toBeVisible({ timeout: 30_000 });
    await expect(cards(page).locator("img")).toHaveCount(8);
    expect(errors).toEqual([]);
  });

  test.describe("a new look on a phone", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
    test("the card works before the first pictures, with room for a thumb (COREPRODUC-1040)", async ({ page }) => {
      const { errors } = await boot(page);
      const card = await proposed(page);
      const press = async (name: string) => {
        const button = card.getByRole("button", { name });
        await button.scrollIntoViewIfNeeded();
        expect((await button.boundingBox())!.height, name).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
        await page.waitForTimeout(450);
        await button.tap();
      };
      await press("Draw the new picture for $0");
      await expect(card).toHaveAttribute("data-state", "drawn", { timeout: 30_000 });
      await press("Use it as Mira");
      await expect(card).toHaveAttribute("data-state", "used");
      await press("Put the old picture back");
      await expect(card).toHaveAttribute("data-state", "drawn");
      // A look that only says more: the card has all words of the picture ("No hat." alone says nothing), folded because they are long.
      const words = "A woman of 60, thin and straight. Long grey hair in one braid, a light blue nurse's uniform, one glass eye. Bare hands with old scars, a brass whistle on a cord, black rubber boots with white salt on them, and the grey daylight of the sea from her left side. No hat.";
      await field(page).fill(`!${JSON.stringify({ tool: "recast", entry: "char/mira", changes: { description: words }, propose: true, text: "No hat." })}`);
      await page.getByTestId("composer-send").tap();
      const more = page.getByTestId("proposal").filter({ hasText: "No hat." });
      await expect(more.locator("details")).toContainText(words, { timeout: 30_000 });
      await more.getByText("The words for this picture").tap();
      await expect(more.getByText(words)).toBeVisible();
      expect(errors).toEqual([]);
    });
  });

  test("new words of a drawn character offer to draw her again", async ({ page }) => {
    const { errors } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await page.getByTestId("draw-cast").click({ timeout: 30_000 });
    await expect(page.getByTestId("draw-pictures")).toBeVisible({ timeout: 30_000 });
    const before = await people(page).first().locator("img").getAttribute("src");
    await say(page, "Her coat must be red", "Mira's coat is red now");
    await expect(page.getByTestId("draw-cast")).toHaveText("Draw Mira again");
    expect(await people(page).first().locator("img").getAttribute("src")).toBe(before); // the old one stays until then
    await page.getByTestId("draw-cast").click();
    await expect(page.getByTestId("draw-pictures")).toBeVisible({ timeout: 30_000 });
    expect(await people(page).first().locator("img").getAttribute("src")).not.toBe(before);
    await say(page, "one more episode", "I added episode 2");
    await expect(page.getByTestId("plan-episode").locator("h3")).toHaveText(["E01 · The Boy in the Fog", "E02 · Low Tide"]);
    expect(errors).toEqual([]);
  });

  test("the button names the episode that it draws, and a long name leaves the price its place", async ({ page }) => {
    const { errors, project } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await page.getByTestId("draw-cast").click({ timeout: 30_000 });
    const button = page.getByTestId("draw-pictures");
    await expect(button).toHaveText("Draw the first pictures", { timeout: 30_000 });
    await say(page, "one more episode", "I added episode 2");
    await expect(button).toHaveText("Draw the pictures of The Boy in the Fog");
    const [{ path: dir }] = await listed(page, project);
    const file = path.join(dir, "episodes/e02/episode.yaml");
    await button.click();
    await expect(button).toHaveText("Draw the pictures of Low Tide", { timeout: 60_000 });
    const long = "The night when all the lamps along the whole coast went out";
    writeFileSync(file, readFileSync(file, "utf8").replace(/^title: .*$/m, `title: ${long}`));
    await expect(button).toHaveText(`Draw the pictures of ${long}`);
    const price = page.getByTestId("next-price");
    for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await expect(price).toHaveText("$0");
      await expect(button).toBeInViewport({ ratio: 1 });
      const [cost, box] = [(await price.boundingBox())!, (await button.boundingBox())!];
      expect(cost.x >= 0 && cost.x + cost.width <= box.x && box.x + box.width <= width, `${width} px: the price is beside the button`).toBe(true);
      expect(cost.y >= box.y && cost.y + cost.height <= box.y + box.height, `${width} px: in one row`).toBe(true);
      expect(box.height).toBeLessThan(70); // two lines
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: path.join(process.env.PLAYWRIGHT_ARTIFACTS || "test-results", `plan-long-name-${width}.png`) });
    }
    writeFileSync(file, readFileSync(file, "utf8").replace(/^title: .*\n/m, ""));
    await expect(button).toHaveText("Draw the pictures of Episode 2");
    expect(errors).toEqual([]);
  });

  test("the agent of the start page also answers on the page of a shot; a choice of the person stays", async ({ page }) => {
    const { errors, project } = await boot(page);
    const remembered = () => page.evaluate(() => localStorage.getItem("vinci-shows-agent"));
    expect(await remembered()).toBeNull(); // a new person
    const name = (await page.getByTestId("agent-chosen").textContent())!;
    await start(page, `${IDEA} no questions`);
    await expect(cards(page)).toHaveCount(8, { timeout: 30_000 });
    await expect(page.getByTestId("draw-cast")).not.toHaveAttribute("aria-disabled", "true", { timeout: 30_000 });
    await cards(page).first().click();
    await expect(page.getByTestId("agent-chosen")).toHaveText(name);
    await field(page).fill("Is it too dark here?");
    await page.getByTestId("composer-send").click();
    const note = page.getByTestId("thread").filter({ hasText: "Is it too dark here?" });
    await expect(note.getByTestId("thread-message")).toHaveCount(2, { timeout: 30_000 }); // the note and the answer
    // No agent, chosen in the menu, is a choice too: a new show needs an agent, but does not change it.
    await page.evaluate(() => localStorage.setItem("vinci-shows-agent", ""));
    await visit(page, project, "/new");
    await start(page, `${IDEA} no questions`);
    expect(await remembered()).toBe("");
    expect(errors).toEqual([]);
  });

  test("reload, Back and the list keep the place", async ({ page }) => {
    const { errors, project } = await boot(page);
    await field(page).fill(IDEA);
    await page.reload();
    await expect(field(page)).toHaveValue(IDEA);
    await start(page, IDEA);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await expect(cards(page)).toHaveCount(8);
    await expect(question(page)).toBeVisible();
    await answer(page);
    // The page of a shot: Back is the plan, and it says what comes first.
    await cards(page).nth(1).click();
    await expect(page).toHaveURL(/direct\/e01\/s01\/sh020$/);
    await expect(page.getByText("Mira and Tom have no picture yet.")).toBeVisible();
    await page.getByRole("button", { name: "Open the plan" }).click();
    await expect(page).toHaveURL(talkUrl);
    await cards(page).nth(1).click();
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(talkUrl);
    // From the plan to the list, and from there to the plan again.
    await page.getByTestId("direct-back").first().click();
    await expect(page).toHaveURL(/#shows$/);
    const card = page.getByTestId("show-card").filter({ hasText: "The Last Light" });
    await expect(card).toContainText("Plan");
    await card.click();
    await expect(page).toHaveURL(talkUrl);
    await page.reload();
    await page.getByTestId("draw-cast").click();
    await page.getByTestId("draw-pictures").click({ timeout: 30_000 });
    await expect(line(page)).toContainText("8 to decide", { timeout: 60_000 });
    // Something is made: the list opens it as any show.
    await toList(page);
    await page.getByTestId("show-card").filter({ hasText: "The Last Light" }).click();
    await expect(page).not.toHaveURL(talkUrl);
    // New show has its own address; the browser's Back and the path above leave it.
    await toList(page);
    await page.getByTestId("shows-new").click();
    await expect(page).toHaveURL(/#shows\/new$/);
    await expect(page.getByTestId("shows-start")).toBeVisible();
    await expect(page.getByTestId("shows-open-sample")).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/#shows$/);
    await page.goForward();
    await page.getByTestId("crumb-shows").click();
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("a Send that fails keeps the words and makes no show; a second Send makes no second show", async ({ page }) => {
    const { project } = await boot(page);
    // The daemon does not answer.
    await page.route("**/vinci-api/olf/start", (route) => route.abort());
    await field(page).fill(`${IDEA} no questions`);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-error")).toBeVisible();
    await expect(field(page)).toHaveValue(`${IDEA} no questions`);
    expect(await listed(page, project)).toEqual([]);
    // It made the show, but its answer got lost: the next Send finds that show.
    await page.unroute("**/vinci-api/olf/start");
    await page.route("**/vinci-api/olf/start", async (route) => {
      await route.fetch();
      await route.abort();
    });
    await page.getByTestId("composer-send").click();
    await expect.poll(async () => (await listed(page, project)).length).toBe(1);
    await expect(page.getByTestId("composer-error")).toBeVisible();
    await page.unroute("**/vinci-api/olf/start");
    await page.getByTestId("composer-send").click();
    await expect(page).toHaveURL(talkUrl);
    await expect(cards(page)).toHaveCount(8, { timeout: 30_000 });
    expect(await listed(page, project)).toHaveLength(1);
    // A refusal: the reason shows.
    await visit(page, project, "/new");
    await expect(field(page)).toHaveValue("");
    await page.route("**/vinci-api/olf/start", (route) => route.fulfill({ status: 400, json: { detail: "Claude Code is not installed" } }));
    await field(page).fill("Another one");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-error")).toContainText("Claude Code is not installed");
    await expect(field(page)).toHaveValue("Another one");
    expect(await listed(page, project)).toHaveLength(1);
  });

  test("an agent that stops says so in the talk, and Try again goes on", async ({ page }) => {
    await boot(page);
    await start(page, "Please crash");
    await expect(page.getByTestId("agent-retry")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("thread-message").first()).toContainText("Please crash");
    await say(page, "A boat in the fog, no questions", "I planned one episode of 8 shots");
    await expect(cards(page)).toHaveCount(8);
  });

  test("no agent on this computer: the ways to get one, and the form by hand", async ({ page }) => {
    let none = true;
    await page.route("**/vinci-api/olf/agents*", async (route) => {
      const body = await (await route.fetch()).json();
      await route.fulfill({ json: none ? { ...body, agents: [] } : body });
    });
    const { errors, project } = await boot(page);
    await expect(page.getByTestId("start-no-agent")).toContainText("Install Claude Code, Codex, Cursor Agent or OpenCode");
    await expect(field(page)).toHaveCount(0);
    await page.getByTestId("start-by-hand").click();
    await expect(page).toHaveURL(/#shows\/new\/by-hand$/);
    await page.reload();
    await page.getByTestId("setup-title").fill("By hand");
    await page.goBack();
    await expect(page.getByTestId("start-no-agent")).toBeVisible();
    // The form still makes a show, with its character, sheet and script.
    await page.getByTestId("start-by-hand").click();
    await page.getByTestId("setup-title").fill("By hand");
    await page.getByTestId("setup-next").click();
    await page.getByTestId("setup-char-name").fill("Mira Sol");
    await page.getByTestId("setup-sheet").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/characters/mira/sheet.png"));
    await page.getByTestId("setup-next").click();
    await page.locator("textarea").first().fill("INT. LAMP ROOM - NIGHT\n\nMira climbs the last step.\n");
    await page.getByTestId("setup-create").click();
    await expect.poll(async () => (await listed(page, project)).map((row) => [row.title, row.start]), { timeout: 30_000 }).toEqual([["By hand", ""]]);
    // An agent was installed in the meantime.
    await visit(page, project, "/new");
    await expect(page.getByTestId("start-no-agent")).toBeVisible();
    none = false;
    await page.getByTestId("start-look").click();
    await expect(field(page)).toBeVisible();
    await expect(page.getByTestId("start-by-hand")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the start page waits for the list of shows", async ({ page }) => {
    const { project } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await expect(cards(page)).toHaveCount(8, { timeout: 30_000 });
    await toList(page);
    let free = () => undefined as void;
    const held = new Promise<void>((done) => (free = () => done()));
    await page.route("**/vinci-api/olf/shows*", async (route) => {
      await held;
      await route.continue();
    });
    await visit(page, project);
    await expect(page.getByTestId("shows-listing")).toHaveText("Loading your shows…");
    await page.waitForTimeout(2500);
    await expect(page.getByTestId("shows-start")).toHaveCount(0); // not known is not "no shows"
    free();
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    await expect(page.getByTestId("shows-start")).toHaveCount(0);
  });

  test("the guide covers neither the start page nor the plan", async ({ page }) => {
    await boot(page, { guide: true });
    const card = page.getByTestId("shows-guide");
    await expect(field(page)).toBeVisible();
    await expect(card).toHaveCount(0);
    await start(page, `${IDEA} no questions`);
    await page.getByTestId("draw-cast").click({ timeout: 30_000 });
    await expect(card).toHaveCount(0);
    await toList(page); // a draft in the list: its talk leads
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    await expect(card).toHaveCount(0);
    await page.getByTestId("show-card").click();
    await page.getByTestId("draw-pictures").click({ timeout: 30_000 });
    await expect(line(page)).toContainText("8 to decide", { timeout: 60_000 });
    await expect(card).toHaveCount(0); // it does not cover the first pictures
    await toList(page);
    await page.getByTestId("show-card").click();
    await expect(card).toContainText("2 of 9"); // from here it leads
  });

  test("a show with an error says why the step cannot run, and shows the way out", async ({ page }) => {
    const { project } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await page.getByTestId("draw-cast").click({ timeout: 30_000 });
    await expect(page.getByTestId("draw-pictures")).toBeVisible({ timeout: 30_000 });
    const [show] = await listed(page, project);
    const file = path.join(show.path, "bible/characters/mira/mira.yaml");
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, `${readFileSync(file, "utf8")}\nsheets: 5\n`);
    await expect(page.getByTestId("plan-error")).toHaveText("This show has errors.", { timeout: 15_000 });
    await page.getByTestId("next-way").click();
    await expect(page).toHaveURL(/world$/);
    await expect(page.locator('.w-card[data-id="char/mira"]')).toContainText("Vinci cannot read it");
  });

  test("a paid step asks once more in its place, and what fails says why", async ({ page }) => {
    await page.route("**/vinci-api/olf/cast", async (route) => {
      const body = route.request().postDataJSON() as { dry_run?: boolean };
      if (!body.dry_run) return route.fulfill({ json: { characters: [{ character: "char/mira", name: "Mira", again: false, model: "paint", amount: 0.12, made: false, unpriced: false, error: "The provider was busy" }], total: 0, unpriced: [], running: false } });
      return route.fulfill({ json: { characters: ["Mira", "Tom"].map((name) => ({ character: `char/${name.toLowerCase()}`, name, again: false, model: "paint", amount: 0.12, made: false, unpriced: false, error: "" })), total: 0.24, unpriced: [], running: false } });
    });
    await boot(page);
    let spent = 0;
    page.on("request", (req) => (spent += Number(req.url().endsWith("/olf/cast") && !req.postDataJSON().dry_run)));
    /** A new price, and a question that just opened, take no press for a moment. */
    const settle = () => page.waitForTimeout(450);
    await start(page, `${IDEA} no questions`);
    await expect(page.getByTestId("next-price")).toHaveText("$0.24", { timeout: 30_000 });
    await settle();
    await page.getByTestId("draw-cast").dblclick(); // the second click lands on the button that pays
    await expect(page.getByTestId("next-box")).toContainText("$0.12");
    await expect(page.getByTestId("plan-step")).toContainText("$0.24");
    await settle();
    expect(spent).toBe(0);
    await page.getByTestId("next-cancel").click();
    await expect(page.getByTestId("draw-cast")).toBeVisible();
    await page.getByTestId("draw-cast").click();
    await settle();
    const paid = page.waitForRequest((req) => req.url().endsWith("/olf/cast") && !req.postDataJSON().dry_run);
    await page.getByTestId("plan-step").getByRole("button", { name: /Draw|Render/ }).click();
    expect((await paid).postDataJSON()).toMatchObject({ yes: true, max_total: 0.24 });
    await expect(page.getByTestId("plan-failed")).toHaveText("No picture of Mira: The provider was busy");
  });

  test("with the keyboard only", async ({ page, browserName }) => {
    test.skip(browserName === "webkit", "WebKit on a Mac does not Tab to buttons");
    await boot(page);
    await expect(field(page)).toBeFocused(); // it is there to type at once
    await page.keyboard.type(`${IDEA}`);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page).toHaveURL(talkUrl);
    await expect(question(page)).toBeVisible({ timeout: 30_000 });
    const to = async (locator: ReturnType<Page["locator"]>, key = "Tab") => {
      for (let n = 0; n < 60 && !(await locator.evaluate((el) => el === document.activeElement)); n += 1) await page.keyboard.press(key);
      await expect(locator).toBeFocused();
    };
    await to(question(page).getByTestId("question-option").first().locator("input"));
    await page.keyboard.press("Space");
    await to(question(page).getByTestId("question-option").nth(2).locator("input"));
    await page.keyboard.press("Space");
    await to(question(page).getByRole("button", { name: "Submit answers" }));
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("thread-message").last()).toContainText("I changed the plan", { timeout: 30_000 });
    await to(page.getByTestId("draw-cast"), "Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("draw-pictures")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("draw-pictures")).toBeFocused(); // the next step has the place and the focus
  });

  test("the website keeps the form", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("vinci-shows-direct-v1", "0"));
    const { errors } = await boot(page);
    await page.getByTestId("shows-new").click();
    await expect(page.getByTestId("setup-title")).toBeVisible();
    await expect(page.getByTestId("shows-start")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  for (const [name, viewport] of [["a phone", { width: 390, height: 844 }], ["a small phone", { width: 320, height: 568 }], ["a phone on its side", { width: 844, height: 390 }]] as const) {
    test.describe(name, () => {
      test.use({ viewport, hasTouch: true });
      test("the talk is first and the plan is a drawer", async ({ page }) => {
        const { errors, project } = await boot(page);
        await expect(field(page)).toBeVisible();
        const inside = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
        await inside();
        await start(page, IDEA);
        await expect(question(page)).toBeVisible({ timeout: 30_000 });
        await inside();
        // The message field shows below the question, inside the window; on its side a phone has no room for both.
        const box = (await (viewport.height < 480 ? question(page) : page.getByTestId("composer")).boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
        await question(page).getByText("The boat comes home").scrollIntoViewIfNeeded();
        await answer(page);
        const wide = viewport.width > 760;
        if (!wide) {
          await page.getByTestId("takes-toggle").tap();
          await expect(cards(page)).toHaveCount(8);
          await page.getByTestId("takes-close").tap();
        }
        await page.getByTestId("draw-cast").tap();
        await expect(page.getByTestId("takes")).toBeInViewport(); // the drawer opens: the pictures come into it (COREPRODUC-1042)
        await page.getByTestId("draw-pictures").tap({ timeout: 30_000 });
        const approve = page.getByTestId("draw-approve");
        await expect(approve).toHaveText("Approve 8 pictures", { timeout: 60_000 });
        await expect(cards(page).locator("img").first()).toBeVisible();
        if (!wide) {
          // Nobody approves pictures that are not on the screen: with the plan closed, the press opens it.
          await page.getByTestId("takes-close").tap();
          await expect(approve).toHaveText("Look at 8 pictures");
          await inside();
          await page.waitForTimeout(450);
          await approve.tap();
          await approve.tap(); // a double tap: the second one is on Approve
          await expect(page.getByTestId("takes")).toBeInViewport();
          await page.waitForTimeout(600);
          await expect(approve).toHaveText("Approve 8 pictures");
          await expect(line(page)).toContainText("8 to decide");
        }
        await page.screenshot({ path: path.join(process.env.PLAYWRIGHT_ARTIFACTS || "test-results", `start_drawn_${viewport.width}.png`) });
        // The start page of one more show: the way back is a whole word in the bar.
        await visit(page, project, "/new");
        await expect(page.getByTestId("shows-start")).toBeVisible();
        const back = page.getByTestId("crumb-shows");
        expect(await back.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        const [word, icon] = [(await back.boundingBox())!, (await page.getByTestId("activity-button").boundingBox())!];
        expect(word.x + word.width).toBeLessThanOrEqual(icon.x); // also beside a long project name
        await inside();
        await back.tap();
        await expect(page.getByTestId("show-card")).toHaveCount(1);
        expect(errors).toEqual([]);
      });
    });
  }
});
