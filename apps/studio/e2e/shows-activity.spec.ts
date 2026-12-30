import { type Locator, type Page, expect, test } from "@playwright/test";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { showAction } from "./cite";
import { shots } from "./lamp-oil";
import { pageErrors } from "./page-errors";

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
  const errors = pageErrors(page);
  const project = String((await post(page, "/projects", { name: `Activity ${Date.now()}` })).id);
  await page.addInitScript(
    ([on, key]) => {
      for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
      if (!on) localStorage.setItem("vinci-shows-direct-v1", "0");
      if (key && !localStorage.getItem(key)) localStorage.setItem(key, "0");
    },
    [flag, closed ? stored(project) : ""] as const,
  );
  const none = { dir: "", slug: "", take: "" };
  return { errors, project, tide: shows ? await makeShow(page, project, "Northwatch") : none, harbor: shows ? await makeShow(page, project, "Harbor") : none };
}

/** Where the browser keeps how the panel was at the last visit. */
const stored = (project: string) => `vinci-shows-activity-open-v2:${project}`;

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
/** Delete the first note beside the open shot. */
const unnote = async (page: Page) => {
  await page.getByTestId("thread-more").first().click();
  await page.getByTestId("thread-delete").click();
  await page.getByTestId("thread-delete").click(); // it asks once more
};
const saved = (show: Show, thread: string) => readFileSync(path.join(show.dir, "threads", `${thread}.yaml`), "utf8");
/** Unfold a group at the bottom of the panel (Working, Snoozed and Settled start folded). */
const unfold = async (page: Page, id: string) => {
  const head = group(page, id).locator(".olf-activity-head");
  if ((await head.getAttribute("aria-expanded")) === "false") await head.click();
};

