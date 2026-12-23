import { type Locator, type Page, expect, test } from "@playwright/test";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Activity (COREPRODUC-864): the review threads of every show in one panel, as the sidebar of T3 Code.
 * Each test has a Studio project of its own, so no other spec's note is in the list. The agents are the
 * fake ones of e2e/fake-cli, and the takes are $0 mock takes: no real agent and no paid model runs.
 */

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const API = "/vinci-api/olf";
const [LAMP, COAT] = ["e02/s03/sh014", "e02/s03/sh015"];
const POLL = 3000; // POLL_MS of app/shows-activity.tsx

type Show = { dir: string; slug: string; take: string };
type World = { errors: string[]; project: string; tide: Show; harbor: Show };

/** The URL key of a show folder: FNV-1a of the path, as `showKey` in lib/shows.ts. */
function showKey(dir: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dir.length; i += 1) hash = Math.imul(hash ^ dir.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

const post = async (page: Page, route: string, data: Record<string, unknown>) => {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
};

/** A copy of the Tidewatch sample with this title in the project, with one mock take to write notes on. */
async function makeShow(page: Page, project: string, title: string): Promise<Show> {
  const dir = String((await post(page, "/olf/new", { title, project_id: project })).path);
  rmSync(dir, { recursive: true, force: true });
  cpSync(TIDEWATCH, dir, { recursive: true });
  const manifest = path.join(dir, "project.yaml");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace("title: Tidewatch", `title: ${title}`));
  const { takes } = await post(page, "/olf/render", { path: dir, shot: LAMP, kind: "keyframe" });
  return { dir, slug: `${title.toLowerCase()}-${showKey(dir)}`, take: takes[0] };
}

/** The Studio in a new project with two shows, Northwatch and Harbor (not Tidewatch: that folder is the sample's, which other specs use), and the console watched. `flag`: the director view is on. */
async function boot(page: Page, { flag = true, shows = true, closed = false } = {}): Promise<World> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  const project = String((await post(page, "/projects", { name: `Activity ${Date.now()}` })).id);
  await page.addInitScript(
    ([on, key]) => {
      for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
      if (!on) localStorage.setItem("vinci-shows-direct-v1", "0");
      if (key && !localStorage.getItem(key)) localStorage.setItem(key, "0");
    },
    [flag, closed ? `vinci-shows-activity-open-v1:${project}` : ""] as const,
  );
  const none = { dir: "", slug: "", take: "" };
  return { errors, project, tide: shows ? await makeShow(page, project, "Northwatch") : none, harbor: shows ? await makeShow(page, project, "Harbor") : none };
}

/** Go to a Shows link and wait until the Studio's boot is over (Next.js writes its own URL back while it starts). */
async function visit(page: Page, world: World, hash: string): Promise<void> {
  await page.goto(`/?project=${world.project}`);
  await expect(page).toHaveURL(/[?&]project=/);
  await page.goto(`/?project=${world.project}#shows${hash}`);
}
const grid = (show: Show) => `/${show.slug}/direct/e02`;

/** Write a note on the show's take (`place` false: on nothing), and let the fake agent answer it. Returns its thread. */
async function note(page: Page, show: Show, text: string, { agent = true, place = true } = {}): Promise<string> {
  const cites = place ? [{ take: show.take, kind: "keyframe", time: 0, until: 0.001 }] : [];
  const { thread } = await post(page, "/olf/threads", { path: show.dir, parts: place ? [`${text} `, { cite: 1 }] : [text], cites });
  if (agent) await post(page, "/olf/threads/agent", { path: show.dir, thread, agent: "cursor_agent" });
  return thread;
}

const panel = (page: Page) => page.getByTestId("activity");
const button = (page: Page) => page.getByTestId("activity-button");
const row = (page: Page, text: string) => page.getByTestId("activity-row").filter({ hasText: text });
const group = (page: Page, id: string) => page.getByTestId(`activity-${id}`);
const act = async (of: Locator, name: string) => {
  await of.hover();
  await of.getByTestId("activity-more").click();
  await of.getByTestId(`activity-${name}`).click();
};
const saved = (show: Show, thread: string) => readFileSync(path.join(show.dir, "threads", `${thread}.yaml`), "utf8");

