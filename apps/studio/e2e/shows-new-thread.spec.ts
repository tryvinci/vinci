import { type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showAction, website } from "./cite";
import { showKey } from "./lamp-oil";
import { pageErrors } from "./page-errors";

/**
 * New thread asks in which show, and an empty thread is about the whole show (COREPRODUC-1021): the pen in Activity, its
 * picker, its shortcuts and the page of the empty thread. Each test has a project of its own. The agent is the fake one of
 * e2e/fake-cli: no real agent and no paid model runs.
 */

// An open page asks for its show again and again: a route that answers after the end of a test would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const [MAC, WINDOWS] = ["MacIntel", "Win32"];
const TITLES = ["Salt and Iron", "Paper Kites", "The Last Train", "Harbor Lights", "Low Tide", "The Glass Orchard", "North of Winter", "Old Oak", "Red Coat", "Night Ferry", "Blue Hour", "First Snow"];

type World = { errors: string[]; project: string; paths: string[] };

/** The Studio on the Shows page of a new project with these shows (the last one is the newest). `closed`: Activity is closed. */
async function boot(page: Page, titles: string[], { platform = WINDOWS, hash = "", open = true } = {}): Promise<World> {
  const errors = pageErrors(page, /Failed to load resource/);
  const project = String((await post(page, "/projects", { name: `Thread ${Date.now()}` })).id);
  const paths: string[] = [];
  for (const title of titles) paths.push(await makeShow(page, project, title));
  await page.addInitScript((as) => {
    for (const key of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(key, "done");
    Object.defineProperty(navigator, "platform", { get: () => as });
  }, platform);
  await page.goto(`/?project=${project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${project}#shows${hash}`);
  if (open) await page.getByTestId("activity-button").click();
  return { errors, project, paths };
}

async function post(page: Page, route: string, data: Record<string, unknown>) {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
}

const makeShow = async (page: Page, project: string, title: string) => String((await post(page, "/olf/new", { title, project_id: project })).path);

const pen = (page: Page) => page.getByTestId("activity-new");
const picker = (page: Page) => page.getByTestId("pick-dialog");
const rows = (page: Page) => page.getByTestId("pick-row");
/** The rows of the picker, from the top. */
const lists = (page: Page, titles: string[]) => expect(rows(page).locator("b")).toHaveText(titles);
const marked = (page: Page) => page.locator('[data-testid="pick-row"][aria-selected="true"] b');
const field = (page: Page) => page.getByTestId("composer-text");
const show = (page: Page) => page.getByTestId("start-show");
const card = (page: Page, title: string) => page.getByTestId("show-card").filter({ hasText: title });
/** Hold the requests of `url` until the returned function runs. */
async function hold(page: Page, url: string | ((url: URL) => boolean)) {
  let go = () => {};
  const held = new Promise<void>((done) => (go = done));
  await page.route(url, async (route) => (await held, route.continue()));
  return go;
}
const loads = (dir: string) => (url: URL) => url.pathname.endsWith("/olf/project") && url.searchParams.get("path") === dir;
const threads = async (page: Page, dir: string) => (await (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json()).threads;

test("no show: the start page. One show: an empty thread in it, with an address of its own for a reload and Back", async ({ page }) => {
  const world = await boot(page, []);
  await pen(page).click();
  await expect(page.getByRole("heading", { name: "What do you want to make?" })).toBeVisible();
  await expect(field(page)).toBeFocused();
  await makeShow(page, world.project, "Low Tide");
  await page.goto(`/?project=${world.project}`);
  await page.goto(`/?project=${world.project}#shows`);
  await expect(card(page, "Low Tide")).toBeVisible();
  await page.getByTestId("activity-button").click();
  await pen(page).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^What do you want to do in Low Tide ?\?$/ })).toBeVisible();
  await expect(page).toHaveURL(/#shows\/low-tide-[0-9a-f]{8}\/direct\/thread\/new$/);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveAttribute("placeholder", "Ask for a change, a new episode, or a look at the whole film");
  await expect(page.getByTestId("crumb-new-thread")).toHaveText("New thread");
  await field(page).fill("The lamp is too bright");
  await page.reload();
  await expect(show(page)).toHaveText("Low Tide");
  await expect(field(page)).toHaveValue("The lamp is too bright");
  await page.goBack();
  await expect(card(page, "Low Tide")).toBeVisible();
  // The name in the heading opens the picker also for one show: the person wants another one.
  await page.goForward();
  await show(page).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(marked(page)).toHaveText("Low Tide");
  expect(world.errors).toEqual([]);
});