test("without the flag there is no Activity, and nothing reads the threads", async ({ page }) => {
  const world = await boot(page, { flag: false });
  const reads: string[] = [];
  page.on("request", (req) => req.url().includes("/olf/activity") && reads.push(req.url()));
  await visit(page, world, `/${world.tide.slug}/storyboard/e02`);
  await expect(page.getByTestId("shows-nav")).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByTestId("spent")).toContainText("used"); // the bar of the website stays as it was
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
  expect(side.x + side.width).toBeLessThanOrEqual(cards.x + 1); // at the left, as in T3 Code
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  // A shot and the full cut have it too, beside the picture and its conversation; a window with no room for the three has it closed.
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).not.toHaveAttribute("data-over", "1");
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(panel(page)).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(panel(page)).toBeVisible();
  await visit(page, world, grid(world.tide));

  // The open screen has it too, and World.
  await showAction(page, "Close show");
  await expect(panel(page)).toBeVisible();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await visit(page, world, grid(world.tide));
  await expect(panel(page)).toBeVisible();
  await showAction(page, "World");
  await expect(page.getByTestId("world-grid")).toBeVisible();
  await expect(panel(page)).toBeVisible();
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

  await expect(group(page, "you").getByTestId("activity-row")).toHaveCount(4); // "Needs you" and "Done" together, each with its word
  await expect(group(page, "you").locator(".olf-activity-amber")).toHaveText("4");
  await expect(row(page, "Nobody has this one")).toContainText("No answer");
  await expect(row(page, "Please crash")).toContainText("Failed");
  await expect(row(page, "Please crash")).toContainText("Northwatch · E02 · Shot 01");
  await expect(row(page, "Is the coat dark?")).toContainText("Done");
  await expect(row(page, "Is the coat dark?")).toContainText("Harbor · E02 · Shot 01"); // a show that is not open too (COREPRODUC-1022)
  await expect(row(page, "Think about the season").locator(".olf-activity-place")).toHaveText("Harbor"); // no citation: no place
  await expect(button(page)).toHaveAccessibleName("Activity, 4 for you");
  // Working, Snoozed and Settled wait folded at the bottom, with their counts; Settled is never "Approved".
  for (const [id, count] of [["working", "0"], ["snoozed", "0"], ["settled", "1"]]) await expect(group(page, id).locator(".olf-activity-n")).toHaveText(count);
  await expect(group(page, "settled").getByTestId("activity-row")).toHaveCount(0);
  await unfold(page, "settled");
  await expect(row(page, "An old note")).toBeVisible();
  await expect(panel(page)).not.toContainText("Approved");

  // Live: a turn that another tab starts shows as working, then done, and a screen reader hears it.
  await unfold(page, "working");
  await note(page, world.harbor, "Take your time with the sea");
  await expect(group(page, "working").filter({ has: row(page, "Take your time") })).toBeVisible();
  await expect(group(page, "you").filter({ has: row(page, "Take your time") })).toBeVisible();
  await expect(page.getByTestId("activity-news")).toHaveText("Take your time with the sea is done.");

  // A title goes up to the age: a long state below it takes no room from it. The note on screen has a mark (COREPRODUC-1022).
  const line = await row(page, "Please crash").locator(".olf-activity-line").first().evaluate((el) => {
    const [title, age] = [...el.children].map((one) => one.getBoundingClientRect());
    return [Math.round(age.left - title.right), Math.round(el.getBoundingClientRect().right - age.right)];
  });
  expect(line).toEqual([10, 0]);
  const marked = panel(page).locator('[aria-current="page"]');
  await expect(marked).toHaveCount(0);
  await row(page, "Think about the season").getByRole("button").first().click();
  await expect(page).toHaveURL(/\/thread\//);
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("Think about the season");
  await page.screenshot({ path: path.join(shots, "activity_here.png") });
  await visit(page, world, grid(world.tide));
  await expect(marked).toHaveCount(0);
  // Also beside its shot, where the address names the note. The page is the page of the shot, so the mark is not "page".
  await row(page, "Nobody has this one").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/${LAMP}/th-`));
  await expect(panel(page).locator("[aria-current]")).toHaveCount(1);
  await expect(panel(page).locator('[aria-current="true"]')).toContainText("Nobody has this one");
  await visit(page, world, grid(world.tide));
  await expect(panel(page).locator("[aria-current]")).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("a message to an agent moves its row to Working, and the row never says No answer on the way", async ({ page }) => {
  const world = await boot(page);
  const thread = await note(page, world.tide, "Warm the lamp");
  await visit(page, world, `/${world.tide.slug}/direct/thread/${thread}`);
  await unfold(page, "working");
  await expect(group(page, "you").filter({ has: row(page, "Warm the lamp") })).toContainText("Done");
  // Every state of the list from now on. The message goes right after a read, so the next one of its own is 3 s away.
  const seen: string[] = [];
  await page.exposeFunction("said", (words: string) => void seen.push(words));
  await panel(page).evaluate((el) => new MutationObserver(() => (window as unknown as { said: (words: string) => void }).said(el.innerText)).observe(el, { childList: true, subtree: true, characterData: true }));
  await page.getByTestId("composer-text").fill("A slow look, please.");
  await page.waitForResponse((res) => res.url().includes("/olf/activity"));
  await page.getByTestId("composer-send").click();
  await expect(group(page, "working").filter({ has: row(page, "Warm the lamp") })).toBeVisible();
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.filter((words) => words.includes("No answer"))).toEqual([]);
  expect(world.errors).toEqual([]);
});

test("helpers are under their thread: one row counts them, and it is done when all of them stopped", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, 'Use helpers: "Is the lamp warm?" and "Look at the slow coat"');
  await visit(page, world, grid(world.tide));
  await unfold(page, "working");
  await expect(page.getByTestId("activity-row")).toHaveCount(1);
  await expect(group(page, "working")).toContainText("agents");
  // The thread's own agent and the first helper ended; the slow one works until somebody stops it.
  await expect(page.getByTestId("activity-row")).toContainText(/2\/3 agents|1\/3 agents/);
  await page.waitForTimeout(POLL);
  await expect(group(page, "working").getByTestId("activity-row")).toHaveCount(1);
  await expect(group(page, "you").getByTestId("activity-row")).toHaveCount(0);
  const { threads } = await (await page.request.get(`${API}/threads`, { params: { path: world.tide.dir } })).json();
  const slow = threads.find((one: { messages: { text: string }[]; started_by?: unknown }) => one.started_by && JSON.stringify(one.messages).includes("slow coat"));
  await post(page, "/olf/threads/agent", { path: world.tide.dir, thread: slow.id, stop: true });
  await expect(group(page, "working").getByTestId("activity-row")).toHaveCount(0, { timeout: 30_000 });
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
  await expect(search).toHaveCount(0); // behind its icon, as in the prototype
  await page.getByTestId("activity-find").click();
  await expect(search).toBeFocused();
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
  await expect(page.locator('[data-testid="threads"][data-thread]')).toContainText("Cut the coat shorter");
  await page.goBack();
  await expect(scope).toHaveText("Harbor");
  expect(world.errors).toEqual([]);
});

test("Back from a shot gives the focus to its card, also while Activity has a search (COREPRODUC-953)", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await page.setViewportSize({ width: 1100, height: 800 }); // Activity closes on a shot, and comes back with the grid
  await visit(page, world, grid(world.tide));
  const search = page.getByTestId("activity-search");
  await page.getByTestId("activity-find").click();
  await search.fill("lamp");
  const card = page.locator(`[data-testid="direct-card"][data-shot="${LAMP}"]`);
  await card.click();
  await expect(panel(page)).toHaveCount(0);
  await page.goBack();
  await expect(search).toHaveValue("lamp");
  await expect(card).toBeFocused();
  expect(world.errors).toEqual([]);
});

test("the button is an icon that takes little room at each width, on the list of shows, a grid and an editor page (COREPRODUC-1026)", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false }); // the number lies on the icon and takes no room
  for (const hash of ["", grid(world.tide), `/${world.tide.slug}/world/style`]) {
    await visit(page, world, hash);
    await expect(button(page)).toHaveAccessibleName("Activity, 1 for you");
    await expect(page.getByTestId("spent")).toHaveText(""); // it counts Image and Video runs only
    for (const width of [1440, 1100, 760, 500, 381, 320]) {
      await page.setViewportSize({ width, height: 800 });
      // Again and again: the bar gets a new button once, when the show arrives, and the old one has no size.
      const size = () => button(page).evaluate((el) => {
        const [at, icon, count] = [el, el.querySelector("svg")!, el.querySelector("span")!].map((one) => one.getBoundingClientRect());
        return { icon: icon.width > 0 && el.textContent === "1", small: at.width <= 44, inside: count.top >= 0 && count.right <= innerWidth && count.right <= at.right + 4 };
      });
      await expect.poll(size, `${hash || "the list"} at ${width} px`).toEqual({ icon: true, small: true, inside: true });
    }
  }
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
  await expect(panel(page)).toBeVisible(); // beside the shot and its own notes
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

  // Over a shot in a smaller window: the button opens it over the notes, and a row goes there.
  await page.setViewportSize({ width: 1200, height: 800 });
  await visit(page, world, `/${world.tide.slug}/direct/${COAT}`);
  await expect(page.locator(".olf-direct")).toContainText("Shot 02");
  await expect(panel(page)).toHaveCount(0);
  await button(page).click();
  await expect(panel(page)).toHaveAttribute("data-over", "1");
  await row(page, "Warm the lamp").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/${LAMP}/${here}$`));
  await expect(page.locator(`[data-thread="${here}"]`)).toBeInViewport();
  await expect(panel(page)).not.toHaveAttribute("data-over", "1"); // beside a talk it is a column, and the shot is a drawer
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
  // Two notes that came in this moment, from another window: Activity has them and the list of the page does not yet.
  await visit(page, world, grid(world.tide));
  const old = await page.evaluate((path) => fetch(`/vinci-api/olf/threads?path=${encodeURIComponent(path)}`).then((res) => res.text()), world.tide.dir);
  await page.route("**/vinci-api/olf/threads?*", (route) => route.fulfill({ body: old, contentType: "application/json" }));
  const [shot, whole] = [await note(page, world.tide, "Raise the lantern", { agent: false }), await note(page, world.tide, "Think about the end", { agent: false, place: false })];
  await expect(row(page, "Raise the lantern")).toBeVisible();
  await expect(row(page, "Think about the end")).toBeVisible();
  await page.unroute("**/vinci-api/olf/threads?*");
  await row(page, "Raise the lantern").getByRole("button").first().click();
  await expect(page.locator(`[data-thread="${shot}"]`)).toBeInViewport();
  await expect(page.getByTestId("shows-notice")).toHaveCount(0); // before: "That note was deleted."
  await row(page, "Think about the end").getByRole("button").first().click();
  await expect(page.locator(`[data-thread="${whole}"]`)).toBeVisible();
  await expect(page.getByTestId("thread-gone")).toHaveCount(0);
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
  await expect(page.getByTestId("activity-undo")).toContainText("Settled Warm the lamp.");
  await group(page, "settled").getByRole("button").first().click();
  await mine.click({ button: "right" });
  await expect(mine.getByTestId("activity-settle")).toHaveText("Reopen");
  await mine.getByTestId("activity-settle").click();
  await expect(group(page, "you").locator(`[data-row="${id}"]`)).toBeVisible();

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
  await unfold(page, "working");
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
  await expect(group(page, "you").locator(`[data-row="${id}"]`)).toBeVisible();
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
  await expect(group(page, "you").getByTestId("activity-row")).toHaveCount(1);
});