test("without the flag there is no Activity, and nothing reads the threads", async ({ page }) => {
  const world = await boot(page, { flag: false });
  const reads: string[] = [];
  page.on("request", (req) => req.url().includes("/olf/activity") && reads.push(req.url()));
  await visit(page, world, `/${world.tide.slug}/storyboard/e02`);
  await expect(page.getByTestId("shows-nav")).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  expect(reads).toEqual([]);
  expect(world.errors).toEqual([]);
});

test("a host without the route has no Activity", async ({ page }) => {
  const world = await boot(page);
  await page.route(/\/vinci-api\/(routes|openapi\.json)$/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    delete body.paths["/olf/activity"];
    await route.fulfill({ response: res, json: body });
  });
  await visit(page, world, grid(world.tide));
  await expect(page.getByTestId("direct-grid")).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("open by default, open from page to page, closed until the person opens it again", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp");
  await visit(page, world, grid(world.tide));
  await expect(panel(page)).toBeVisible();
  await expect(button(page)).toHaveAttribute("aria-expanded", "true");
  await expect(row(page, "Warm the lamp")).toBeVisible();
  // A column: it lies on nothing, and the page has no scroll to the side.
  const [side, cards] = [(await panel(page).boundingBox())!, (await page.getByTestId("direct-grid").boundingBox())!];
  expect(cards.x + cards.width).toBeLessThanOrEqual(side.x + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  // The open screen has it too. An editor page has its own columns: the button opens it over the page there.
  await page.getByRole("button", { name: "Close show" }).click();
  await expect(panel(page)).toBeVisible();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await visit(page, world, grid(world.tide));
  await expect(panel(page)).toBeVisible();
  await page.getByRole("navigation", { name: "Show sections" }).getByRole("button", { name: "Bible" }).click();
  await expect(panel(page)).toHaveCount(0);
  await button(page).click();
  await expect(panel(page)).toHaveAttribute("data-over", "1");
  await page.goBack();
  await expect(page.getByTestId("direct-grid")).toBeVisible();
  await expect(panel(page)).toBeVisible(); // still open: nobody closed it
  await expect(panel(page)).not.toHaveAttribute("data-over", "1");

  // Closed stays closed, also after a reload; the button gets the focus and brings it back.
  await page.getByTestId("activity-close").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  await page.reload();
  await expect(page.getByTestId("direct-grid")).toBeVisible();
  await expect(button(page)).toHaveAccessibleName("Activity, 1 for you");
  await expect(panel(page)).toHaveCount(0);
  await button(page).press("Enter");
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await page.reload();
  await expect(panel(page)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test("rows by state: each names its show and place, and moves to another group while the agent works", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Nobody has this one", { agent: false });
  await note(page, world.tide, "Please crash");
  await note(page, world.harbor, "Is the coat dark?");
  await note(page, world.harbor, "Think about the season", { place: false });
  const old = await note(page, world.tide, "An old note", { agent: false });
  await page.request.patch(`${API}/threads`, { data: { path: world.tide.dir, thread: old, settled: true } });
  await visit(page, world, grid(world.tide));

  await expect(group(page, "needs_you").getByTestId("activity-row")).toHaveCount(2);
  await expect(row(page, "Nobody has this one")).toContainText("No answer");
  await expect(row(page, "Please crash")).toContainText("Failed");
  await expect(row(page, "Please crash")).toContainText("Northwatch · E02 · s03/sh014");
  await expect(group(page, "done").getByTestId("activity-row")).toHaveCount(2);
  await expect(row(page, "Is the coat dark?")).toContainText("Harbor · E02 · s03/sh014");
  await expect(row(page, "Think about the season").locator(".olf-activity-place")).toHaveText("Harbor"); // no citation: no place
  await expect(button(page)).toHaveAccessibleName("Activity, 4 for you");
  // Settled waits folded at the end, and is never "Approved".
  await expect(group(page, "settled").getByTestId("activity-row")).toHaveCount(0);
  await group(page, "settled").getByRole("button").first().click();
  await expect(row(page, "An old note")).toBeVisible();
  await expect(panel(page)).not.toContainText("Approved");

  // Live: a turn that another tab starts shows as working, then done, and a screen reader hears it.
  await note(page, world.harbor, "Take your time with the sea");
  await expect(group(page, "working").filter({ has: row(page, "Take your time") })).toBeVisible();
  await expect(group(page, "done").filter({ has: row(page, "Take your time") })).toBeVisible();
  await expect(page.getByTestId("activity-news")).toHaveText("Take your time with the sea is done.");
  expect(world.errors).toEqual([]);
});

test("helpers are under their thread: one row counts them, and it is done when all of them stopped", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, 'Use helpers: "Is the lamp warm?" and "Look at the slow coat"');
  await visit(page, world, grid(world.tide));
  await expect(page.getByTestId("activity-row")).toHaveCount(1);
  await expect(group(page, "working")).toContainText("agents");
  // The thread's own agent and the first helper ended; the slow one works until somebody stops it.
  await expect(page.getByTestId("activity-row")).toContainText(/2\/3 agents|1\/3 agents/);
  await page.waitForTimeout(POLL);
  await expect(group(page, "working").getByTestId("activity-row")).toHaveCount(1);
  await expect(group(page, "done")).toHaveCount(0);
  const { threads } = await (await page.request.get(`${API}/threads`, { params: { path: world.tide.dir } })).json();
  const slow = threads.find((one: { messages: { text: string }[]; started_by?: unknown }) => one.started_by && JSON.stringify(one.messages).includes("slow coat"));
  await post(page, "/olf/threads/agent", { path: world.tide.dir, thread: slow.id, stop: true });
  await expect(group(page, "working")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("activity-row")).toHaveCount(1);
  await expect(page.getByTestId("activity-row")).not.toContainText("agents");
  expect(world.errors).toEqual([]);
});

test("one scope menu and a search over titles and last words", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await note(page, world.harbor, "Cut the coat shorter", { agent: false });
  const renamed = await note(page, world.harbor, "The gulls are loud", { agent: false });
  await page.request.patch(`${API}/threads`, { data: { path: world.harbor.dir, thread: renamed, title: "Sound" } });
  await visit(page, world, grid(world.tide));
  await expect(page.getByTestId("activity-row")).toHaveCount(3);

  const scope = page.getByTestId("activity-scope");
  await scope.click();
  const menu = page.getByRole("menu", { name: "Show notes of" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["All shows", "Harbor", "Northwatch"]); // one episode: no episode choices
  await expect(menu.getByRole("menuitemradio", { name: "All shows" })).toHaveAttribute("aria-checked", "true");
  await menu.getByRole("menuitemradio", { name: "Harbor" }).click();
  await expect(scope).toHaveText("Harbor");
  await expect(page.getByTestId("activity-row")).toHaveCount(2);

  const search = page.getByTestId("activity-search");
  await search.fill("GULLS loud"); // the last words; the title is "Sound"
  await expect(page.getByTestId("activity-row")).toHaveCount(1);
  await expect(row(page, "Sound")).toContainText("The gulls are loud");
  await search.fill("lamp"); // in the other show
  await expect(page.getByTestId("activity-empty")).toHaveText("No note matches.");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(panel(page)).toBeVisible();
  await expect(page.getByTestId("activity-row")).toHaveCount(2);

  // The scope stays while the person goes to a note and back.
  await row(page, "Cut the coat").getByRole("button").first().click();
  await expect(page.getByTestId("thread")).toHaveCount(2);
  await page.goBack();
  await expect(scope).toHaveText("Harbor");
  expect(world.errors).toEqual([]);
});

test("a show with two episodes: the scope menu lists them", async ({ page }) => {
  const world = await boot(page);
  cpSync(path.join(world.tide.dir, "episodes/e02"), path.join(world.tide.dir, "episodes/e03"), { recursive: true });
  const file = path.join(world.tide.dir, "episodes/e03/episode.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replaceAll("e02", "e03"));
  const season = path.join(world.tide.dir, "seasons/01.yaml");
  writeFileSync(season, readFileSync(season, "utf8").replace("episodes: [e02]", "episodes: [e02, e03]"));
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await visit(page, world, grid(world.tide));
  await page.getByTestId("activity-scope").click();
  const menu = page.getByRole("menu", { name: "Show notes of" });
  await expect(menu.getByRole("menuitemradio")).toHaveText(["All shows", "Northwatch", /Season 1/, "E02", "E03"]);
  await menu.getByRole("menuitemradio", { name: "E03" }).click();
  await expect(page.getByTestId("activity-scope")).toHaveText("Northwatch · E03");
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  await page.getByTestId("activity-scope").click();
  await menu.getByRole("menuitemradio", { name: "E02" }).click();
  await expect(row(page, "Warm the lamp")).toBeVisible();
});

test("a row opens its note at the shot, also in another show; Back returns, and the link names the show", async ({ page }) => {
  const world = await boot(page);
  const here = await note(page, world.tide, "Warm the lamp");
  const there = await note(page, world.harbor, "Is the coat dark?");
  await visit(page, world, grid(world.tide));
  await row(page, "Warm the lamp").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`#shows/${world.tide.slug}/direct/${LAMP}/${here}$`));
  await expect(page.locator(`[data-thread="${here}"]`)).toBeInViewport();
  await expect(panel(page)).toHaveCount(0); // the shot's own notes are at the right
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`#shows/${world.tide.slug}/direct/e02$`));
  await expect(panel(page)).toBeVisible();

  await row(page, "Is the coat dark?").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`#shows/${world.harbor.slug}/direct/${LAMP}/${there}$`));
  await expect(page.locator(".top-crumb")).toContainText("Harbor");
  await expect(page.locator(`[data-thread="${there}"]`)).toBeInViewport();
  const link = page.url();
  await page.goBack();
  await expect(page.locator(".top-crumb")).toContainText("Northwatch");
  await expect(page.getByTestId("direct-grid")).toBeVisible();
  await expect(panel(page)).toBeVisible();
  // The link opens the same note in a new tab.
  const other = await page.context().newPage();
  await other.goto(link);
  await expect(other.locator(`[data-thread="${there}"]`)).toBeInViewport();
  await other.close();

  // Over a shot: the button opens it over the notes, a row closes it and goes there.
  await visit(page, world, `/${world.tide.slug}/direct/${COAT}`);
  await expect(page.locator(".olf-direct")).toContainText("Shot 02");
  await expect(panel(page)).toHaveCount(0);
  await button(page).click();
  await expect(panel(page)).toHaveAttribute("data-over", "1");
  await row(page, "Warm the lamp").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/${LAMP}/${here}$`));
  await expect(panel(page)).toHaveCount(0);
  await expect(page.locator(`[data-thread="${here}"]`)).toBeInViewport();
  expect(world.errors).toEqual([]);
});

test("a note with no place, a note in a deleted thread: the row and the link still lead somewhere", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.harbor, "Think about the season", { place: false });
  await visit(page, world, grid(world.tide));
  await row(page, "Think about the season").getByRole("button").first().click();
  await expect(page.locator(".top-crumb")).toContainText("Harbor");
  // A note that names no shot has a page of its own (COREPRODUC-872).
  await expect(page).toHaveURL(/\/direct\/thread\/th-[0-9a-f]{12}$/);
  await expect(page.getByTestId("thread-page")).toContainText("Think about the season");
  // The thread is gone: the page says so and stays usable.
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}/th-000000000000`);
  await expect(page.getByTestId("shows-notice")).toHaveText("That note was deleted.");
  await expect(page.getByTestId("composer")).toBeVisible();
});