test("the picker: the open show first, New show, then the last changed; it closes in three ways and the focus goes back", async ({ page }) => {
  const world = await boot(page, ["Salt and Iron", "Paper Kites", "Low Tide"]);
  await expect(pen(page)).toHaveAttribute("title", "New thread (Ctrl+Shift+O)\nNew thread in this show: Shift+click (Ctrl+Shift+N)");
  await pen(page).click();
  await expect(page.getByTestId("pick-query")).toBeFocused();
  await lists(page, ["New show", "Low Tide", "Paper Kites", "Salt and Iron"]); // no show is open
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(pen(page)).toBeFocused();
  await card(page, "Salt and Iron").click();
  await expect(page.getByTestId("show-more")).toBeVisible();
  await pen(page).click();
  await lists(page, ["Salt and Iron", "New show", "Low Tide", "Paper Kites"]);
  await expect(rows(page).first().locator("small")).toHaveText(/^Current · 0 shots · /);
  await expect(rows(page).first()).toHaveAccessibleName(/^Salt and Iron, Current, 0 shots, /);
  await expect(rows(page).nth(1)).toContainText("Tell an agent what you want to make");
  await expect(rows(page).first().locator(".olf-activity-pic")).toHaveCSS("padding", "0px"); // its picture fills the frame
  await expect(page.getByTestId("pick-query")).toHaveAttribute("aria-activedescendant", "olf-pick-0");
  await expect(picker(page).getByRole("combobox")).toHaveAttribute("aria-controls", (await picker(page).getByRole("listbox").getAttribute("id"))!);
  await expect(picker(page).locator(".olf-pick-keys")).toHaveText("↑↓ NavigateEnter SelectEsc Close");
  await page.mouse.click(5, 400); // outside
  await expect(picker(page)).toHaveCount(0);
  await expect(pen(page)).toBeFocused();
  await pen(page).click();
  await page.getByTestId("pick-close").click();
  await expect(pen(page)).toBeFocused();
  await pen(page).click();
  await rows(page).filter({ hasText: "New show" }).click();
  await expect(page).toHaveURL(/#shows\/new$/);
  await expect(field(page)).toBeFocused();
  await page.goBack(); // to the show that was open
  await expect(page).toHaveURL(/#shows\/salt-and-iron-/);
  expect(world.errors).toEqual([]);
});

test("Activity on one show asks nothing; Shift takes the open show, else the last open one, else the picker", async ({ page }) => {
  const world = await boot(page, ["Salt and Iron", "Low Tide"]);
  await pen(page).click({ modifiers: ["Shift"] }); // no show was open in this browser
  await expect(rows(page)).toHaveCount(3);
  await page.keyboard.press("Escape");
  await card(page, "Salt and Iron").click();
  await expect(page.getByTestId("show-more")).toBeVisible();
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(show(page)).toHaveText("Salt and Iron");
  await showAction(page, "Close show");
  await expect(card(page, "Low Tide")).toBeVisible();
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(show(page)).toHaveText("Salt and Iron");
  // A note in Low Tide, so Activity has it as a scope.
  await post(page, "/olf/threads", { path: world.paths[1], text: "A note" });
  await expect(page.getByTestId("activity-row")).toHaveCount(1);
  await page.getByTestId("activity-scope").click();
  await page.getByRole("menuitemradio", { name: "Low Tide" }).click();
  await pen(page).click();
  await expect(picker(page)).toHaveCount(0);
  await expect(show(page)).toHaveText("Low Tide");
  expect(world.errors).toEqual([]);
});

test("twelve shows: the keys of the first nine, the mark goes round, the search takes each word, the mouse marks only when it moves", async ({ page }) => {
  test.setTimeout(60_000);
  const world = await boot(page, TITLES);
  await pen(page).click();
  await expect(rows(page)).toHaveCount(13);
  await expect(rows(page).locator("kbd")).toHaveText(["Ctrl Alt N", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Ctrl ${n}`)]);
  await expect(marked(page)).toHaveText("New show");
  await page.keyboard.press("ArrowUp");
  await expect(marked(page)).toHaveText("Salt and Iron"); // the last one
  await expect(rows(page).last()).toBeInViewport();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toHaveText("First Snow");
  // The list moves under a mouse that stands still.
  const box = (await rows(page).nth(4).boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 10);
  await page.mouse.move(box.x + 62, box.y + 12);
  await expect(marked(page)).toHaveText(TITLES[8]);
  for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowDown");
  await expect(marked(page)).toHaveText(TITLES[2]);
  await page.waitForTimeout(200);
  await expect(marked(page)).toHaveText(TITLES[2]);

  const search = page.getByTestId("pick-query");
  await search.fill("train the");
  await lists(page, ["The Last Train", "New show"]);
  await expect(marked(page)).toHaveText("The Last Train");
  await search.fill("LOW");
  await lists(page, ["Low Tide", "New show"]);
  await search.fill("no such show");
  await expect(page.getByTestId("pick-empty")).toHaveText("No show matches.");
  await lists(page, ["New show"]);
  await search.fill("");
  await expect(page.getByTestId("pick-empty")).toHaveText("");
  await page.keyboard.press("Control+3"); // the third show
  await expect(show(page)).toHaveText(TITLES[9]);
  await show(page).click();
  await page.keyboard.press("Control+Alt+KeyN");
  await expect(page).toHaveURL(/#shows\/new$/);
  expect(world.errors).toEqual([]);
});

for (const [name, platform, mod] of [["Windows", WINDOWS, "Control"], ["a Mac", MAC, "Meta"]] as const) {
  test(`the shortcuts on ${name}, also while the person types; not in another dialog, with AltGr or while a word is composed`, async ({ page }) => {
    const world = await boot(page, ["Salt and Iron", "Low Tide"], { platform, open: false });
    const mac = platform === MAC;
    await expect(card(page, "Low Tide")).toBeVisible();
    await page.keyboard.press(`${mod}+Shift+KeyO`);
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).locator("kbd")).toHaveText(mac ? ["⌥⌘N", "⌘1", "⌘2"] : ["Ctrl Alt N", "Ctrl 1", "Ctrl 2"]);
    await page.keyboard.press(`${mod}+Shift+KeyO`); // it is open
    await expect(rows(page)).toHaveCount(3);
    await page.keyboard.press(`${mod}+2`);
    await expect(show(page)).toHaveText("Salt and Iron");
    await field(page).fill("Half a sen");
    // The person types on, also after a mouse closed the picker: the caret is back in the field.
    for (const more of ["ten", "ce"]) {
      await page.keyboard.press(`${mod}+Shift+KeyO`);
      await expect(picker(page)).toBeVisible();
      await (more === "ten" ? page.keyboard.press("Escape") : page.getByTestId("pick-close").click());
      await expect(picker(page)).toHaveCount(0);
      await expect(field(page)).toBeFocused();
      await page.keyboard.type(more);
    }
    await expect(field(page)).toHaveValue("Half a sentence");
    await field(page).fill("");
    await page.getByTestId("crumb-show").click();
    await expect(field(page)).toHaveCount(0);
    await page.keyboard.press(`${mod}+Shift+KeyN`);
    await expect(show(page)).toHaveText("Salt and Iron");
    /** A key as the keyboard sends it: `key` is what Option or AltGr types. */
    const press = (init: KeyboardEventInit) =>
      page.evaluate((one) => {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...one });
        (document.activeElement || document.body).dispatchEvent(event);
        return event.defaultPrevented;
      }, init);
    const own = mac ? { metaKey: true } : { ctrlKey: true };
    expect(await press({ code: "KeyO", key: "O", shiftKey: true, ...own, isComposing: true })).toBe(false);
    expect(await press({ code: "KeyN", key: "ń", altKey: true, ctrlKey: true, modifierAltGraph: true })).toBe(false);
    expect(await press({ code: "KeyO", key: "O", shiftKey: true, ...(mac ? { ctrlKey: true } : { metaKey: true }) })).toBe(false); // the other system's
    await expect(picker(page)).toHaveCount(0);
    await expect(show(page)).toBeVisible();
    // Over another dialog (Shot list from script, on a show with an episode) nothing opens.
    await post(page, "/olf/episode", { path: world.paths[0], title: "Pilot" });
    await page.reload();
    await page.getByTestId("crumb-show").click();
    await page.getByTestId("show-more").click();
    await page.getByTestId("new-episode").click();
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    expect(await press({ code: "KeyO", key: "O", shiftKey: true, ...own })).toBe(false);
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    // The start page of a new show; Option types another letter on a Mac.
    expect(await press({ code: "KeyN", key: mac ? "˜" : "n", altKey: true, ...own })).toBe(true);
    await expect(page).toHaveURL(/#shows\/new$/);
    expect(world.errors).toEqual([]);
  });
}

test("the words and files are kept for each show, and go along to the show that the person picks on this page", async ({ page }) => {
  const world = await boot(page, ["Salt and Iron", "Low Tide"]);
  await pen(page).click();
  await rows(page).filter({ hasText: "Low Tide" }).click();
  await expect(show(page)).toHaveText("Low Tide");
  await field(page).fill("Make it colder");
  await page.getByTestId("composer-files").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Blue, not green.") });
  await expect(page.getByText("notes.txt")).toBeVisible();
  // To another page and back: a draft of this show.
  await page.getByTestId("crumb-show").click();
  await expect(field(page)).toHaveCount(0);
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(field(page)).toHaveValue("Make it colder");
  await expect(page.getByText("notes.txt")).toBeVisible();
  // To another show.
  await show(page).click();
  await expect(rows(page).first()).toContainText("Current");
  await rows(page).filter({ hasText: "Salt and Iron" }).click();
  await expect(show(page)).toHaveText("Salt and Iron");
  await expect(field(page)).toHaveValue("Make it colder");
  await expect(field(page)).toBeFocused();
  await expect(page.getByText("notes.txt")).toBeVisible();
  // To a new show, and back to the first one, which has none of it now.
  await show(page).click();
  await rows(page).filter({ hasText: "New show" }).click();
  await expect(page.getByRole("heading", { name: "What do you want to make?" })).toBeVisible();
  await expect(field(page)).toHaveValue("Make it colder");
  await page.goBack();
  await expect(show(page)).toHaveText("Salt and Iron");
  await expect(field(page)).toHaveValue("");
  expect(world.errors).toEqual([]);
});

test("a file goes on to upload when the person leaves the page, and goes along to another show", async ({ page }) => {
  // Bug fixed (first occurrence, found by a test on a busy computer, since COREPRODUC-865): it was lost, with no word.
  const world = await boot(page, ["Salt and Iron", "Low Tide"]);
  const coming = page.getByTestId("file-upload");
  const go = await hold(page, "**/vinci-api/assets");
  await pen(page).click();
  await rows(page).filter({ hasText: "Low Tide" }).click();
  await page.getByTestId("composer-files").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Blue, not green.") });
  await expect(coming).toContainText("notes.txt");
  await page.getByTestId("crumb-show").click();
  await expect(field(page)).toHaveCount(0);
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(coming).toContainText("notes.txt");
  await show(page).click();
  await rows(page).filter({ hasText: "Salt and Iron" }).click();
  await expect(show(page)).toHaveText("Salt and Iron");
  await expect(coming).toContainText("notes.txt");
  // It is there while no draft is on the screen.
  await page.getByTestId("crumb-show").click();
  await expect(field(page)).toHaveCount(0);
  const there = page.waitForResponse("**/vinci-api/assets");
  go();
  await there;
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("note-file")).toContainText("notes.txt");
  await expect(coming).toHaveCount(0);
  await field(page).fill("Which blue is it?");
  await page.getByTestId("composer-send").click();
  await expect(page).toHaveURL(/\/direct\/thread\/th-/);
  expect((await threads(page, world.paths[0]))[0].messages[0].files.map((one: { name: string }) => one.name)).toEqual(["notes.txt"]);
  expect(world.errors).toEqual([]);
});

test("files that do not come while the person is away say so when they are back, each one", async ({ page }) => {
  // Bug fixed (first occurrence, found while we read the code, since COREPRODUC-865): they were lost, with no word.
  const world = await boot(page, ["Salt and Iron"]);
  let end = () => {};
  const held = new Promise<void>((ok) => (end = ok));
  await page.route("**/vinci-api/assets", async (route) => (await held, await route.fulfill({ status: 507, json: { detail: "the disk is full" } })));
  await pen(page).click();
  await field(page).fill("Which blue is it?");
  await page.getByTestId("composer-files").setInputFiles(["notes.txt", "blues.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("Blue, not green.") })));
  await expect(page.getByTestId("file-upload")).toContainText(["notes.txt", "blues.txt"]);
  await page.getByTestId("crumb-show").click();
  await expect(field(page)).toHaveCount(0);
  const there = page.waitForResponse("**/vinci-api/assets");
  end();
  await there;
  const said = page.getByText("notes.txt was not added: the disk is full. blues.txt was not added: the disk is full.");
  await pen(page).click();
  await expect(said).toBeVisible();
  await expect(field(page)).toHaveValue("Which blue is it?");
  // One time only.
  await page.getByTestId("crumb-show").click();
  await expect(field(page)).toHaveCount(0);
  await pen(page).click();
  await expect(field(page)).toHaveValue("Which blue is it?");
  await expect(said).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("a show that is gone when the person picks it takes no words: they are on the start page again", async ({ page }) => {
  // Bugs fixed before release (found in two reviews): the words went to the show that did not open, and then a reload gave
  // the ones from before twice.
  const world = await boot(page, ["Salt and Iron", "Low Tide"], { hash: "/new" });
  await field(page).fill("Three films for a shoe that likes rain");
  await pen(page).click();
  await expect(rows(page).filter({ hasText: "Low Tide" })).toBeVisible();
  const go = await hold(page, loads(world.paths[1]));
  rmSync(world.paths[1], { recursive: true, force: true });
  await rows(page).filter({ hasText: "Low Tide" }).click();
  await expect(picker(page)).toHaveCount(0);
  await field(page).pressSequentially(" and snow"); // while it loads
  go();
  await expect(page.getByTestId("shows-error")).toBeVisible();
  await expect(page.getByRole("heading", { name: "What do you want to make?" })).toBeVisible();
  await expect(field(page)).toHaveValue("Three films for a shoe that likes rain and snow");
  await page.reload();
  await expect(field(page)).toHaveValue("Three films for a shoe that likes rain and snow");
  expect(world.errors).toEqual([]);
});

test("a show that loads slowly gets each word, and none when the person picks another one meanwhile", async ({ page }) => {
  // Bug fixed before release (first occurrence, found in a review): the last words, or all of them, stayed on the start page.
  const world = await boot(page, ["Salt and Iron", "Low Tide"], { hash: "/new" });
  const go = await hold(page, loads(world.paths[0]));
  const start = page.getByRole("heading", { name: "What do you want to make?" });
  const pick = async (title: string) => {
    await page.keyboard.press("Control+Shift+KeyO");
    await rows(page).filter({ hasText: title }).click();
    await expect(picker(page)).toHaveCount(0);
  };
  await field(page).fill("Make it");
  await pick("Salt and Iron");
  await field(page).pressSequentially(" colder");
  // Bug fixed before release (first occurrence, found in a review): Send started a new show then, with an agent.
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(start).toBeVisible();
  await pick("Low Tide");
  await expect(show(page)).toHaveText("Low Tide");
  await expect(field(page)).toHaveValue("Make it colder");
  await page.keyboard.press("Control+Alt+KeyN"); // the start page of a new show, with the words
  await expect(start).toBeVisible();
  await expect(field(page)).toHaveValue("Make it colder");
  await pick("Salt and Iron");
  await field(page).pressSequentially(", please");
  await expect(start).toBeVisible();
  go();
  await expect(show(page)).toHaveText("Salt and Iron");
  await expect(field(page)).toHaveValue("Make it colder, please");
  await page.keyboard.press("Control+Alt+KeyN");
  await expect(start).toBeVisible();
  await expect(field(page)).toHaveValue("Make it colder, please"); // one time
  const shows = (await (await page.request.get(`/vinci-api/olf/shows?project=${world.project}`)).json()).shows;
  expect(shows.map((one: { title: string }) => one.title).sort()).toEqual(["Low Tide", "Salt and Iron"]);
  expect(world.errors).toEqual([]);
});

test("Send makes a thread about the whole show, its agent can add an episode, and Activity opens its page", async ({ page }) => {
  const world = await boot(page, ["Salt and Iron", "Low Tide"]);
  await pen(page).click();
  await rows(page).filter({ hasText: "Salt and Iron" }).click();
  await expect(page.getByTestId("agent-chosen")).toHaveText("Claude Code"); // the first one that is ready
  await expect(page.getByTestId("composer-send")).toHaveAttribute("aria-disabled", "true");
  await field(page).fill("One more episode, please");
  await page.getByTestId("composer-send").click();
  await expect(page).toHaveURL(/\/direct\/thread\/th-[0-9a-f]{12}$/);
  await expect(page.getByTestId("thread-message").last()).toContainText("I added the episode Low Tide", { timeout: 30_000 });
  const talk = page.url();
  const [thread] = await threads(page, world.paths[0]);
  expect([thread.episode, thread.shot || "", thread.messages[0].cites]).toEqual(["", "", []]);
  await expect(page.getByTestId("thread-page")).toContainText("The whole show");
  await expect(page.getByTestId("takes-why")).toHaveCount(0);
  const row = page.getByTestId("activity-row");
  await expect(row.locator(".olf-activity-place")).toHaveText("Salt and Iron"); // and no shot
  await expect(row.locator(".olf-activity-pic svg")).toBeVisible(); // its show has no picture yet
  await expect(page.getByTestId("crumb-show")).toHaveText("Salt and Iron"); // the path has no episode, also now that there is one
  await expect(page.getByTestId("crumb-episode")).toHaveCount(0);
  // Back goes to the page before the empty thread: that one is a thread now.
  await page.goBack();
  await expect(card(page, "Low Tide")).toBeVisible();
  await row.getByRole("button").first().click();
  await expect(page).toHaveURL(talk);
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(field(page)).toHaveValue(""); // the draft is sent

  // No agent: a note to oneself. The choice stays for the next thread in a show.
  await page.getByTestId("agent-menu").click();
  await page.locator('[data-testid="agent-option"][data-agent=""]').click();
  await field(page).fill("Ask Tom about the music");
  await page.keyboard.press("Control+Enter");
  await expect(page).toHaveURL(/\/direct\/thread\/th-[0-9a-f]{12}$/);
  await expect(page.getByTestId("thread-message")).toHaveCount(1);
  await expect(page.getByTestId("agent-turn")).toHaveCount(0);
  await pen(page).click({ modifiers: ["Shift"] });
  await expect(page.getByTestId("agent-chosen")).toHaveText("No agent");
  expect(world.errors).toEqual([]);
});

test("a Send that is refused keeps the words and says why; an agent that does not start says it on the page of the thread", async ({ page }) => {
  const world = await boot(page, ["Low Tide"]);
  await pen(page).click();
  // First, and for the whole test: WebKit lets a request through while the last route of a page goes and a new one comes.
  await page.route("**/vinci-api/olf/threads/agent", (route) => route.fulfill({ status: 409, json: { detail: "8 agents work now. Try again when one ends." } }));
  await page.route("**/vinci-api/olf/threads", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 400, json: { detail: "this show has 500 threads: answer in one of them" } }) : route.fallback()), { times: 1 });
  await field(page).fill("Is the light the same in each shot?");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-error")).toHaveText("this show has 500 threads: answer in one of them");
  await expect(field(page)).toHaveValue("Is the light the same in each shot?");
  await expect(show(page)).toHaveText("Low Tide");
  expect(await threads(page, world.paths[0])).toHaveLength(0);
  // The answer of the second try is lost: the third one finds the thread that it made.
  await page.route("**/vinci-api/olf/threads", async (route) => (route.request().method() === "POST" ? (await route.fetch(), route.abort()) : route.fallback()), { times: 1 });
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-error")).not.toBeEmpty();
  await page.getByTestId("composer-send").click();
  await expect(page).toHaveURL(/\/direct\/thread\/th-/);
  await expect(page.getByTestId("thread-message")).toHaveCount(1);
  await expect(page.getByTestId("thread-page")).toContainText("8 agents work now. Try again when one ends.");
  expect(await threads(page, world.paths[0])).toHaveLength(1);
  expect(world.errors.filter((line) => !/note was not sent|did not start/.test(line))).toEqual([]);
});

test("a show with pictures, a draft and a show in another folder, each with its words", async ({ page }) => {
  const away = test.info().outputPath("lantern-road");
  cpSync(TIDEWATCH, away, { recursive: true });
  const manifest = path.join(away, "project.yaml");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("title: Tidewatch", "title: Lantern Road"));
  const world = await boot(page, ["Low Tide"]);
  const id = `m-${Date.now().toString(16).padStart(12, "0")}`; // the same ID twice is the same show
  const draft = encodeURIComponent(String((await post(page, "/olf/start", { agent: "claude_code", text: "A boy and a kite, call it Kites", files: [], id, project_id: world.project })).path));
  // The agent gives the draft its name, and the picker reads the names when it opens.
  await expect.poll(async () => (await (await page.request.get(`/vinci-api/olf/project?path=${draft}`)).json()).title, { timeout: 20_000 }).toBe("Kites");
  await page.goto(`/?project=${world.project}#shows/x`);
  await page.evaluate(([key, dir]) => localStorage.setItem(key, JSON.stringify([dir])), [`vinci-shows-recent-v1:${world.project}`, away] as const);
  await page.goto(`/?project=${world.project}`);
  await page.goto(`/?project=${world.project}#shows/lantern-road-${showKey(away)}`);
  await expect(page.getByTestId("direct-card").first()).toBeVisible();
  await page.keyboard.press("Control+Shift+KeyO");
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).nth(0)).toContainText("Lantern RoadCurrent · 3 shots");
  await expect(rows(page).filter({ hasText: "Kites" })).toContainText("Plan · nothing is made yet");
  await page.keyboard.press("Enter");
  await expect(show(page)).toHaveText("Lantern Road");
  expect(world.errors).toEqual([]);
});

test("a read-only sample offers its copy in the place of the field", async ({ page }) => {
  const world = await boot(page, ["Low Tide"]);
  const copy = await makeShow(page, world.project, "Low Tide copy");
  await page.route("**/vinci-api/olf/project?*", async (route) => {
    const body = await (await route.fetch()).json();
    await route.fulfill({ json: { ...body, read_only: body.title === "Low Tide" } });
  });
  await page.route("**/vinci-api/olf/sample/copy", (route) => route.fulfill({ json: { path: copy } }));
  await pen(page).click();
  await rows(page).filter({ hasText: /^Low Tide\d/ }).click();
  await expect(show(page)).toHaveText("Low Tide");
  await expect(field(page)).toHaveCount(0);
  await page.getByTestId("start-copy").click();
  await expect(show(page)).toHaveText("Low Tide copy");
  await expect(field(page)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test("a website has no pen, no shortcut and no page for it", async ({ page }) => {
  await website(page);
  const world = await boot(page, ["Salt and Iron", "Low Tide"], { open: false });
  await expect(card(page, "Low Tide")).toBeVisible();
  await expect(page.getByTestId("activity-button")).toHaveCount(0);
  for (const keys of ["Control+Shift+KeyO", "Control+Shift+KeyN", "Control+Alt+KeyN"]) await page.keyboard.press(keys);
  await expect(picker(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#shows$/);
  await page.goto(`/?project=${world.project}#shows/low-tide-${showKey(world.paths[1])}/direct/thread/new`);
  await expect(page.getByTestId("shows-page")).toBeVisible();
  await expect(show(page)).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("with the keyboard only: the pen, a search, the words, Send", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Tab goes to buttons only with a setting of the Mac");
  const world = await boot(page, ["Salt and Iron", "Low Tide"]);
  await page.getByTestId("activity-find").focus();
  await page.keyboard.press("Tab");
  await expect(pen(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pick-query")).toBeFocused();
  await page.keyboard.type("iron");
  await page.keyboard.press("Enter");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Is the light the same in each shot?");
  await page.keyboard.press("Shift+Tab");
  await expect(show(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("pick-query")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(show(page)).toHaveText("Low Tide");
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect(page).toHaveURL(/#shows\/low-tide-.*\/direct\/thread\/th-/);
  expect(world.errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("the picker has the whole width, rows for a finger and no keys; a choice closes Activity", async ({ page }) => {
    const world = await boot(page, ["Salt and Iron", "Low Tide"], { open: false });
    await page.getByTestId("activity-button").tap();
    await pen(page).tap();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).locator("kbd")).toHaveCount(0);
    await expect(picker(page).locator(".olf-pick-keys")).toHaveCount(0);
    await expect.poll(async () => (await picker(page).boundingBox())!.width).toBeGreaterThanOrEqual(370); // when its opening move ends
    for (const row of await rows(page).all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Escape"); // the Back gesture closes one dialog
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByTestId("activity")).toBeVisible();
    await pen(page).tap();
    await rows(page).filter({ hasText: "Low Tide" }).tap();
    await expect(page.getByTestId("activity")).toHaveCount(0);
    await expect(show(page)).toHaveText("Low Tide");
    const box = (await field(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await field(page).fill("One more episode");
    await page.getByTestId("composer-send").tap();
    await expect(page.getByTestId("thread-message").last()).toContainText("I added the episode", { timeout: 30_000 });
    await expect(page.getByTestId("direct-back")).toBeVisible();
    expect(world.errors).toEqual([]);
  });
});