test("with no notes no page has the panel; the first note opens it, and the words that the person types stay (COREPRODUC-999)", async ({ page }) => {
  const world = await boot(page);
  await page.addInitScript((key) => localStorage.setItem(key, "0"), stored(world.project).replace("v2", "v1")); // the cross of an empty panel in version 0.5.1
  // A panel that shows for a moment while the page loads counts too.
  await page.addInitScript(() => new MutationObserver(() => document.querySelector('[data-testid="activity"]') && ((window as any).seen = true)).observe(document, { childList: true, subtree: true }));
  for (const [hash, part] of [["", "shows-new"], [grid(world.tide), "direct-grid"], [`/${world.tide.slug}/direct/${LAMP}`, "composer"]]) {
    const read = page.waitForResponse((res) => res.url().includes("/olf/activity"));
    await visit(page, world, hash);
    await read;
    await expect(page.getByTestId(part)).toBeVisible();
    await expect(button(page)).toHaveAccessibleName("Activity");
    expect(await page.evaluate(() => (window as any).seen), hash || "the list").toBeUndefined();
  }

  // The button opens it at any time. A look at an empty panel is no choice, so the first note opens it again.
  await button(page).click();
  await expect(page.getByTestId("activity-empty")).toHaveText("No threads yet. Start one with the pen, or write a note on a shot.");
  await page.getByTestId("activity-close").click();
  await expect(panel(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(await page.evaluate((key) => localStorage.getItem(key), stored(world.project))).toBeNull();

  // It opens together with the note, not at a later read: the page does not move under the pointer. The person types on.
  const words = page.getByTestId("composer-text");
  const field = (await words.boundingBox())!;
  await words.fill("Warm the lamp");
  await words.press("ControlOrMeta+Enter");
  await expect(words).toHaveValue("");
  await words.pressSequentially("And hold on it for a second", { delay: 30 });
  await expect(row(page, "Warm the lamp")).toBeVisible({ timeout: 1000 });
  await expect(words).toHaveValue("And hold on it for a second");
  await expect(words).toBeFocused();
  const list = (await panel(page).boundingBox())!;
  expect((await words.boundingBox())!.x).toBeGreaterThanOrEqual(list.x + list.width); // the list is a column: it lies on nothing
  await expect(button(page)).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  expect(world.errors).toEqual([]);
});

for (const late of [false, true])
  test(`the first note goes to an agent${late ? " before the first read of the list ends" : ""}: its row stays in view while the agent works (COREPRODUC-999)`, async ({ page }) => {
    const world = await boot(page);
    let sent = () => {};
    const gate = new Promise<void>((done) => (sent = done));
    if (late) await page.route("**/olf/activity*", async (route) => (await gate, route.fallback()));
    await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
    if (late) {
      await button(page).click(); // to look at an empty panel is no choice, also before anybody knows that it is empty
      await page.getByTestId("activity-close").click();
    }
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("agent-option").filter({ hasText: "Cursor" }).click();
    await page.getByTestId("composer-text").fill("Take your time with the lamp");
    await page.getByTestId("composer-text").press("ControlOrMeta+Enter");
    await expect(page.getByTestId("composer-text")).toHaveValue("");
    sent();
    await expect(group(page, "working").filter({ has: row(page, "Take your time") })).toBeVisible();
    await expect(group(page, "you").filter({ has: row(page, "Take your time") })).toBeVisible(); // its answer
    expect(world.errors).toEqual([]);
  });

test("a press on the button or the cross counts before the show and the list are there, and with no notes a closed panel stays closed", async ({ page }) => {
  const world = await boot(page, { closed: true });
  await page.route(/\/olf\/(activity|project)\b/, async (route) => {
    await page.waitForTimeout(1500);
    await route.fallback().catch(() => undefined); // the page can be gone by then
  });
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
  await button(page).click(); // empty: no choice
  await expect(panel(page)).toContainText("Loading the notes…");
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(page.getByTestId("activity-empty")).toBeVisible(); // the show came, and the panel is still there
  await page.getByTestId("activity-close").click();
  await page.getByTestId("composer-text").fill("Warm the lamp");
  await page.getByTestId("composer-text").press("ControlOrMeta+Enter");
  await expect(button(page)).toHaveAccessibleName("Activity, 1 for you");
  await expect(panel(page)).toHaveCount(0);

  await page.reload();
  await button(page).click();
  await expect(panel(page)).toContainText("Loading the notes…");
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await page.reload();
  await expect(panel(page)).toContainText("Loading the notes…"); // open since that press, also before the list is there: the page does not move
  await page.getByTestId("activity-close").click();
  await expect(page.getByTestId("composer")).toBeVisible();
  await expect(button(page)).toHaveAccessibleName("Activity, 1 for you"); // the list is there
  await expect(panel(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), stored(world.project))).toBe("0");
  // The same with nothing stored, as on the first visit after an update.
  await page.addInitScript((key) => localStorage.removeItem(key), stored(world.project));
  await page.reload();
  await button(page).click();
  await page.getByTestId("activity-close").click();
  await expect(button(page)).toHaveAccessibleName("Activity, 1 for you");
  await expect(panel(page)).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  expect(world.errors).toEqual([]);
});

for (const more of [false, true])
  test(`the cross counts while the engine still reads the notes${more ? ", also when the person then sends one more" : ""}`, async ({ page }) => {
    const world = await boot(page);
    await note(page, world.tide, "Warm the lamp", { agent: false });
    await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
    await expect(row(page, "Warm the lamp")).toBeVisible(); // the browser keeps "open"
    let late = true; // the engine just started: its first answers have no note
    await page.route("**/olf/activity*", (route) => (late ? route.fulfill({ json: { threads: [], loading: 1 } }) : route.fallback()));
    await page.reload();
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(panel(page)).toContainText("Reading 1 more…");
    await expect(panel(page)).toContainText("Loading the notes…"); // not "No threads yet"
    await page.getByTestId("activity-close").click();
    if (more) {
      await page.getByTestId("composer-text").fill("Cool the lamp");
      await page.getByTestId("composer-text").press("ControlOrMeta+Enter");
      await expect(page.getByText("Cool the lamp").first()).toBeVisible();
    }
    await expect(panel(page)).toHaveCount(0);
    late = false;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // the next read, now
    await expect(button(page)).toHaveAccessibleName(`Activity, ${more ? 2 : 1} for you`);
    await expect(panel(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), stored(world.project))).toBe("0");
    expect(world.errors).toEqual([]);
  });

for (const change of ["renames", "answers"])
  test(`the cross counts before the first answer of the list, also when the person then ${change} an old note beside the shot`, async ({ page }) => {
    const world = await boot(page); // nothing is stored, as on the first visit after an update
    await note(page, world.tide, "Warm the lamp", { agent: false });
    let answer = () => {};
    const gate = new Promise<void>((done) => (answer = done));
    await page.route("**/olf/activity*", async (route) => (await gate, route.fallback()));
    await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
    await button(page).click();
    await page.getByTestId("activity-close").click();
    await page.getByTestId(change === "renames" ? "thread-more" : "thread-reply").first().click();
    if (change === "renames") await page.getByTestId("thread-rename").click();
    const words = page.getByTestId(change === "renames" ? "thread-title-input" : "composer-text");
    await words.fill("Only a little");
    await words.press(change === "renames" ? "Enter" : "ControlOrMeta+Enter");
    await expect(page.getByTestId("thread")).toContainText("Only a little");
    answer();
    await expect(button(page)).toHaveAccessibleName("Activity, 1 for you");
    await expect(panel(page)).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), stored(world.project))).toBe("0");
    expect(world.errors).toEqual([]);
  });