test("the row's menu: settle, reopen, rename, delete, and a right-click opens it", async ({ page }) => {
  const world = await boot(page);
  const id = await note(page, world.harbor, "Warm the lamp"); // of a show that is not open
  await note(page, world.tide, "Cut the coat", { agent: false });
  await visit(page, world, grid(world.tide));
  const mine = page.locator(`[data-row="${id}"]`);
  await act(mine, "settle");
  await expect(mine).toHaveCount(0); // into the folded group, which gets the focus
  await expect(group(page, "settled").getByRole("button").first()).toBeFocused();
  expect(saved(world.harbor, id)).toMatch(/settled_at: ['"]?20/);
  await group(page, "settled").getByRole("button").first().click();
  await mine.click({ button: "right" });
  await expect(mine.getByTestId("activity-settle")).toHaveText("Reopen");
  await mine.getByTestId("activity-settle").click();
  await expect(group(page, "done").locator(`[data-row="${id}"]`)).toBeVisible();

  await act(mine, "rename");
  const field = mine.getByRole("textbox");
  await expect(field).toBeFocused();
  await field.fill("Lamp color");
  await field.press("Enter");
  await expect(mine).toContainText("Lamp color");
  await expect(mine.getByRole("button").first()).toBeFocused();
  expect(saved(world.harbor, id)).toContain("title: Lamp color");
  await act(mine, "rename");
  await mine.getByRole("textbox").fill("Not this");
  await mine.getByRole("textbox").press("Escape");
  await expect(mine).toContainText("Lamp color");
  await expect(panel(page)).toBeVisible(); // Escape left the field, not the panel

  // Delete asks first, with the words of the notes beside a shot.
  await act(mine, "delete");
  await expect(mine.getByTestId("activity-delete")).toHaveText("Delete note and answers");
  expect(existsSync(path.join(world.harbor.dir, "threads", `${id}.yaml`))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(mine.getByRole("menu")).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await act(mine, "delete");
  await mine.getByTestId("activity-delete").click();
  await expect(mine).toHaveCount(0);
  await expect(page.getByTestId("activity-news")).toContainText("Deleted Lamp color.");
  expect(readdirSync(path.join(world.harbor.dir, "threads"))).not.toContain(`${id}.yaml`);
  await expect(row(page, "Cut the coat")).toBeVisible();
  expect(world.errors).toEqual([]);
});

test("Settle holds while an agent works, and an answer does not close an open menu (COREPRODUC-918)", async ({ page }) => {
  const world = await boot(page);
  const first = await note(page, world.tide, 'Warm the lamp\n!{"sleep": 6}', { place: false });
  await visit(page, world, grid(world.tide));
  const mine = page.locator(`[data-row="${first}"]`);
  await expect(group(page, "working").locator(mine)).toBeVisible();
  await act(mine, "settle");
  await expect(mine).toHaveCount(0); // at once, into the folded group, not when the agent ends
  await expect(group(page, "settled").getByRole("button").first()).toBeFocused();
  await expect.poll(() => saved(world.tide, first)).toContain("role: agent");
  expect(saved(world.tide, first)).toMatch(/settled_at: ['"]?20/); // the answer did not open it again

  // The agent answers while the menu is open: the row waits, so the press goes where the person aims.
  const second = await note(page, world.tide, 'Cut the coat\n!{"sleep": 3}', { place: false });
  const other = page.locator(`[data-row="${second}"]`);
  await expect(group(page, "working").locator(other)).toBeVisible();
  await other.getByTestId("activity-more").click();
  await expect.poll(() => saved(world.tide, second)).toContain("role: agent");
  await page.waitForTimeout(POLL + 500); // one read with the answer
  await other.getByTestId("activity-settle").click({ timeout: 2000 });
  await expect(other).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("the focus follows a settled row, also when a newer read overtakes the one of the change", async ({ page }) => {
  const world = await boot(page);
  const id = await note(page, world.tide, "Warm the lamp");
  await visit(page, world, grid(world.tide));
  await expect(group(page, "done").locator(`[data-row="${id}"]`)).toBeVisible();
  // Each read now takes longer than the time between two reads, so the read of the change is an old one when it ends.
  await page.route("**/olf/activity*", async (route) => {
    await new Promise((done) => setTimeout(done, POLL + 500));
    await route.fallback();
  }, { times: 2 });
  await act(page.locator(`[data-row="${id}"]`), "settle");
  await expect(group(page, "settled").getByRole("button").first()).toBeFocused();
  await expect(page.locator(`[data-row="${id}"]`)).toHaveCount(0);
});

test("a change that the daemon refuses is said in words, and the row stays", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp");
  await visit(page, world, grid(world.tide));
  await page.route("**/olf/threads", (route) => (route.request().method() === "PATCH" ? route.fulfill({ status: 409, json: { detail: "This note changed. Read it again." } }) : route.fallback()));
  await act(row(page, "Warm the lamp"), "settle");
  await expect(page.getByTestId("activity-error")).toContainText("This note changed. Read it again.");
  await expect(group(page, "done").getByTestId("activity-row")).toHaveCount(1);
});

test("no notes, a first read that fails, and a later one that fails", async ({ page }) => {
  const world = await boot(page);
  await visit(page, world, grid(world.tide));
  await expect(page.getByTestId("activity-empty")).toHaveText("No notes yet. Open a shot in Direct and write what you want to change.");
  await expect(button(page)).toHaveAccessibleName("Activity");

  await note(page, world.tide, "Warm the lamp");
  await expect(row(page, "Warm the lamp")).toBeVisible(); // the next read
  let down = true;
  await page.route("**/olf/activity*", (route) => (down ? route.fulfill({ status: 500, json: { detail: "The disk is away." } }) : route.fallback()));
  await expect(page.getByTestId("activity-error")).toContainText("This list is not up to date.");
  await expect(row(page, "Warm the lamp")).toBeVisible(); // the old list stays
  await page.reload();
  await expect(page.getByTestId("activity-error")).toContainText("Could not load the notes: The disk is away.");
  down = false;
  await panel(page).getByRole("button", { name: "Try again" }).click();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await expect(page.getByTestId("activity-error")).toHaveCount(0);
});

test("an old answer never replaces a newer one, and a hidden page reads nothing", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp");
  let reads = 0;
  page.on("request", (req) => req.url().includes("/olf/activity") && (reads += 1));
  await visit(page, world, grid(world.tide));
  await expect(row(page, "Warm the lamp")).toBeVisible();
  const hide = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await hide(true);
  await page.waitForTimeout(300);
  const before = reads;
  await page.waitForTimeout(2 * POLL + 500);
  expect(reads).toBe(before);
  await hide(false);
  await expect.poll(() => reads).toBeGreaterThan(before); // at once, not after the next interval
  // Shown: no more often than the notes of one show.
  await page.waitForTimeout(200);
  const start = reads;
  await page.waitForTimeout(2 * POLL + 500);
  expect(reads - start).toBeLessThanOrEqual(3);
});

test("keyboard: the menus, Escape, and the way back to the button", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp");
  await visit(page, world, grid(world.tide));
  const mine = row(page, "Warm the lamp");
  await expect(mine.getByRole("button").first()).toHaveAccessibleName(/^Warm the lamp, Northwatch · E02 · s03\/sh014, /);
  await expect(panel(page)).toHaveRole("complementary");
  await expect(group(page, "done")).toBeVisible(); // the answer is there: no group moves under the keys
  await page.getByTestId("activity-scope").press("Enter");
  await expect(page.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("activity-scope")).toBeFocused();
  await expect(panel(page)).toBeVisible();
  // Tab: scope, close, search, group, row, its menu (which shows itself when it has the focus).
  for (const next of [page.getByTestId("activity-close"), page.getByTestId("activity-search"), group(page, "done").getByRole("button").first(), mine.getByRole("button").first(), mine.getByTestId("activity-more")]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  expect(await mine.locator(".olf-thread-more").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await page.keyboard.press("Enter");
  await expect(mine.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mine.getByTestId("activity-more")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(world.errors).toEqual([]);
});

test("reduced motion: nothing in the panel moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const world = await boot(page);
  await note(page, world.tide, "A slow look");
  await visit(page, world, grid(world.tide));
  await expect(group(page, "working").getByTestId("activity-row")).toHaveCount(1);
  expect(await panel(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((one) => one.playState === "running").length)).toBe(0);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  // Found when the director view came on by default (2026-12-23, before release): a new user's first page of
  // Shows was an empty Activity over the whole phone, and on New show the open panel covered Next.
  test("with no notes it waits to be opened, and it never opens over New show", async ({ page }) => {
    const world = await boot(page, { shows: false });
    const read = page.waitForResponse((res) => res.url().includes("/olf/activity"));
    await visit(page, world, "");
    await read;
    await expect(page.getByTestId("shows-new")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    // The button is beside the project, not below it (seen on 2026-12-23, before release).
    const [project, activity] = [(await page.locator(".top-open").boundingBox())!, (await button(page).boundingBox())!];
    expect(Math.abs(project.y + project.height / 2 - activity.y - activity.height / 2)).toBeLessThan(3);
    await button(page).tap();
    await expect(panel(page)).toContainText("No notes yet");
    await page.getByRole("button", { name: "Close Activity" }).tap();
    await page.getByTestId("shows-new").tap();
    await expect(page.getByTestId("setup-title")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });

  test("it covers the screen, the page behind is inert, and a row closes nothing for good", async ({ page }) => {
    const world = await boot(page);
    const id = await note(page, world.harbor, "Warm the lamp");
    await visit(page, world, grid(world.tide));
    await expect(panel(page)).toHaveRole("dialog");
    await expect(row(page, "Warm the lamp")).toBeVisible();
    expect(await panel(page).boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    // Inert: Tab goes round in the panel, and a control of the page takes no focus.
    expect(await page.evaluate(() => {
      const behind = document.querySelector<HTMLElement>('[data-testid="activity-button"]')!;
      behind.focus();
      return document.activeElement === behind;
    })).toBe(false);
    // Each control has room for a finger, and nothing is wider than the screen.
    for (const one of await panel(page).getByRole("button").all()) {
      const box = (await one.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await row(page, "Warm the lamp").getByTestId("activity-more").tap();
    await expect(row(page, "Warm the lamp").getByRole("menuitem").first()).toBeInViewport();
    await page.keyboard.press("Escape");

    await row(page, "Warm the lamp").getByRole("button").first().tap();
    await expect(page.locator(`[data-thread="${id}"]`)).toBeInViewport();
    await expect(panel(page)).toHaveCount(0);
    await page.goBack();
    await expect(panel(page)).toBeVisible();

    await page.getByTestId("activity-close").tap();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByTestId("direct-grid")).toBeVisible();
    await page.reload();
    await expect(button(page)).toBeInViewport();
    await expect(panel(page)).toHaveCount(0);
    await button(page).tap();
    await expect(row(page, "Warm the lamp")).toBeVisible();
    await page.keyboard.press("Escape"); // and the Back gesture of a phone
    await expect(panel(page)).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });
});

for (const width of [1440, 1160, 1024, 800]) {
  test(`the top bar has room for the button and the show's name at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const world = await boot(page);
    await visit(page, world, grid(world.tide));
    await expect(page.getByTestId("direct-grid")).toBeVisible();
    await expect(button(page)).toBeInViewport({ ratio: 1 });
    const at = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const [name, tabs, tools, meta] = [box(".top-crumb"), box(".top-tabs"), box(".top-actions"), box(".top-meta")];
      return { name: name.width, tabs: tabs.right <= tools.left, meta: tools.right <= meta.left || tools.top >= meta.bottom || meta.top >= tools.bottom, wide: document.documentElement.scrollWidth - innerWidth };
    });
    expect(at.name).toBeGreaterThan(60);
    expect(at).toMatchObject({ tabs: true, meta: true, wide: 0 });
  });
}
