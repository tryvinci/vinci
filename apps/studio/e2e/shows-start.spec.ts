import { type Locator, type Page, expect, test } from "@playwright/test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pageMenu, showAction } from "./cite";
import { pageErrors } from "./page-errors";

/**
 * New show is a talk with an agent (COREPRODUC-1013): the start page, the plan beside the talk, the steps that the agent
 * offers, the list and the guide. The popup of a step has its own file (shows-step.spec.ts). Each test has a project of its
 * own, with no show. The agent is the fake one of e2e/fake-cli and every picture is a $0 mock: no real agent and no paid
 * model runs.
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
/** Press a button that just came: in its first 400 ms it takes no press, so a double click is one press (`ARM_MS`). */
async function pressNew(button: Locator): Promise<void> {
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.page().waitForTimeout(450);
  await button.click();
}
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

const approve = (page: Page) => page.getByTestId("step-approve");
/** "Draw it": the agent makes the characters, then the first picture of each shot ($0, so it asks nothing), and asks for their approval. */
async function draw(page: Page, shots: string): Promise<void> {
  await field(page).fill("Good. Draw it.");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message").last()).toContainText("The pictures are here.", { timeout: 60_000 }); // not the popup of before
  await expect(page.getByTestId("step-card")).toContainText(`Approve ${shots}`);
}
/** Only the characters and things of the shots, with no picture of a shot. */
const drawPeople = (page: Page) => say(page, "Draw only the characters", "It is here. Is it right?");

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
    // Empty dimmed cards until the agent wrote the first shot.
    await expect(line(page)).toHaveText("Plan · nothing is made yet");
    await expect(page.getByTestId("plan-blank").first()).toBeVisible();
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

    // No button on the page makes something: the person says it, and the agent offers it. What costs nothing starts at once.
    await expect(page.getByTestId("takes").getByRole("button", { name: /Draw|Render|Approve/ })).toHaveCount(0);
    await drawPeople(page);
    await expect(people(page).locator("img")).toHaveCount(2);
    await expect(page.getByTestId("step")).toContainText("Draw 2 pictures · Mira and Tom");
    await expect(page.getByTestId("step-end")).toContainText("2 pictures are ready.");
    await people(page).first().click(); // a press opens the picture
    await expect(page.getByRole("dialog").locator("img")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(people(page).first()).toBeFocused();

    await draw(page, "8 pictures");
    await expect(cards(page).locator("img")).toHaveCount(8);
    await expect(line(page)).toHaveText("8 shots · 24 s · 8 to decide");
    await expect(page.getByTestId("step-picture").locator("img")).toHaveCount(2 + 8 + 8); // what each step made, and the popup
    const [show] = await listed(page, project);
    expect([show.title, show.start]).toEqual(["The Last Light", ""]);
    expect(readdirSync(path.join(show.path, "takes/e01/s01/sh010")).filter((name) => name.endsWith(".yaml"))).toHaveLength(1);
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
    await drawPeople(page);
    await expect(page.getByTestId("step")).toContainText("Draw 2 pictures · Meera and Red umbrella");
    await expect(things.locator("img")).toHaveCount(2);
    await expect(line(page)).toHaveText("Plan · no shot is drawn yet · Live-action · 16:9");
    await draw(page, "5 pictures");
    const [show] = await listed(page, project);
    const words = (shot: string) => readFileSync(path.join(show.path, `takes/e01/s01/${shot}/kf1.yaml`), "utf8");
    for (const shot of ["sh030", "sh040", "sh050"]) expect(words(shot)).toMatch(/shows the Monsoon Brew can: use it for its shape, material and colours/);
    expect(words("sh050")).not.toContain("Meera"); // the can alone
    expect(words("sh020")).toContain("shows the Red umbrella"); // its words say the whole name
    expect(words("sh010")).not.toMatch(/Meera|Monsoon/);
    expect(errors).toEqual([]);
  });

  test("from the script to the film: the agent offers each step, and one press approves what the popup shows", async ({ page }) => {
    // Found in a real test (0 reports, COREPRODUC-1044): each shot had to be opened, approved and rendered.
    const { errors, project } = await boot(page);
    const script = "INT. HARBOR OFFICE - DAY\n\nThe clerk counts nine keys.\n\nTen hooks hang on the wall.\n\nRain runs down the window.\n";
    await page.getByTestId("composer").locator("input[type=file]").setInputFiles({ name: "keys.fountain", mimeType: "application/octet-stream", buffer: Buffer.from(script) });
    await start(page, "This is my script");
    await expect(cards(page)).toHaveCount(3, { timeout: 30_000 });
    await expect(page.getByTestId("thread-message").last()).toContainText("word for word", { timeout: 30_000 });
    await draw(page, "3 pictures");
    const [show] = await listed(page, project);
    const url = "/vinci-api/olf";
    const takes = async () => Object.entries<{ status: string }>((await (await page.request.get(`${url}/project?path=${encodeURIComponent(show.path)}`)).json()).takes).filter(([, take]) => take.status === "approved").map(([id]) => id.split("/").slice(2).join("/")).sort();
    expect(await takes()).toEqual([]);
    const card = page.getByTestId("step-card");
    await expect(card).toContainText("Shots 01–03");
    // Somebody waits for a change of a shot: the popup says so, and the person decides.
    const { thread } = await (await page.request.post(`${url}/threads`, { data: { path: show.path, text: "Darker hooks", cites: [{ take: "e01/s01/sh020/kf1", time: 0 }] } })).json();
    await expect(card.getByTestId("step-note")).toHaveText("Shot 02 has an open note.");
    expect((await page.request.patch(`${url}/threads`, { data: { path: show.path, thread, settled: true } })).ok()).toBe(true);
    await expect(card.getByTestId("step-note")).toHaveCount(0);
    // A held key is one press: it does not go on to the videos, which wait for their own approval.
    await page.waitForTimeout(450);
    await approve(page).focus();
    for (let n = 0; n < 20; n++) await page.keyboard.down("Enter").then(() => page.waitForTimeout(60));
    await page.keyboard.up("Enter");
    await expect(card).toContainText("Approve 3 videos", { timeout: 60_000 });
    expect(await takes()).toEqual(["sh010/kf1", "sh020/kf1", "sh030/kf1"]);
    await expect(page.getByTestId("step-end")).toHaveText([/3 pictures are ready\./, /Approved 3 pictures\./, /3 videos are ready\./]);
    await page.waitForTimeout(450);
    await approve(page).dblclick();
    await expect(page.getByTestId("thread-message").last()).toContainText("The film is ready", { timeout: 30_000 });
    await expect(line(page)).toHaveText(/^3 shots · \d+ s · All approved$/);
    await expect(page).toHaveURL(talkUrl);
    const cut = await (await page.request.get(`${url}/cut?path=${encodeURIComponent(show.path)}&episode=e01`)).json();
    expect(cut.clips.map((clip: { take: string }) => clip.take.split("/").slice(2).join("/"))).toEqual(["sh010/v1", "sh020/v1", "sh030/v1"]);
    await page.getByTestId("plan-play").click();
    await expect(page).toHaveURL(/\/direct\/e01\/cut\/th-/);
    await expect(page.getByTestId("thread-message").last()).toContainText("The film is ready"); // beside the talk
    await expect(page.locator("[data-viewer]")).toBeVisible();
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause"); // it plays: no second press
    await expect(page.getByTestId("cut-time")).not.toHaveText("00:00:00", { timeout: 10_000 });
    await page.goBack();
    await expect(page.getByTestId("plan-play")).toBeVisible(); // the talk is one step back
    expect(errors).toEqual([]);
  });

  test("a movie with a thread for each scene: the person starts them all, and each one brings its scene to the end (COREPRODUC-1060)", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, project } = await boot(page);
    await start(page, "A movie about an old man and the last train");
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned four scenes with 8 shots", { timeout: 30_000 });
    await field(page).fill("Good. Draw it, with threads.");
    await page.getByTestId("composer-send").click();
    const popup = page.getByTestId("step-card");
    await expect(popup).toContainText("Start 4 threads", { timeout: 60_000 }); // after the picture that all scenes need
    await expect(page.getByTestId("step-end")).toHaveText([/^1 picture is ready\./]);
    await pressNew(page.getByTestId("step-start"));
    // They work at the same time, and the talk that started them says which one waits for the person.
    const scenes = page.getByTestId("step-threads").getByRole("listitem");
    const all = (state: string) => [1, 2, 3, 4].map((n) => new RegExp(`^Scene ${n}\\s*${state}$`));
    await expect(scenes).toHaveText(all("Needs you"), { timeout: 60_000 });
    await expect(popup).toHaveCount(0); // each question is in its own talk
    for (const [i, shots] of [2, 3, 1, 2].entries()) {
      const made = (kind: string) => `Approve ${shots} ${kind}${shots === 1 ? "" : "s"}`;
      await page.getByTestId("step-thread-open").nth(i).click();
      await expect(page).toHaveURL(new RegExp(`/direct/e01/s0${i + 1}/th-`));
      await expect(popup).toContainText(made("picture"));
      await pressNew(approve(page));
      await expect(popup).toContainText(made("video"), { timeout: 60_000 });
      await pressNew(approve(page));
      await expect(page.getByTestId("thread-message").last()).toContainText("This scene is ready.", { timeout: 30_000 });
      await page.goBack();
      await expect(page).toHaveURL(talkUrl);
    }
    await expect(scenes).toHaveText(all("Done"), { timeout: 30_000 });
    await expect(line(page)).toHaveText(/^4 scenes · 8 shots · \d+ s · All approved$/);
    const [show] = await listed(page, project);
    const cut = await (await page.request.get(`/vinci-api/olf/cut?path=${encodeURIComponent(show.path)}&episode=e01`)).json();
    expect(cut.clips.map((clip: { take: string }) => clip.take)).toEqual(["s01/sh010", "s01/sh020", "s02/sh010", "s02/sh020", "s02/sh030", "s03/sh010", "s04/sh010", "s04/sh020"].map((id) => `e01/${id}/v1`));
    await field(page).fill("Go on");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message").last()).toContainText("The film is ready", { timeout: 30_000 });
    expect(errors).toEqual([]);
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
    const title = page.locator(".w-stage h2");
    await expect(title).toHaveText("मोहन");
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
    await expect(page.getByTestId("thread-message").last()).toContainText("word for word", { timeout: 30_000 });
    await draw(page, "2 pictures");
    await expect(page.getByTestId("step").first()).toContainText("Draw Thomas");
    await expect(page.getByTestId("project-face").locator("img")).toHaveCount(1); // who is in the show, above its shots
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
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await drawPeople(page);
    const steps = page.getByTestId("step");
    await expect(steps).toContainText(["Draw Tom"]); // only he has none
    await say(page, "Her coat must be red", "Mira's coat is red now");
    await draw(page, "8 pictures");
    await expect(steps).toContainText(["Draw Tom", "Draw 8 pictures"]); // the person's own picture stays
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
    await draw(page, "8 pictures");
    await expect(page.getByTestId("step").first()).toContainText("Draw Tom"); // nobody draws over her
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
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await draw(page, "8 pictures");
    await expect(cards(page).locator("img")).toHaveCount(8);
    const shown = () => cards(page).locator("img").evaluateAll((all) => all.map((img) => img.getAttribute("src")));
    const first = await shown();
    await field(page).fill(`!${JSON.stringify({ tool: "recast", entry: "char/mira", changes: { description: "A lighthouse keeper of 60 in a long green coat." }, propose: true, text: "In green." })}`);
    await page.getByTestId("composer-send").click();
    const card = page.getByTestId("proposal");
    await expect(card).toHaveAttribute("data-state", "open", { timeout: 30_000 });
    await pressNew(card.getByRole("button", { name: "Draw the new picture for $0" }));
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
    const press = (name: string) => pressNew(back.getByRole("button", { name }));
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
    await expect(drafts).toHaveText("The new takes are drafts: ask here to approve them all, or approve each one on its shot page.");
    await expect.poll(shown, { timeout: 30_000 }).toEqual(second);
    await expect(stale).toHaveCount(0);
    expect(readFileSync(path.join(show.path, "bible/characters/mira/mira.yaml"), "utf8")).toContain("long green coat");
    // Approved, the new pictures are in the film, and later the videos that start from them. Bugs fixed before release (found
    // in a review, 0 reports, COREPRODUC-1044): the card still said that they are drafts, and that they are not in the film.
    await draw(page, "8 pictures");
    await pressNew(approve(page));
    await expect(drafts).toHaveCount(0, { timeout: 30_000 });
    await expect(state).toHaveText("✓ In the film");
    await expect(page.getByTestId("step-card")).toContainText("Approve 8 videos", { timeout: 90_000 });
    await pressNew(approve(page));
    await expect(page.getByTestId("plan-play")).toBeVisible({ timeout: 30_000 });
    await expect(state).toHaveText("✓ In the film");
    await expect(drafts).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the first pictures come while the card of a new look waits: they stay, and the card says what is true (COREPRODUC-1040)", async ({ page }) => {
    const { errors } = await boot(page);
    const card = await proposed(page);
    await draw(page, "8 pictures");
    await expect(cards(page).locator("img")).toHaveCount(8);
    await pressNew(card.getByRole("button", { name: "Draw the new picture for $0" }));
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
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await drawPeople(page);
    const before = await people(page).first().locator("img").getAttribute("src");
    await say(page, "Her coat must be red", "Mira's coat is red now");
    expect(await people(page).first().locator("img").getAttribute("src")).toBe(before); // the old one stays until then
    await drawPeople(page);
    await expect(page.getByTestId("step").last()).toContainText("Draw Mira");
    await expect(people(page).first().locator("img")).not.toHaveAttribute("src", before!); // it comes a moment after the words
    await say(page, "one more episode", "I added episode 2");
    await expect(page.getByTestId("plan-episode").locator("h3")).toHaveText(["E01 · The Boy in the Fog", "E02 · Low Tide"]);
    expect(errors).toEqual([]);
  });

  test("the agent of the start page also answers beside a shot; a choice of the person stays", async ({ page }) => {
    const { errors, project } = await boot(page);
    const remembered = () => page.evaluate(() => localStorage.getItem("vinci-shows-agent"));
    expect(await remembered()).toBeNull(); // a new person
    const name = (await page.getByTestId("agent-chosen").textContent())!;
    await start(page, `${IDEA} no questions`);
    await expect(cards(page)).toHaveCount(8, { timeout: 30_000 });
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await cards(page).first().click();
    await expect(page.getByTestId("agent-chosen")).toHaveText(name);
    const before = await page.getByTestId("thread-message").count();
    await field(page).fill("Is it too dark here?");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread-message")).toHaveCount(before + 2, { timeout: 30_000 }); // the note and the answer, in the same talk
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e01/s01/sh010"); // the panel stays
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
    // A shot of the plan opens beside the talk, and says what comes first. Back is the plan.
    await cards(page).nth(1).click();
    await expect(page).toHaveURL(/direct\/e01\/s01\/sh020\/th-/);
    await expect(page.getByTestId("thread-message").last()).toContainText("I changed the plan");
    await expect(page.getByText("Mira and Tom have no picture yet.")).toBeVisible();
    await page.getByTestId("direct-back").first().click();
    await expect(page).toHaveURL(talkUrl);
    await cards(page).nth(1).click();
    await expect(page).toHaveURL(/direct\/e01\/s01\/sh020\/th-/);
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(talkUrl);
    await expect(cards(page).nth(1)).toBeFocused();
    // From the plan to the list, and from there to the plan again.
    await toList(page);
    const card = page.getByTestId("show-card").filter({ hasText: "The Last Light" });
    await expect(card).toContainText("Plan");
    await card.click();
    await expect(page).toHaveURL(talkUrl);
    // The project on a page of its own has no picture and no button: it says what comes first, and where the talk is.
    await page.getByTestId("panel-grow").click();
    await expect(page).toHaveURL(/direct\/e01$/);
    await expect(page.getByTestId("shows-undrawn")).toContainText("Mira and Tom have no picture yet. The characters are drawn before the shots.");
    await page.getByRole("button", { name: "Open the talk" }).click();
    await expect(page).toHaveURL(talkUrl);
    await page.reload();
    await draw(page, "8 pictures");
    await expect(line(page)).toContainText("8 to decide");
    // Something is made: the list opens it on its last talk, as any show.
    await toList(page);
    await page.getByTestId("show-card").filter({ hasText: "The Last Light" }).click();
    await expect(page).toHaveURL(talkUrl);
    await expect(page.getByTestId("project-faces")).toBeVisible();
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

  test("a new person gets no guide over a page: the agent leads", async ({ page }) => {
    await boot(page, { guide: true });
    const card = page.getByTestId("shows-guide");
    await expect(field(page)).toBeVisible();
    await expect(card).toHaveCount(0);
    await start(page, `${IDEA} no questions`);
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await drawPeople(page);
    await expect(card).toHaveCount(0);
    await toList(page);
    await expect(page.getByTestId("show-card")).toHaveCount(1);
    await expect(card).toHaveCount(0);
    await page.getByTestId("show-card").click();
    await draw(page, "8 pictures");
    await toList(page);
    await page.getByTestId("show-card").click();
    await cards(page).first().click();
    await expect(page.getByTestId("player-picture")).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.getByTestId("show-more").click();
    await expect(page.getByTestId("shows-guide-open")).toHaveCount(0);
  });

  test("a show with an error says so on the page of the talk, and shows the way out", async ({ page }) => {
    const { project } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    await drawPeople(page);
    const [show] = await listed(page, project);
    const file = path.join(show.path, "bible/characters/mira/mira.yaml");
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, `${readFileSync(file, "utf8")}\nsheets: 5\n`);
    const banner = page.getByTestId("shows-banner");
    await expect(banner).toContainText("This show has 1 error. Render stays off until you fix the files.", { timeout: 15_000 });
    await banner.getByRole("button", { name: "Show them" }).click();
    await expect(page).toHaveURL(/world$/);
    await expect(page.locator('.w-card[data-id="char/mira"]')).toContainText("Vinci cannot read it");
  });

  test("a field that comes late does not take the focus from the person", async ({ page }) => {
    const { errors } = await boot(page);
    await start(page, `${IDEA} no questions`);
    await expect(page.getByTestId("thread-message").last()).toContainText("I planned one episode", { timeout: 30_000 });
    let ready = () => {};
    const held = new Promise<void>((done) => { ready = done; });
    await page.route("**/vinci-api/olf/agents*", async (route) => { await held; await route.continue(); });
    await page.goto(page.url().replace(/thread\/.*/, "e01/new"));
    await expect(page.getByRole("heading", { name: /^What do you want to do in/ })).toBeVisible(); // its field waits for the agents of this computer
    await page.getByTestId("show-more").click();
    const item = page.getByRole("menuitem", { name: "All shows", exact: true });
    await expect(item).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("show-more")).toBeFocused();
    ready();
    await expect(field(page)).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.getByTestId("show-more")).toBeFocused(); // the menu is closed, and the focus is still the person's
    expect(errors).toEqual([]);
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
    // The answer gave the focus to the field: the next word is there to type.
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("Draw it");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(approve(page)).toBeVisible({ timeout: 60_000 });
    await expect(field(page)).toBeFocused(); // a popup takes no focus from the person who writes
    await page.waitForTimeout(450);
    await to(page.getByTestId("step-picture").last(), "Shift+Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Shot 08" })).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("dialog", { name: "Shot 07" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("step-picture").last()).toBeFocused();
    await to(approve(page));
    await page.keyboard.press("Enter");
    await expect(field(page)).toBeFocused({ timeout: 30_000 }); // the popup went with its answer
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
        await draw(page, "8 pictures");
        await inside();
        // The buttons of the popup are in the window, and its pictures scroll above them.
        await expect(approve(page)).toBeInViewport({ ratio: 1 });
        await expect(page.getByTestId("step-no")).toBeInViewport({ ratio: 1 });
        await page.getByTestId("step-card").getByTestId("step-picture").last().scrollIntoViewIfNeeded();
        await expect(page.getByTestId("step-card").getByTestId("step-picture").last()).toBeInViewport();
        await expect(approve(page)).toBeInViewport({ ratio: 1 });
        await page.screenshot({ path: path.join(process.env.PLAYWRIGHT_ARTIFACTS || "test-results", `start_drawn_${viewport.width}.png`) });
        // The start page of one more show: the way back is a whole word in the bar.
        await visit(page, project, "/new");
        await expect(page.getByTestId("shows-start")).toBeVisible();
        const back = page.getByTestId("crumb-shows");
        expect(await back.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        const [word, icon] = [(await back.boundingBox())!, (await page.getByTestId("activity-button").boundingBox())!];
        expect(icon.x + icon.width).toBeLessThanOrEqual(word.x); // the button of the list is the first thing in the bar
        expect(word.x + word.width).toBeLessThanOrEqual(viewport.width); // also beside a long project name
        await inside();
        await back.tap();
        await expect(page.getByTestId("show-card")).toHaveCount(1);
        expect(errors).toEqual([]);
      });
    });
  }
});