for (const closed of [false, true])
  test(`two windows: the first note opens both, also after a look at the empty panel${closed ? "; closed for good in one, it stays closed in the other" : ""}`, async ({ page }) => {
    const world = await boot(page);
    const other = await page.context().newPage();
    for (const one of [page, other]) {
      const read = one.waitForResponse((res) => /\/olf\/activity\?.*path=/.test(res.url())); // the read with the open show: no other one runs then
      await visit(one, world, `/${world.tide.slug}/direct/${LAMP}`);
      await read;
      await expect(one.getByTestId("composer")).toBeVisible();
    }
    const kept = () => page.evaluate((key) => localStorage.getItem(key), stored(world.project));
    await button(other).click();
    await expect(other.getByTestId("activity-empty")).toBeVisible();
    await other.getByTestId("activity-close").click(); // no choice: nothing was in it
    // The other window reads the list only when the person goes to it: by itself it could do so before this one is closed.
    let goes = () => {};
    const visited = new Promise<void>((done) => (goes = done));
    await other.route(/\/olf\/activity\?/, (route) => visited.then(() => route.fallback()));
    await page.getByTestId("composer-text").fill("Warm the lamp");
    await page.getByTestId("composer-text").press("ControlOrMeta+Enter");
    await expect(row(page, "Warm the lamp")).toBeVisible();
    if (closed) await page.getByTestId("activity-close").click();
    await expect.poll(kept).toBe(closed ? "0" : "1");
    goes();
    await other.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // the person goes to that window: it reads the list
    await expect(button(other)).toHaveAccessibleName("Activity, 1 for you");
    await expect(panel(other)).toHaveCount(closed ? 0 : 1);
    expect(await kept()).toBe(closed ? "0" : "1");
    expect(world.errors).toEqual([]);
  });

for (const where of ["in its show", "while its show still opens", "beside its shot", "on the list of shows", "outside this window"])
  test(`the last note is deleted ${where}: the panel stays for this visit, and the next one starts without it`, async ({ page }) => {
    const world = await boot(page);
    const thread = await note(page, world.tide, "Warm the lamp", { agent: false });
    const [beside, outside, opens] = [where === "beside its shot", where === "outside this window", where === "while its show still opens"];
    const inside = where === "in its show" || opens;
    const last = outside ? await page.context().newPage() : page; // the visit before this one: the browser keeps "open"
    await visit(last, world, beside ? `/${world.tide.slug}/direct/${LAMP}` : inside ? grid(world.tide) : "");
    const mine = row(last, "Warm the lamp");
    await expect(mine).toBeVisible();
    let open = () => {};
    if (opens) {
      await expect(page.getByTestId("direct-grid")).toBeVisible(); // else this page's own load takes the gate on a slow computer
      const gate = new Promise<void>((done) => (open = done));
      await page.route("**/olf/project*", async (route) => (await gate, route.fallback()), { times: 1 });
      await page.reload();
      await expect(mine).toBeVisible();
    }
    if (outside) {
      await last.close();
      rmSync(path.join(world.tide.dir, "threads", `${thread}.yaml`));
      await visit(page, world, "");
    } else if (beside) {
      await page.waitForRequest((req) => req.url().includes("/olf/activity")); // the next read by itself comes 3 s later
      await unnote(page);
    } else {
      await act(mine, "delete");
      await mine.getByTestId("activity-delete").click();
    }
    if (opens) {
      await expect(panel(page)).toContainText("Loading the notes…"); // the row is gone at once, and that show can bring more
      open();
    }
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), stored(world.project)), { timeout: beside ? POLL / 2 : undefined }).toBeNull();
    await expect(page.getByTestId("activity-empty")).toBeVisible(); // the page does not move under the pointer
    const read = page.waitForResponse((res) => res.url().includes("/olf/activity"));
    await page.reload();
    await read;
    await expect(page.getByTestId(beside ? "composer" : inside ? "direct-grid" : "shows-new")).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    expect(world.errors).toEqual([]);
  });

test("after the last note is deleted, a new one opens the panel together with its row: no empty panel in between", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
  await expect(row(page, "Warm the lamp")).toBeVisible();
  await unnote(page);
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  await page.getByTestId("activity-close").click();
  let answer = () => {};
  const gate = new Promise<void>((done) => (answer = done));
  await page.route("**/olf/activity*", async (route) => (await gate, route.fallback()));
  await page.getByTestId("composer-text").fill("Cool the lamp");
  await page.getByTestId("composer-text").press("ControlOrMeta+Enter");
  await expect(page.getByTestId("thread")).toContainText("Cool the lamp");
  await expect(panel(page)).toHaveCount(0);
  answer();
  await expect(row(page, "Cool the lamp")).toBeVisible();
  expect(world.errors).toEqual([]);
});

test("closed for good in this window, then opened in another one: this window stays closed when the last note goes away", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  const other = await page.context().newPage();
  for (const one of [page, other]) await visit(one, world, `/${world.tide.slug}/direct/${LAMP}`);
  for (const one of [page, other]) await expect(row(one, "Warm the lamp")).toBeVisible();
  await page.getByTestId("activity-close").click();
  await other.getByTestId("activity-close").click();
  await button(other).click();
  await other.evaluate(() => Object.defineProperty(document, "hidden", { get: () => true })); // it lies under this window: only this one reads the list
  await unnote(page);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(button(page)).toHaveAccessibleName("Activity"); // no number: the list is empty
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), stored(world.project))).toBeNull();
  await expect(panel(page)).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("the only notes are in a show from another folder: they open the panel, and it stays while that show loads", async ({ page }) => {
  const world = await boot(page, { shows: false });
  const dir = test.info().outputPath("harbor");
  cpSync(TIDEWATCH, dir, { recursive: true });
  const { takes } = await post(page, "/olf/render", { path: dir, shot: LAMP, kind: "keyframe" });
  await note(page, { dir, slug: "", take: takes[0] }, "Warm the lamp", { agent: false });
  await visit(page, world, "");
  await button(page).click();
  await expect(page.getByTestId("activity-empty")).toBeVisible();
  await page.getByTestId("activity-close").click(); // no choice: nothing was in it
  let open = () => {};
  const gate = new Promise<void>((done) => (open = done));
  await page.route("**/olf/project*", async (route) => (await gate, route.fallback()), { times: 1 });
  await page.getByTestId("shows-open-folder").click(); // with no show, Shows is the start page
  await page.getByTestId("shows-path").fill(dir);
  await page.locator(".shows-path").getByRole("button", { name: "Open folder" }).click();
  const read = page.waitForResponse((res) => res.url().includes("/olf/activity"));
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); // a read while that show still opens
  await read;
  open();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  // At the next visit the first reads of the list do not have that show: it needs longer than the time between two reads.
  await page.route("**/olf/project*", async (route) => (await page.waitForTimeout(POLL + 500), route.fallback()));
  await page.addInitScript(() =>
    new MutationObserver((all) => all.some((one) => [...one.removedNodes].some((node) => (node as HTMLElement).dataset?.testid === "activity")) && ((window as any).gone = true)).observe(document, { childList: true, subtree: true }),
  );
  await page.reload();
  await expect(row(page, "Warm the lamp")).toBeVisible();
  expect(await page.evaluate(() => (window as any).gone)).toBeUndefined();
  await expect(group(page, "working").locator(".olf-activity-head")).toHaveAttribute("aria-expanded", "false");
  expect(world.errors).toEqual([]);
});

test("a first read that fails, and a later one that fails", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp");
  await visit(page, world, grid(world.tide));
  await expect(row(page, "Warm the lamp")).toBeVisible();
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
  await expect(mine.getByRole("button").first()).toHaveAccessibleName(/^Warm the lamp, Northwatch · E02 · Shot 01, /);
  await expect(panel(page)).toHaveRole("complementary");
  await expect(group(page, "you").locator(mine)).toBeVisible(); // the answer is there: no row moves under the keys
  await page.getByTestId("activity-scope").press("Enter");
  await expect(page.getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("activity-scope")).toBeFocused();
  await expect(panel(page)).toBeVisible();
  // Tab: scope, search, New thread, close, row, then its Snooze, Settle and menu (which show themselves when they have the focus).
  for (const next of [page.getByTestId("activity-find"), page.getByTestId("activity-new"), page.getByTestId("activity-close"), mine.getByRole("button").first(), mine.getByTestId("activity-snooze"), mine.getByTestId("activity-settle-now"), mine.getByTestId("activity-more")]) {
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
  }
  expect(await mine.locator(".olf-activity-acts").evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  await page.keyboard.press("Enter");
  await expect(mine.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(mine.getByTestId("activity-more")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(button(page)).toBeFocused();
  expect(world.errors).toEqual([]);
});

test("forced colours: the panels are solid, and their icons have the colour of the text (COREPRODUC-953)", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active", colorScheme: "light" });
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
  await expect(panel(page)).toBeVisible(); // beside the notes of the shot
  await expect(page.getByTestId("thread")).toHaveCount(1);
  for (const glass of [".olf-activity", ".olf-threads"])
    expect(await page.locator(glass).evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el, "::before").display]), glass).toEqual(["rgb(255, 255, 255)", "none"]);
  const icons = await panel(page).locator("svg").evaluateAll((all) => all.filter((one) => getComputedStyle(one).color !== getComputedStyle(one.parentElement!).color).length);
  expect(icons).toBe(0);
  expect(world.errors).toEqual([]);
});

test("reduced motion: nothing in the panel moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const world = await boot(page);
  await note(page, world.tide, "A slow look");
  await visit(page, world, grid(world.tide));
  await unfold(page, "working");
  await expect(group(page, "working").getByTestId("activity-row")).toHaveCount(1);
  expect(await panel(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((one) => one.playState === "running").length)).toBe(0);
});

test("Snooze and Settle take the place of the age, every browser sees the snooze, and Undo brings the row back (COREPRODUC-913)", async ({ page }) => {
  const world = await boot(page);
  const id = await note(page, world.tide, "Warm the lamp", { agent: false });
  await visit(page, world, grid(world.tide));
  const mine = page.locator(`[data-row="${id}"]`);
  // With no hover the age shows; on hover Snooze, Settle and ⋯ take its place.
  await expect(mine.locator("time")).toBeVisible();
  expect(await mine.locator(".olf-activity-acts").evaluate((el) => getComputedStyle(el).opacity)).toBe("0");
  await mine.hover();
  await expect(mine.locator("time")).toBeHidden();
  await mine.getByTestId("activity-snooze").click();
  await expect(page.getByRole("menu", { name: "Snooze" }).getByRole("menuitem")).toHaveText(["For one hour", "Until tomorrow", "Until a new answer"]);
  await mine.getByTestId("activity-snooze-hour").click();
  await expect(group(page, "you").locator(mine)).toHaveCount(0);
  await expect(group(page, "snoozed").getByRole("button").first()).toBeFocused();
  await expect(group(page, "snoozed").locator(".olf-activity-n")).toHaveText("1");
  await expect(page.getByTestId("activity-undo")).toHaveText(/Snoozed Warm the lamp for one hour\.\s*Undo/);
  expect(saved(world.tide, id)).toMatch(/snoozed: \{at: '20[^']+', until: '20/);
  expect(saved(world.tide, id)).not.toContain("settled_at: '20");
  // Another browser reads the same file: the row is snoozed there too, with the end of the snooze.
  const other = await page.context().newPage();
  await visit(other, world, grid(world.tide));
  await unfold(other, "snoozed");
  await expect(other.locator(`[data-row="${id}"]`)).toContainText(/Until (\d\d:\d\d|tomorrow)/);
  await other.close();
  await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).click();
  await expect(group(page, "you").locator(mine)).toBeVisible();
  await expect.poll(() => saved(world.tide, id)).not.toContain("snoozed:");

  // Until a new answer: the agent's answer brings it back as Done, and no take changed.
  await act(mine, "menu-snooze-answer");
  await expect(group(page, "you").locator(mine)).toHaveCount(0);
  await unfold(page, "snoozed");
  await expect(mine).toContainText("Until a new answer");
  await post(page, "/olf/threads/agent", { path: world.tide.dir, thread: id, agent: "cursor_agent" });
  await expect(group(page, "you").locator(mine)).toContainText("Done", { timeout: 30_000 });
  expect(saved(world.tide, id)).not.toContain("snoozed:");

  // Undo of a wake gives the old end of the snooze, not "until a new answer".
  await act(mine, "menu-snooze-hour");
  await unfold(page, "snoozed");
  await expect.poll(() => saved(world.tide, id)).toContain("snoozed:");
  const until = /snoozed: \{at: [^,]+, until: ('20[^']+')/.exec(saved(world.tide, id))![1];
  // During the save there is no Undo: the one of the snooze would undo the wrong change.
  let save = () => {};
  const slow = new Promise<void>((done) => (save = done));
  await page.route("**/vinci-api/olf/threads", async (route) => (await slow, route.continue()));
  await act(mine, "wake-menu");
  await expect(page.getByTestId("activity-undo")).toHaveCount(0);
  save();
  await expect.poll(() => saved(world.tide, id)).not.toContain("snoozed:");
  await expect(page.getByTestId("activity-undo")).toContainText("is back");
  await page.unroute("**/vinci-api/olf/threads");
  await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => saved(world.tide, id)).toContain(`until: ${until}`);
  await unfold(page, "snoozed");
  await act(mine, "wake-menu");
  await expect(group(page, "you").locator(mine)).toBeVisible();

  // Settle from the row's own button, and Undo opens it again.
  await mine.hover();
  await mine.getByTestId("activity-settle-now").click();
  await expect(group(page, "you").locator(mine)).toHaveCount(0);
  await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).click();
  await expect(group(page, "you").locator(mine)).toBeVisible();
  await expect.poll(() => saved(world.tide, id)).not.toMatch(/settled_at: ['"]?20/);
  // Undo of Reopen settles it again.
  await mine.hover();
  await mine.getByTestId("activity-settle-now").click();
  await unfold(page, "settled");
  await mine.hover();
  await mine.getByTestId("activity-settle-now").click();
  await expect(group(page, "you").locator(mine)).toBeVisible();
  await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => saved(world.tide, id)).toMatch(/settled_at: ['"]?20/);
  expect(world.errors).toEqual([]);
});

/** What is wrong with a row's open menu: an entry that another box covers or cuts off (with no scroll first, as a click of the test would do), a menu away from its button or not at its edge, past the window, or over its button (a double click then presses an entry). */
const menuFaults = (row: Locator) =>
  row.locator(".float-pop:has(> .float-menu)").evaluate((pop) => {
    const [button, menu] = [...pop.children].map((el) => el.getBoundingClientRect());
    const near = menu.top <= button.bottom + 12 && menu.bottom >= button.top - 12 && (Math.abs(menu.right - button.right) < 1 || Math.abs(menu.right - button.left + 4) < 1);
    const cut = [...pop.querySelectorAll('[role="menuitem"]')].filter((item) => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return !item.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    const past = menu.top < 0 || menu.bottom > innerHeight || menu.left < 0 || menu.right > innerWidth;
    const over = menu.left < button.right && menu.right > button.left && menu.top < button.bottom && menu.bottom > button.top;
    return [...cut.map((item) => `${item.textContent} is cut off`), ...(near ? [] : ["away from its button"]), ...(past ? ["past the window"] : []), ...(over ? ["over its button"] : [])];
  });

test("with many notes the heads of Working, Snoozed and Settled keep their places, an open list has a row to read, and no menu is cut off (COREPRODUC-1011)", async ({ page }) => {
  const world = await boot(page);
  const threads: string[] = [];
  for (let n = 1; n <= 30; n += 1) threads.push(await note(page, world.tide, `Note ${n}`, { agent: false, place: false }));
  await visit(page, world, grid(world.tide));
  const rows = (id: string) => group(page, id).getByTestId("activity-row");
  await expect(rows("you")).toHaveCount(30);
  /** What is wrong at three window heights: a head over the next one or below the panel, an open list with less than one row. */
  const faults = async () => {
    const all: string[] = [];
    for (const height of [900, 720, 480]) {
      await page.setViewportSize({ width: 1440, height });
      all.push(...(await panel(page).evaluate((box, h) => {
        const heads = [...box.querySelectorAll(".olf-activity-head")].map((head) => ({ name: head.textContent, box: head.getBoundingClientRect() }));
        const over = heads.filter((head, n) => head.box.bottom > (heads[n + 1]?.box.top ?? box.getBoundingClientRect().bottom) + 0.6);
        const lists = [...box.querySelectorAll(".olf-activity-list")].filter((list) => list.clientHeight < 51); // one row
        return [...over.map((head) => `${h}: ${head.name} lies over the next`), ...lists.map((list) => `${h}: ${list.getAttribute("aria-label")} has no room`)];
      }, height)));
    }
    return all;
  };
  expect(await faults()).toEqual([]);

  // Twenty of them settled: that list, unfolded, scrolls by itself between the heads.
  for (const thread of threads.slice(0, 20)) expect((await page.request.patch(`${API}/threads`, { data: { path: world.tide.dir, thread, settled: true } })).ok()).toBe(true);
  await expect(rows("you")).toHaveCount(10);
  await unfold(page, "settled");
  await expect(rows("settled")).toHaveCount(20);
  expect(await faults()).toEqual([]);
  // The window is 480 px high now: no list has the room for a menu, and each entry of it still takes a click.
  const size = (width: number, height: number) => page.setViewportSize({ width, height });
  const menu = async (at: Locator) => {
    await at.hover();
    await at.getByTestId("activity-more").click();
    expect(await menuFaults(at)).toEqual([]);
  };
  const shut = () => page.keyboard.press("Escape");
  await menu(rows("settled").first());
  await shut();
  await menu(rows("you").first());
  // It stays at its button when the window changes its size and when the page scrolls, and never goes past the top.
  for (const width of [1380, 1100]) { // from 1240 px on, the top bar has two rows
    await size(width, 480);
    await expect.poll(() => menuFaults(rows("you").first())).toEqual([]);
  }
  await shut();
  await size(1440, 400);
  await menu(rows("you").first());
  await page.mouse.move(700, 200);
  await page.mouse.wheel(0, 60);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(20);
  await expect.poll(() => menuFaults(rows("you").first())).toEqual([]);
  await shut();
  await page.evaluate(() => scrollTo(0, 9999));
  await menu(rows("you").last());
  // Its button scrolls out of the list: the menu closes, and does not stay over the head of the panel.
  await rows("you").last().hover();
  await page.mouse.wheel(0, -900);
  await expect(page.locator(".olf-activity .float-menu")).toHaveCount(0);
  await expect(rows("you").last().getByTestId("activity-more")).toBeFocused();
  expect(await rows("you").first().evaluate((el) => el.parentElement!.scrollTop)).toBe(0); // the focus does not scroll back to it
  // The window gets lower while the menu is open: no room below its button any more, so the menu goes beside it.
  await size(1440, 900);
  await menu(rows("you").nth(1));
  await size(1440, 440);
  await expect.poll(() => menuFaults(rows("you").nth(1))).toEqual([]);
  await shut();
  // A right-click on a row that shows only its lower part, without its button: the menu opens, and stays.
  const cut = rows("you").nth(3);
  await cut.evaluate((el) => (el.parentElement!.scrollTop += el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top + 36));
  await cut.click({ button: "right", position: { x: 100, y: 46 } });
  await page.waitForTimeout(200); // more than one look at the button
  await expect(cut.locator(".float-menu")).toBeVisible();
  await page.mouse.wheel(0, 40); // the rest of the row goes out of sight too
  await expect(page.locator(".olf-activity .float-menu")).toHaveCount(0);

  // One snoozed note: its list is as high as its row. First with Settled unfolded too, then alone in a high window.
  expect((await page.request.patch(`${API}/threads`, { data: { path: world.tide.dir, thread: threads[29], snoozed: true, until: new Date(Date.now() + 3_600_000).toISOString() } })).ok()).toBe(true);
  await expect(rows("you")).toHaveCount(9);
  await unfold(page, "snoozed");
  expect(await faults()).toEqual([]);
  await menu(rows("snoozed").first());
  await shut();
  await group(page, "settled").locator("> .olf-activity-head").click();
  await size(1440, 900);
  await menu(rows("snoozed").first());
  expect(world.errors).toEqual([]);
});

test("the menu of a short list stays in the window and off its button, also when an entry of it asks again (COREPRODUC-1011)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const world = await boot(page);
  const threads: string[] = [];
  for (const text of ["Note 1", "Note 2", "Note 3"]) {
    const thread = await note(page, world.tide, text, { agent: false, place: false });
    expect((await page.request.post(`${API}/threads`, { data: { path: world.tide.dir, thread, text: "And one more thing" } })).ok()).toBe(true);
    threads.push(thread);
  }
  await visit(page, world, grid(world.tide));
  // Scroll bars that take room, as on Windows and on a Mac with a mouse (COREPRODUC-1018). Chromium hides them in a test, WebKit does not.
  await page.addStyleTag({ content: "* { scrollbar-width: auto !important; scrollbar-color: auto !important } ::-webkit-scrollbar { width: 15px }" });
  const check = async (at: Locator) => {
    await at.hover();
    await at.getByTestId("activity-more").click();
    expect(await menuFaults(at)).toEqual([]);
    await at.getByTestId("activity-delete").click();
    await expect(at.getByTestId("activity-delete")).toHaveText("Delete note and answers"); // one line more
    await expect.poll(() => menuFaults(at)).toEqual([]);
    await page.keyboard.press("Escape");
  };
  await expect(page.getByTestId("activity-row")).toHaveCount(3);
  for (const height of [520, 480]) { // at 520 px the menu fits, until Delete asks again
    await page.setViewportSize({ width: 1280, height });
    for (const at of await page.getByTestId("activity-row").all()) await check(at);
  }
  // The last group of a higher window: the menu opens upward.
  await page.setViewportSize({ width: 1280, height: 720 });
  await unfold(page, "settled");
  const mine = page.locator(`[data-row="${threads[0]}"]`);
  await mine.hover();
  await mine.getByTestId("activity-settle-now").click();
  const settled = group(page, "settled").locator(mine);
  await check(settled);
  // The Undo line below goes away: the row moves down, and its open menu with it.
  await expect(page.getByTestId("activity-undo")).toBeVisible();
  await settled.hover();
  await settled.getByTestId("activity-more").click();
  await expect(page.getByTestId("activity-undo")).toHaveCount(0);
  await expect.poll(() => menuFaults(settled)).toEqual([]);
  expect(world.errors).toEqual([]);
});

test("a menu that opens upward stops below the top bar when its list scrolls, and on a scrolled page at the top of the window (COREPRODUC-1011)", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  const world = await boot(page);
  for (let n = 1; n <= 9; n += 1) await note(page, world.tide, `Note ${n}`, { agent: false, place: false });
  await visit(page, world, grid(world.tide));
  const rows = page.getByTestId("activity-row");
  await expect(rows).toHaveCount(9);
  /** The room above the open menu. */
  const room = () => page.locator(".olf-activity .float-menu").evaluate((el) => el.getBoundingClientRect().top - Math.max(0, document.querySelector(".top")!.getBoundingClientRect().bottom));
  await rows.nth(5).hover();
  await rows.nth(5).getByTestId("activity-more").click();
  expect(await menuFaults(rows.nth(5))).toEqual([]);
  expect(await room()).toBeGreaterThan(20);
  await page.mouse.wheel(0, 300);
  await expect.poll(room).toBeCloseTo(4, 0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 370 }); // lower than the page can be: it scrolls
  await rows.last().scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, 9999));
  await rows.last().getByTestId("activity-more").evaluate((el: HTMLElement) => el.click()); // a click of the test scrolls first
  await expect.poll(room).toBeCloseTo(4, 0);
  expect(world.errors).toEqual([]);
});

test("a row shows the picture of its shot, and a note with no place one of its show", async ({ page }) => {
  const world = await boot(page);
  await note(page, world.tide, "Warm the lamp", { agent: false });
  await note(page, world.tide, "Think about the season", { agent: false, place: false });
  await visit(page, world, grid(world.tide));
  const picture = row(page, "Warm the lamp").locator(".olf-activity-pic img");
  await expect(picture).toHaveAttribute("src", /takes%2Fe02%2Fs03%2Fsh014%2F|takes\/e02\/s03\/sh014\//);
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  // No shot of the show has an approved picture: the row has the newest one, as the card of the show (COREPRODUC-1041).
  await expect(row(page, "Think about the season").locator(".olf-activity-pic img")).toHaveAttribute("src", /takes%2Fe02%2F|takes\/e02\//);
  expect(world.errors).toEqual([]);
});

test("a panel that lies over a page closes with that page: on the way back it is not there", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  const world = await boot(page);
  await visit(page, world, `/${world.tide.slug}/direct/${LAMP}`);
  await expect(page.locator(".olf-direct")).toContainText("Shot 01");
  await button(page).click();
  await expect(panel(page)).toHaveAttribute("data-over", "1");
  await page.setViewportSize({ width: 1400, height: 800 });
  await expect(panel(page)).toHaveCount(0); // here it would be a column, and that one is closed
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForTimeout(300);
  await expect(panel(page)).toHaveCount(0);
  // Away to a page with a column, then to one more page without it.
  for (const next of [grid(world.tide), `/${world.tide.slug}/direct/${COAT}`]) {
    await button(page).click();
    await expect(panel(page)).toHaveAttribute("data-over", "1");
    await page.evaluate((hash) => void (location.hash = hash), `#shows${next}`);
    await expect(panel(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${LAMP}$`));
    await expect(page.locator(".olf-direct")).toContainText("Shot 01");
    await page.waitForTimeout(300);
    await expect(panel(page)).toHaveCount(0);
  }
  // Beside the start page of a new show it is a column, as beside the list of shows: it stays (COREPRODUC-1042).
  await showAction(page, "Close show");
  await page.getByTestId("shows-new").click();
  await button(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page)).not.toHaveAttribute("data-over", "1");
  await page.getByTestId("crumb-shows").press("Enter");
  await expect(panel(page)).toBeVisible();
  expect(world.errors).toEqual([]);
});

test.describe("on a phone", () => {
  /** A finger on the row: CDP touches give the browser's own pointer events (pointerType "touch"). */
  const swipe = async (page: Page, of: Locator, by: number, { dy = 0, hold = 0, last = async () => {} } = {}) => {
    test.skip(page.context().browser()?.browserType().name() !== "chromium", "only Chromium can hold a finger in Playwright");
    const box = (await of.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    if (hold) await page.waitForTimeout(hold);
    for (let step = 1; step <= 8; step += 1) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (by * step) / 8, y: y + (dy * step) / 8 }] });
      await page.waitForTimeout(16);
    }
    await last(); // the finger is still down
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  };

  test("a swipe settles (right) or snoozes (left) past a third of the row, a short one does nothing, and a hold opens the menu", async ({ page }) => {
    const world = await boot(page);
    const id = await note(page, world.tide, "Warm the lamp", { agent: false });
    await visit(page, world, grid(world.tide));
    const mine = page.locator(`[data-row="${id}"]`);
    await expect(group(page, "you").locator(mine)).toBeVisible();
    await swipe(page, mine, 80); // less than a third of 390 px
    await expect(group(page, "you").locator(mine)).toBeVisible();
    expect(await mine.evaluate((el) => el.style.transform)).toBe("");
    await swipe(page, mine, 20, { dy: 160 }); // up and down: a scroll
    await expect(group(page, "you").locator(mine)).toBeVisible();

    await swipe(page, mine, 220);
    await expect(group(page, "you").locator(mine)).toHaveCount(0);
    await expect.poll(() => saved(world.tide, id)).toMatch(/settled_at: ['"]?20/);
    await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).tap();
    await expect(group(page, "you").locator(mine)).toBeVisible();

    await swipe(page, mine, -220);
    await expect(group(page, "you").locator(mine)).toHaveCount(0);
    await expect.poll(() => saved(world.tide, id)).toContain("snoozed:");
    await expect(page.getByTestId("activity-undo")).toContainText("for one hour");
    await page.getByTestId("activity-undo").getByRole("button", { name: "Undo" }).tap();
    await expect(group(page, "you").locator(mine)).toBeVisible();

    // A hold opens the row's menu, and its release opens no thread. The finger may drift after it: no swipe, and the row and its menu stay.
    await swipe(page, mine, 220, { hold: 700, last: async () => expect(await mine.evaluate((el) => el.style.transform)).toBe("") });
    await expect(mine.getByRole("menu")).toBeVisible();
    await expect(group(page, "you").locator(mine)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${grid(world.tide)}$`));
    await expect(panel(page)).toBeVisible();
    expect(world.errors).toEqual([]);
  });

  test("held sideways, with Snoozed and Settled unfolded, a finger scrolls the groups to their end (COREPRODUC-1011)", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    const world = await boot(page);
    const [first, second, third] = [await note(page, world.tide, "Warm the lamp", { agent: false }), await note(page, world.tide, "Make it longer", { agent: false }), await note(page, world.tide, "Hold it", { agent: false })];
    for (const [thread, change] of [[first, { settled: true }], [second, { snoozed: true, until: new Date(Date.now() + 3_600_000).toISOString() }]] as const) expect((await page.request.patch(`${API}/threads`, { data: { path: world.tide.dir, thread, ...change } })).ok()).toBe(true);
    await visit(page, world, grid(world.tide));
    for (const id of ["snoozed", "settled"]) await unfold(page, id);
    /** How far the last group goes past the block of the groups. */
    const rest = () => group(page, "settled").evaluate((el) => Math.round(el.getBoundingClientRect().bottom - el.parentElement!.getBoundingClientRect().bottom));
    expect(await rest()).toBeGreaterThan(0);
    await swipe(page, group(page, "working").locator("> .olf-activity-head"), 0, { dy: -100 });
    await expect.poll(rest).toBeLessThanOrEqual(0);
    // A menu there does not move the groups.
    const mine = page.locator(`[data-row="${first}"]`);
    await mine.getByTestId("activity-more").tap();
    expect(await menuFaults(mine)).toEqual([]);
    expect(await rest()).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    // The top bar has two rows here, and the menu is higher than the room below it: it scrolls, and its last entry takes a tap.
    await page.setViewportSize({ width: 667, height: 375 });
    await page.locator(`[data-row="${third}"]`).getByTestId("activity-more").tap();
    expect(await page.locator(".olf-activity .float-menu").evaluate((el) => innerHeight - el.getBoundingClientRect().bottom)).toBeGreaterThan(0);
    expect(await page.locator(".olf-activity .float-menu").evaluate((el) => ((el.scrollTop = 999), el.scrollTop))).toBeGreaterThan(0);
    await page.getByTestId("activity-delete").tap();
    await expect(page.getByTestId("activity-delete")).toHaveText("Delete for good");
    // The button of a message is 44 px high under a finger, and its menu starts below it. On a note's own page the messages are in no list.
    await visit(page, world, `/${world.tide.slug}/direct/thread/${third}`);
    const said = page.getByTestId("thread-message").last();
    await said.getByTestId("message-more").tap();
    expect(await menuFaults(said)).toEqual([]);
    expect(world.errors).toEqual([]);
  });

  test("at 320 px nothing scrolls to the side, in both themes", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const world = await boot(page);
    await note(page, world.tide, "A long note about the lamp that is warm and the coat that is dark and the sea", { agent: false });
    await visit(page, world, grid(world.tide));
    await expect(page.getByTestId("activity-row")).toHaveCount(1);
    for (const theme of ["", "graphite"]) {
      await page.evaluate((one) => (one ? document.documentElement.setAttribute("data-theme", one) : document.documentElement.removeAttribute("data-theme")), theme);
      // Without the picture behind the glass: it is larger than its box, which cuts it.
      expect(await panel(page).evaluate((el) => [...el.querySelectorAll("*:not(.olf-activity-glow img)")].filter((one) => one.getBoundingClientRect().right > innerWidth + 0.5).length)).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
  });

  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  // Found when the director view came on by default (2026-12-23, before release): a new user's first page of
  // Shows was an empty Activity over the whole phone, and on New show the open panel covered Next.
  test("with no notes it waits to be opened, and it never opens over New show", async ({ page }) => {
    const world = await boot(page, { shows: false });
    const read = page.waitForResponse((res) => res.url().includes("/olf/activity"));
    await visit(page, world, "");
    await read;
    await expect(page.getByTestId("composer-text")).toBeVisible(); // with no show, Shows is the start page
    await expect(panel(page)).toHaveCount(0);
    // The button is beside the project, not below it (seen on 2026-12-23, before release).
    const [project, activity] = [(await page.locator(".top-open").boundingBox())!, (await button(page).boundingBox())!];
    expect(Math.abs(project.y + project.height / 2 - activity.y - activity.height / 2)).toBeLessThan(3);
    // The bar does not cut the menu of the projects.
    await page.getByTestId("project-switch").tap();
    await expect(page.getByRole("menuitem", { name: "New project" })).toBeInViewport({ ratio: 1 });
    await page.getByTestId("project-switch").tap();
    await button(page).tap();
    await expect(panel(page)).toContainText("No threads yet");
    await page.getByRole("button", { name: "Close Activity" }).tap();
    await page.getByTestId("composer-text").tap();
    await expect(page.getByTestId("composer-text")).toBeFocused();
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
    await expect(page.getByTestId("direct-grid")).toBeVisible(); // the page takes a tap now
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
      const [name, tools, meta] = [box(".top-crumb"), box(".top-actions"), box(".top-meta")];
      return { name: name.width, tabs: name.right <= tools.left, meta: tools.right <= meta.left || tools.top >= meta.bottom || meta.top >= tools.bottom, wide: document.documentElement.scrollWidth - innerWidth };
    });
    expect(at.name).toBeGreaterThan(60);
    expect(at).toMatchObject({ tabs: true, meta: true, wide: 0 });
  });
}
