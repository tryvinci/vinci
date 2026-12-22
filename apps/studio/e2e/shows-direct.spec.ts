import { type Page, type Request, type Route, expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Shows director review view (COREPRODUC-850), behind the `vinci-shows-direct-v1` flag: the episode
 * grid, one shot with its takes and the Approve guards, the full cut in the one viewer, Back and
 * reload, keyboard, narrow and touch. Lamp Oil E01 (12 shots, 10 clips) and Tidewatch E02 (3 shots,
 * no cut) are the release checks of docs/VINCI_SHOWS_DIRECTOR_PLAN.md. No paid model runs: the
 * daemon is in demo mode, so a render is a $0 mock take.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const OLF = path.resolve(__dirname, "../../../packages/olf");
const TIDEWATCH = path.join(OLF, "conformance/tidewatch");
const LAMP_OIL = path.join(OLF, "samples/lamp-oil");
// The Lamp Oil media are not in the repository (media.json lists them in Vinci's public bucket). A run
// downloads each file once into this cache and checks its SHA-256.
const CACHE = process.env.LAMP_OIL_MEDIA || path.join(os.homedir(), ".cache", "vinci-studio-e2e", "lamp-oil");

/** The 12 shots of Lamp Oil E01 in episode order; Scene 2 (sh08, sh09) is not in the cut. */
const E01 = [
  ...["sh010", "sh020", "sh030", "sh040", "sh050", "sh060", "sh070"].map((id) => `e01/s01/${id}`),
  "e01/s02/sh010",
  "e01/s02/sh020",
  ...["sh010", "sh050", "sh090"].map((id) => `e01/s03/${id}`),
];
/** The saved cut of Lamp Oil E01: each clip occurrence in play order (episode.yaml). */
const CUT = E01.filter((id) => !id.includes("/s02/"));

/** The URL key of a show folder: FNV-1a of the path, as `showKey` in lib/shows.ts. */
function showKey(dir: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < dir.length; i += 1) hash = Math.imul(hash ^ dir.charCodeAt(i), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

/** Copy the Lamp Oil sample with its media (from the cache, else downloaded once) into `dest`. */
async function lampOil(dest: string): Promise<void> {
  rmSync(dest, { recursive: true, force: true });
  cpSync(LAMP_OIL, dest, { recursive: true });
  const media = JSON.parse(readFileSync(path.join(LAMP_OIL, "media.json"), "utf8")) as Record<string, { sha256: string; url: string }>;
  mkdirSync(CACHE, { recursive: true });
  for (const [rel, row] of Object.entries(media)) {
    const cached = path.join(CACHE, row.sha256);
    if (!existsSync(cached)) {
      const bytes = Buffer.from(await (await fetch(row.url)).arrayBuffer());
      if (createHash("sha256").update(bytes).digest("hex") !== row.sha256) throw new Error(`${rel}: the download does not match media.json`);
      writeFileSync(cached, bytes);
    }
    mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    copyFileSync(cached, path.join(dest, rel));
  }
}

/**
 * Open the Studio with the onboarding and the Shows guide done, the flag as asked, and the console
 * watched. Returns the console errors and the sample folder (Tidewatch, reset to the pristine copy).
 */
async function boot(page: Page, flag = true): Promise<{ errors: string[]; tidewatch: string }> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  await page.addInitScript((on) => {
    localStorage.setItem("vinci-onboard-v1", "done");
    localStorage.setItem("vinci-shows-guide-v1", "done");
    if (on) localStorage.setItem("vinci-shows-direct-v1", "1");
    else localStorage.removeItem("vinci-shows-direct-v1");
  }, flag);
  await page.goto("/");
  // Flaky before (3 failures in 5 runs, 2026-12-22): Next.js writes its own URL back while it starts (about
  // 150 ms in dev), so a link opened in that time was lost. The project in the URL says that the boot is done.
  await expect(page).toHaveURL(/[?&]project=/);
  const tidewatch = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
  rmSync(tidewatch, { recursive: true, force: true });
  cpSync(TIDEWATCH, tidewatch, { recursive: true });
  return { errors, tidewatch };
}

/** A Lamp Oil copy next to the sample, in the daemon's shows folder, and its URL slug. */
async function lampOilShow(tidewatch: string, name = "lamp-oil-direct"): Promise<{ dir: string; slug: string }> {
  const dir = path.join(path.dirname(tidewatch), name);
  await lampOil(dir);
  return { dir, slug: `lamp-oil-${showKey(dir)}` };
}

/** Requests of one method to one OLF route, counted from now. */
function count(page: Page, method: string, route: string): () => number {
  const seen: Request[] = [];
  page.on("request", (req) => {
    if (req.method() === method && new URL(req.url()).pathname === `/vinci-api/olf${route}`) seen.push(req);
  });
  return () => seen.length;
}

/** Requests of one method whose URL contains `part`, counted from now. */
function seen(page: Page, method: string, part: string): () => number {
  let n = 0;
  page.on("request", (req) => {
    if (req.method() === method && decodeURIComponent(req.url()).includes(part)) n += 1;
  });
  return () => n;
}

/** Call one of the agent tools as an agent does (`POST /mcp`): its JSON. Fails on a refused call. */
async function agent(page: Page, tool: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const params = { name: `vinci.olf_${tool}`, arguments: args };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
  return JSON.parse(result.content[0].text);
}
const BOX = { kind: "box", x: 0.25, y: 0.25, w: 0.5, h: 0.5, label: "The coat has <b>no</b> hood" };
const ARROW = { kind: "arrow", x: 0.9, y: 0.9, x2: 0.6, y2: 0.5, label: "The door is open here" };

/** The viewer's playhead in seconds (`data-time`: the clock text only counts tenths). */
const playhead = async (page: Page) => Number(await page.getByTestId("cut-time").getAttribute("data-time"));

/**
 * A press on the video track that ends outside it, then a hover with no button down: the playhead
 * must not follow the mouse (review round 2 of #894). Returns how far the playhead moved.
 */
async function strayHover(page: Page): Promise<number> {
  const lane = (await page.locator(".olf-lane-video").boundingBox())!;
  const before = await playhead(page);
  await page.mouse.move(lane.x + lane.width * 0.5, lane.y + lane.height / 2);
  await page.mouse.down();
  await page.mouse.move(lane.x + lane.width * 0.5 + 2, lane.y + lane.height + 120, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(lane.x + lane.width * 0.9, lane.y + lane.height / 2, { steps: 6 });
  return Math.abs((await playhead(page)) - before);
}

/**
 * A touch drag along the video track, from a clip: the playhead follows every move (review round 3 of
 * #894: the clip's own touch capture ended the scrub after the first move). Returns the playheads.
 */
async function touchScrub(page: Page): Promise<number[]> {
  const lane = (await page.locator(".olf-lane-video").boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const y = lane.y + lane.height / 2;
  const seen: number[] = [];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: lane.x + 6, y }] });
  for (let i = 1; i <= 5; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: lane.x + 6 + (i * (lane.width - 12)) / 5, y }] });
    await page.waitForTimeout(60);
    seen.push(await playhead(page));
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  return seen;
}

/** No sideways scroll: neither the page nor the Shows stage (it scrolls by itself) is wider than the window. */
async function noSideways(page: Page, width: number) {
  const wide = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector(".shows-main")?.scrollWidth || 0));
  expect(wide).toBeLessThanOrEqual(width);
}

const cards = (page: Page) => page.getByTestId("direct-card");
const card = (page: Page, id: string) => page.locator(`[data-testid="direct-card"][data-shot="${id}"]`);

/** Wait until the viewer shows a frame (a video with data, or a decoded still), so a picture is not blank. */
async function framed(page: Page) {
  await expect
    .poll(() =>
      page.locator(".olf-player-pic .olf-cut-layer").first().evaluate((el) => (el instanceof HTMLVideoElement ? el.readyState >= 2 : (el as HTMLImageElement).naturalWidth > 0)),
    )
    .toBe(true);
}

test.describe("Shows director view (COREPRODUC-850)", () => {
  test("flag off: a direct link opens the episode's Storyboard", async ({ page }) => {
    const { errors, tidewatch } = await boot(page, false);
    await page.goto(`/#shows/tidewatch-${showKey(tidewatch)}/direct/e02`);
    await expect(page.getByTestId("shows-storyboard")).toBeVisible();
    await expect(page).toHaveURL(/#shows\/tidewatch-[0-9a-f]{8}\/storyboard\/e02$/);
    await expect(page.getByTestId("direct-page")).toHaveCount(0);
    await expect(page.getByTestId("shows-section-direct")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "direct_flag_off.png") });
    expect(errors).toEqual([]);
  });

  test("Lamp Oil E01: the episode at a glance, keyboard, Back, Forward and reload", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch);
    const cutEdits = count(page, "PATCH", "/cut");
    // `direct` alone opens the first episode, and that place replaces the link (no extra Back step).
    await page.goto(`/#shows/${slug}/direct`);
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/direct/e01$`));
    await expect(cards(page)).toHaveCount(12);
    expect(await cards(page).evaluateAll((rows) => rows.map((row) => row.getAttribute("data-shot")))).toEqual(E01);
    await expect(page.getByTestId("direct-summary")).toHaveText("12 shots · 10 in the cut · 2 to decide");
    await expect(page.getByTestId("shows-nav")).toHaveCount(0); // the editor sidebar is hidden
    await expect(page.getByTestId("shows-guide-open")).toHaveCount(0); // and so is the guide
    await expect(page.locator(".top-crumb")).toContainText("E01 · Direct");
    // Every open decision is on the grid: both Scene 2 stills wait, outside the cut.
    for (const id of E01) {
      const scene2 = id.includes("/s02/");
      await expect(card(page, id).getByTestId("direct-state")).toHaveText(scene2 ? "Unapproved take" : "Approved");
      await expect(card(page, id).getByTestId("direct-not-in-cut")).toHaveCount(scene2 ? 1 : 0);
    }
    await page.screenshot({ path: path.join(shots, "direct_grid_1440.png") });

    // Keyboard only: arrows move the focus over the grid, Enter opens the shot.
    await card(page, E01[0]).focus();
    await page.keyboard.press("ArrowRight");
    await expect(card(page, E01[1])).toBeFocused();
    const cols = await cards(page).evaluateAll((rows) => rows.filter((row) => (row as HTMLElement).offsetTop === (rows[0] as HTMLElement).offsetTop).length);
    await page.keyboard.press("ArrowDown");
    await expect(card(page, E01[1 + cols])).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowRight");
    await expect(card(page, E01[2])).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[2]}$`));
    const picture = page.getByTestId("player-picture");
    await expect(picture).toBeFocused(); // the viewer takes the focus, so Space plays at once
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("cut-time")).toHaveText(/^0:01\.0 \//);
    await expect(page.getByTestId("cut-frame")).toHaveText("frame 25");
    await page.keyboard.press("ArrowLeft"); // one frame back: 1 s − 1/24 s (the tenths clock still says 0:01.0)
    await expect(page.getByTestId("cut-frame")).toHaveText("frame 24");
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-time", "0.958");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    // Enter on an approved, chosen take writes nothing; such a take has no Approve button ("Approved" once, in the header).
    const takeWrites = count(page, "PATCH", "/take");
    await picture.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("direct-approve")).toHaveCount(0);
    expect(takeWrites()).toBe(0);
    // Escape goes back to the grid, with the focus on the shot's card.
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    await expect(card(page, E01[2])).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`direct/${E01[2]}$`));
    // Enter on Next shot: the next shot's Next button keeps the focus, so a second Enter moves on again
    // and approves nothing (review round 2 of #894: the focus went to the viewer, and Enter approved).
    const stepWrites = count(page, "PATCH", "/take");
    await page.getByTestId("direct-next").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[3]}$`));
    await expect(page.getByTestId("direct-next")).toBeFocused();
    await page.waitForTimeout(500);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[4]}$`));
    await expect(page.getByTestId("direct-next")).toBeFocused();
    expect(stepWrites()).toBe(0);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`direct/${E01[3]}$`));

    // Each move is a history entry: Back to the shot, Back to the grid (the shot keeps the focus).
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`direct/${E01[2]}$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    await expect(card(page, E01[2])).toBeFocused();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`direct/${E01[2]}$`));
    await page.reload();
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", E01[2]);

    // Open editor goes to the same shot in the editor; the editor's sections lead back.
    await page.getByTestId("direct-editor").click();
    await expect(page.getByTestId("shot-page")).toBeVisible();
    await page.getByTestId("shot-back").click();
    await page.getByTestId("shows-section-direct").click();
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    await expect(page.locator(".olf-direct h1")).toBeFocused(); // no card to return to: the heading has the focus
    await expect(page.getByTestId("shows-tab-direct")).toHaveClass(/\bon\b/); // the sections are in the top bar
    // A shot the show does not have: the editor's notice, and the episode's Direct grid.
    await page.goto(`/#shows/${slug}/direct/e01/s01/sh999`);
    await expect(page.getByTestId("shows-notice")).toContainText("That place is not in this show");
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    await expect(cards(page)).toHaveCount(12);
    // At the episode's end Next is off: Previous keeps the focus, so Enter again never approves the last shot
    // (review round 3 of #894: the focus fell to the viewer, and Enter approved).
    await page.goto(`/#shows/${slug}/direct/${E01[10]}`);
    await page.getByTestId("direct-next").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[11]}$`));
    await expect(page.getByTestId("direct-prev")).toBeFocused();
    await page.waitForTimeout(500);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[10]}$`));
    expect(stepWrites()).toBe(0);
    expect(cutEdits()).toBe(0); // the view never changes the cut
    expect(errors).toEqual([]);
  });

  test("Lamp Oil E01 full cut: clip occurrences in order, Space, arrows, reload", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch);
    const cutEdits = count(page, "PATCH", "/cut");
    await page.goto(`/#shows/${slug}/direct/e01`);
    await page.getByTestId("direct-play-cut").click();
    await expect(page).toHaveURL(new RegExp(`direct/e01/cut$`));
    const clips = page.getByTestId("cut-clip");
    await expect(clips).toHaveCount(10);
    expect(await clips.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-shot")))).toEqual(CUT);
    await expect(page.getByTestId("cut-dialogue")).toHaveCount(4); // four clips play separate dialogue
    await expect(page.getByTestId("cut-time")).toHaveText("0:00.0 / 0:45.0");
    await expect(page.getByTestId("player-picture")).toBeFocused();
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await expect(page.getByTestId("cut-time")).not.toHaveText(/^0:00\.0 /, { timeout: 10_000 });
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("cut-time")).toHaveText("0:02.0 / 0:45.0");
    await page.keyboard.press("End");
    await expect(page.getByTestId("cut-time")).toHaveText("0:45.0 / 0:45.0");
    // A click on a clip goes to its start: the 8th occurrence (Scene 3's first shot) starts at 23 s.
    await clips.nth(7).click();
    await expect(page.getByTestId("cut-time")).toHaveText("0:23.0 / 0:45.0");
    await expect(clips.nth(7)).toHaveClass(/\bon\b/);
    // A drag on the ruler scrubs: the playhead follows the pointer (to 10 % of the cut, then to 30 %).
    const ruler = (await page.getByTestId("cut-ruler").boundingBox())!;
    await page.mouse.move(ruler.x + ruler.width * 0.1, ruler.y + ruler.height / 2);
    await page.mouse.down();
    await expect.poll(() => playhead(page)).toBeCloseTo(4.5, 0);
    await page.mouse.move(ruler.x + ruler.width * 0.3, ruler.y + ruler.height / 2, { steps: 6 });
    await expect.poll(() => playhead(page)).toBeCloseTo(13.5, 0);
    await page.mouse.up();
    await expect(page.getByTestId("player-picture")).toBeFocused(); // the keys go on working after a scrub
    expect(await strayHover(page)).toBeLessThan(0.05);
    await expect(page.getByTestId("player-picture")).toBeFocused(); // a press on the video track keeps it too
    await clips.nth(7).click();
    await expect(page.getByTestId("cut-time")).toHaveText("0:23.0 / 0:45.0");
    await framed(page);
    await page.screenshot({ path: path.join(shots, "direct_cut_1440.png") });
    // A Space on a button presses the button, not the viewer twice.
    await page.getByTestId("cut-play").focus();
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await page.getByTestId("cut-play").click();
    await page.reload();
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
    await expect(page.getByTestId("cut-clip")).toHaveCount(10);
    await page.getByTestId("direct-back").click();
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    // The Cut editor shares the viewer: a stray hover after a press that ended outside does not scrub there either.
    await page.goto(`/#shows/${slug}/cut/e01`);
    await expect(page.getByTestId("cut-clip")).toHaveCount(10);
    expect(await strayHover(page)).toBeLessThan(0.05);
    await expect(page.getByTestId("player-picture")).toBeFocused();
    expect(cutEdits()).toBe(0);
    expect(errors).toEqual([]);
  });

  test("approve a take: Enter, repeat presses, a failed write, Approved · cut unchanged", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch);
    // A second video take of Shot 01 ($0 mock in demo mode): the cut still plays v1.
    const made = await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    expect((await made.json()).takes).toEqual([`${E01[0]}/v2`]);
    await page.goto(`/#shows/${slug}/direct/e01`);
    // The time rule: v1 has no approval time in this browser, so the newer v2 reopens the shot.
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Unapproved take");
    await expect(page.getByTestId("direct-summary")).toHaveText("12 shots · 10 in the cut · 3 to decide");
    // Enter twice from the grid (or a held Enter) opens the shot and approves nothing: the take was never seen.
    const takeWrites = count(page, "PATCH", "/take");
    const selects = count(page, "PATCH", "/select");
    await card(page, E01[0]).focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[0]}$`));
    await page.keyboard.press("Escape");
    await card(page, E01[0]).focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter"); // the key repeats
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/${E01[0]}$`));
    await page.waitForTimeout(800);
    expect([takeWrites(), selects()]).toEqual([0, 0]);
    await expect(page.getByTestId("direct-take")).toHaveCount(2);
    await expect(page.getByTestId("direct-take").first()).toHaveAttribute("aria-selected", "true"); // the newest, v2
    const approve = page.getByTestId("direct-approve");
    await expect(approve).toHaveText("Approve Shot 01");
    // The take strip sits between the controls and the timeline, so it is on screen with Approve.
    const [controls, strip, timeline] = await Promise.all(["cut-play", "direct-takes", "cut-timeline"].map(async (id) => (await page.getByTestId(id).boundingBox())!.y));
    expect(controls < strip && strip < timeline && strip < 900).toBe(true);
    // Each take shows its own frame: v2 and v1 are two videos.
    expect(await page.getByTestId("direct-take").evaluateAll((rows) => rows.map((row) => row.querySelector("video")?.getAttribute("src")?.match(/v\d\.mp4/)?.[0]))).toEqual(["v2.mp4", "v1.mp4"]);
    // The strip keeps the focus: the arrows move it from take to take, and a click leaves it on the take
    // (review round 2 of #894: the viewer was rebuilt for each take, and the focus fell to the page).
    const takes = page.getByTestId("direct-take");
    await page.getByTestId("cut-play").click();
    await expect.poll(() => playhead(page)).toBeGreaterThan(0.2);
    await takes.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(takes.nth(1)).toBeFocused();
    await expect(takes.nth(1)).toHaveAttribute("aria-selected", "true");
    // The new take starts at its first frame, paused.
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-time", "0.000");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    await page.keyboard.press("ArrowLeft");
    await expect(takes.first()).toBeFocused();
    await takes.nth(1).click();
    await expect(takes.nth(1)).toBeFocused();
    await takes.first().click();
    await expect(takes.first()).toBeFocused();
    expect([takeWrites(), selects()]).toEqual([0, 0]);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "direct_shot_1440.png") });

    // The choice is written first. When it fails, nothing is approved (review of #894: the approval was
    // written first, so the shot said "Approved" while it still used the old take).
    const diskFull = (route: Route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) });
    await page.route("**/vinci-api/olf/select", diskFull, { times: 1 });
    await approve.click();
    await expect(page.getByTestId("direct-alert")).toHaveText("Could not approve v2 · s01/sh010: disk full");
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
    await expect(approve).toBeEnabled();
    expect([takeWrites(), selects()]).toEqual([0, 1]);
    await page.getByTestId("direct-alert-dismiss").click();

    // A failed write says why and reloads the show, and the button works again.
    await page.route("**/vinci-api/olf/take", diskFull, { times: 1 });
    const reloaded = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/project");
    const slot = async () => (await page.getByTestId("direct-decide").boundingBox())!.height;
    const lane = async () => (await page.getByTestId("cut-timeline").boundingBox())!.y;
    const [slotBefore, laneBefore] = [await slot(), await lane()];
    await approve.click();
    // The alert sits in the decision slot, not in a toast over the header (review round 3 of #894).
    await expect(page.getByTestId("direct-alert")).toHaveText("Could not approve v2 · s01/sh010: disk full");
    await expect(page.getByTestId("direct-alert")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("shows-notice")).toHaveCount(0);
    expect([await slot(), await lane()]).toEqual([slotBefore, laneBefore]); // one line: the slot does not grow
    await reloaded;
    await expect(approve).toBeEnabled();
    await expect(approve).toHaveText("Approve Shot 01");
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take"); // chosen, but not approved
    await expect(approve).toBeFocused(); // the pressed button keeps the focus
    await page.waitForTimeout(8000);
    await expect(page.getByTestId("direct-alert")).toContainText("disk full"); // until Dismiss
    await page.getByTestId("direct-alert-dismiss").click();
    await expect(page.getByTestId("direct-alert")).toHaveText("");
    await expect(approve).toBeFocused(); // Dismiss gives the focus back, never to the page body
    expect([takeWrites(), selects()]).toEqual([1, 2]);

    // Repeat presses while the write runs send one write.
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/vinci-api/olf/take", async (route) => {
      await held;
      await route.continue();
    }, { times: 1 });
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await expect(approve).toHaveText("Approving…");
    await expect(approve).toBeDisabled();
    expect(await approve.evaluate((button) => getComputedStyle(button).cursor)).toBe("not-allowed"); // looks off too
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    expect(takeWrites()).toBe(2);
    // The reload after the writes is held: a press in that window still writes nothing. A newer load
    // replaces that reload, and the button waits for the newer one too (last review of #894).
    const holds: (() => void)[] = [];
    await page.route("**/vinci-api/olf/project?*", async (route) => {
      if (holds.length < 2) await new Promise<void>((done) => holds.push(done)); // `times` would let the second go early
      await route.continue();
    });
    const written = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/take");
    release();
    await written;
    await expect(approve).toHaveText("Approving…");
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await approve.click({ force: true }); // aria-disabled: Playwright would wait for it to be enabled
    await expect.poll(() => holds.length).toBe(1);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect.poll(() => holds.length).toBe(2);
    const replaced = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/project");
    holds[0]();
    await replaced;
    await page.waitForTimeout(300);
    await expect(approve).toHaveText("Approving…");
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    holds[1]();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved · cut unchanged");
    await expect(approve).toHaveCount(0); // approved and chosen: nothing to press
    // The slot says so in place of the button, and keeps its height: the timeline does not move.
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    expect([await slot(), await lane()]).toEqual([slotBefore, laneBefore]);
    await expect(page.getByTestId("player-picture")).toBeFocused();
    expect([takeWrites(), selects()]).toEqual([2, 2]);
    // The cut still plays v1: the view says so (the card says the same) and never rebuilds the cut.
    expect(readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8")).toContain(`- { take: ${E01[0]}/v1 }`);
    expect(readFileSync(path.join(dir, `takes/${E01[0]}/v2.yaml`), "utf8")).toMatch(/status: approved/);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "direct_approved_cut_unchanged.png") });
    // Enter on the approved take never sets it back to draft (the editor's toggle would).
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    expect(takeWrites()).toBe(2);
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved · cut unchanged");
    await expect(card(page, E01[0])).toHaveAttribute("aria-label", "Shot 01 · Approved · cut unchanged");
    // The older approved take is not chosen: it offers Use v1. Chosen again, the cut plays the take in use.
    await card(page, E01[0]).click();
    await page.getByTestId("direct-take").nth(1).click();
    await expect(approve).toHaveText("Use v1");
    await approve.click();
    await expect(approve).toHaveCount(0);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    expect([takeWrites(), selects()]).toEqual([2, 3]);
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved");

    // One approval per shot: while v3 is approved, Use v2 waits and writes nothing.
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    await page.reload();
    await card(page, E01[0]).click();
    await expect(approve).toHaveText("Approve Shot 01"); // v3, the newest
    let free = () => {};
    const slow = new Promise<void>((done) => (free = done));
    await page.route("**/vinci-api/olf/take", async (route) => {
      await slow;
      await route.continue();
    }, { times: 1 });
    await approve.click();
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v2"]`).click();
    await expect(approve).toHaveText("Approving…");
    await approve.click({ force: true });
    free();
    await expect(approve).toHaveText("Use v2");
    expect([takeWrites(), selects()]).toEqual([3, 4]);
    // The time rule (review round 4 of #894): a draft rendered after the approval reopens the shot.
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    await page.reload();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
    await expect(approve).toHaveText("Approve Shot 01"); // v4, the newest
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Unapproved take");
    await expect(page.getByTestId("direct-summary")).toContainText("3 to decide");
    // A draft that was there at the decision is only a note: Use v2 passes over v4. The cut still plays v1, so
    // the note says "cut unchanged" too, and the card names the chosen take.
    await card(page, E01[0]).click();
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v2"]`).click();
    await expect(approve).toHaveText("Use v2");
    await approve.click();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved v2 · v4 newer · cut unchanged");
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved v2 · v4 newer · cut unchanged");
    await expect(card(page, E01[0]).locator(".olf-card-meta")).toHaveText(`${E01[0].slice(4)} · v2`);
    await expect(page.getByTestId("direct-summary")).toContainText("2 to decide");

    // The write lands but the reload after it fails: the slot says so and offers Try again (review round 4 of #894).
    await card(page, E01[0]).click();
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v4"]`).click();
    const [slotNow, laneNow] = [await slot(), await lane()];
    await page.route("**/vinci-api/olf/project?*", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "daemon busy" }) }), { times: 1 });
    await approve.click();
    await expect(page.getByTestId("direct-alert")).toHaveText("Approved v4, but the show did not reload: daemon busy");
    await expect(page.getByTestId("direct-reload")).toBeFocused();
    await expect(approve).toHaveCount(0); // the page is old: Try again, not a second write
    expect([await slot(), await lane()]).toEqual([slotNow, laneNow]);
    await page.getByTestId("direct-reload").click();
    await expect(page.getByTestId("direct-alert")).toHaveText("");
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved · cut unchanged");
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v4");
    expect(errors.filter((line) => !/status of 50[03]/.test(line))).toEqual([]);
  });

  test("Tidewatch E02: three shots, no cut, missing media and a way back", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    // A keyframe of sh015 ($0 mock), then its file goes away: the card and the viewer say so.
    await page.request.post("/vinci-api/olf/render", { data: { path: tidewatch, shot: "e02/s03/sh015", kind: "keyframe" } });
    rmSync(path.join(tidewatch, "takes/e02/s03/sh015/kf1.png"));
    const cutEdits = count(page, "PATCH", "/cut");
    const lostFile = seen(page, "GET", "sh015/kf1.png");
    await page.goto(`/#shows/tidewatch-${showKey(tidewatch)}/direct/e02`);
    await expect(cards(page)).toHaveCount(3);
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · 0 in the cut · 3 to decide");
    await expect(page.getByTestId("direct-not-in-cut")).toHaveCount(0); // an empty cut leaves no shot out
    await expect(card(page, "e02/s03/sh014").getByTestId("direct-state")).toHaveText("No takes");
    await expect(card(page, "e02/s03/sh015").getByTestId("direct-state")).toHaveText("Missing media");
    await expect(page.getByTestId("shows-banner")).toBeVisible(); // the engine's error for the lost file
    await page.screenshot({ path: path.join(shots, "direct_grid_missing.png") });

    // No cut: the shots in order, each with Open shot. Nothing builds a cut.
    await page.getByTestId("direct-play-cut").click();
    await expect(page.getByTestId("direct-cut-empty")).toBeVisible();
    await expect(page.getByTestId("direct-open-shot")).toHaveCount(3);
    await page.screenshot({ path: path.join(shots, "direct_cut_empty.png") });
    expect(cutEdits()).toBe(0);
    await page.getByTestId("direct-open-shot").nth(1).click();
    await expect(page).toHaveURL(/direct\/e02\/s03\/sh015$/);
    // A take with no file has no Approve: there is nothing to approve (R4).
    await expect(page.getByTestId("direct-approve")).toHaveCount(0);
    await expect(page.getByTestId("player-flag")).toContainText("missing media");
    // The viewer never asks for a missing file: it says so, with no Try again.
    await expect(page.getByTestId("player-missing")).toHaveText("No file for kf1");
    await expect(page.getByTestId("player-retry")).toHaveCount(0);
    expect(lostFile()).toBe(0);
    await page.screenshot({ path: path.join(shots, "direct_shot_missing.png") });
    // The recovery action opens the shot in the editor; Back returns to the review.
    await page.getByTestId("player-recover").click();
    await expect(page.getByTestId("shot-page")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e02/s03/sh015");
    const lostAgain = seen(page, "GET", "sh015/kf1.png"); // the editor's shot page asks for it; the director view never does
    // A shot with no take offers the editor.
    await page.getByTestId("direct-prev").click();
    await expect(page.getByTestId("direct-shot-empty")).toBeVisible();
    await expect(page.getByTestId("direct-next")).toBeFocused(); // the first shot: Previous is off, so Next keeps the focus

    // The cut does not load: the page says so in place and offers Try again (the grid says so too).
    let failing = true;
    await page.route("**/vinci-api/olf/cut?*", (route) =>
      failing ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "boom" }) }) : route.continue(),
    );
    await page.goto(`/#shows/tidewatch-${showKey(tidewatch)}/direct/e02/cut`);
    await page.reload(); // a fresh load of the page, so the cut is asked for again
    await expect(page.getByTestId("direct-cut-error")).toContainText("Could not load the cut: boom");
    await page.getByTestId("direct-back").click();
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · the cut did not load · 3 to decide");
    await page.getByTestId("direct-play-cut").click();
    failing = false;
    await page.getByTestId("direct-cut-retry").click();
    await expect(page.getByTestId("direct-cut-empty")).toBeVisible();
    expect(cutEdits()).toBe(0);
    expect(lostAgain()).toBe(0);
    expect(errors.filter((line) => !/status of 500|404/.test(line))).toEqual([]); // 404: the editor's request for the lost file
  });

  test("agent marks (COREPRODUC-886): live on the grid, the shot and the cut; hide; another take", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-marks-${Date.now()}`); // notes stay with a folder
    const writes = count(page, "PATCH", "/take");
    await page.goto(`/#shows/${slug}/direct/e01`);
    await expect(cards(page)).toHaveCount(12);
    await expect(page.getByTestId("direct-notes")).toHaveCount(0);

    // The agent marks a frame while the page is open: the card says so with no reload.
    const first = await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, marks: [BOX, ARROW], text: "Two things to check here.", agent: "Claude" });
    await expect(card(page, E01[0]).getByTestId("direct-notes")).toHaveText("1 agent note");
    await expect(page.getByTestId("direct-notes")).toHaveCount(1);
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved"); // a mark changes no state
    await page.screenshot({ path: path.join(shots, "marks_grid.png") });

    // The shot: the words beside the viewer, and no marks on another frame.
    await card(page, E01[0]).click();
    const note = page.getByTestId("agent-note");
    await expect(note).toHaveCount(1);
    await expect(note).toContainText("Claude");
    await expect(note).toContainText("v1 · 0:01.0");
    await expect(note).toContainText("The coat has <b>no</b> hood"); // text, never HTML
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await note.getByTestId("agent-note-mark").nth(1).click();
    await expect.poll(() => playhead(page)).toBeCloseTo(1, 2);
    await expect(page.getByTestId("agent-mark")).toHaveText(["1", "2"]);
    await expect(page.getByTestId("agent-mark-label")).toHaveText("The door is open here");
    await framed(page);
    // Paused, the picture is the frame at the playhead, also after one frame step (COREPRODUC-886).
    const second = () => page.locator(".olf-player-pic video.olf-cut-layer").evaluate((el) => (el as HTMLVideoElement).currentTime);
    await expect.poll(second).toBeCloseTo(1, 2);
    await page.screenshot({ path: path.join(shots, "marks_shot.png") });
    // Each frame step shows its own frame (review of the marks: 40 % of the steps showed the frame before). This
    // 24 fps take reads the frame's own time, because the video's clock said the right second over a wrong picture.
    const frameNo = () => page.locator(".olf-player-pic video.olf-cut-layer").evaluate((el) => {
      const now = new VideoFrame(el as HTMLVideoElement);
      const at = Math.round((now.timestamp / 1e6) * 24) + 1;
      now.close();
      return at;
    });
    for (let n = 26; n <= 37; n += 1) {
      await page.getByTestId("player-forward").click();
      await expect(page.getByTestId("cut-frame")).toHaveText(`frame ${n}`);
      await expect.poll(frameNo).toBe(n);
    }
    await page.getByTestId("player-picture").press("End");
    await expect(page.getByTestId("cut-frame")).toHaveText("frame 120");
    await expect.poll(frameNo).toBe(120); // the file goes on after the clip's Out
    await note.getByTestId("agent-note-mark").nth(1).click();
    await expect(page.getByTestId("agent-mark-label")).toHaveText("The door is open here");
    // Each mark is on its place in the picture, not in the box around it (this take is wider than 16:9).
    const picture = await page.locator(".olf-player-pic video.olf-cut-layer").evaluate((el) => {
      const [box, video] = [el.getBoundingClientRect(), el as HTMLVideoElement];
      const height = (box.width * video.videoHeight) / video.videoWidth;
      return { x: box.x, y: box.y + (box.height - height) / 2, width: box.width, height };
    });
    const tag = (await page.getByTestId("agent-mark").first().boundingBox())!;
    expect(Math.abs(tag.x + tag.width / 2 - (picture.x + picture.width * 0.25))).toBeLessThan(3);
    expect(Math.abs(tag.y + tag.height / 2 - (picture.y + picture.height * 0.25))).toBeLessThan(3);
    // A press on a number shows its label and does not play; a press on the picture still plays.
    await page.getByTestId("agent-mark").first().click();
    await expect(page.getByTestId("agent-mark-label")).toHaveText("The coat has <b>no</b> hood");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    await page.getByTestId("player-forward").click(); // the next frame has no marks
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await expect.poll(second).toBeCloseTo(1 + 1 / 24, 2);
    await page.getByTestId("player-back").click();
    await expect(page.getByTestId("agent-marks")).toHaveCount(1);

    // A number that goes away with the focus (the next frame has no marks) gives it to the viewer.
    await page.getByTestId("agent-mark").first().focus();
    await page.getByTestId("player-forward").dispatchEvent("click");
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await expect(page.getByTestId("player-picture")).toBeFocused();

    // Hide marks clears the picture, keeps the words and stays after a reload; a press on a mark shows them again.
    await note.getByTestId("agent-note-hide").click();
    await expect(note.getByTestId("agent-note-hide")).toHaveText("Show marks");
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await page.reload();
    await expect(note.getByTestId("agent-note-hide")).toHaveText("Show marks");
    await note.getByTestId("agent-note-mark").first().click();
    await expect(note.getByTestId("agent-note-hide")).toHaveText("Hide marks");
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", first.id);

    // The agent corrects its note: the new marks take the place of the old ones.
    const fixed = await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, marks: [ARROW], replaces: first.id });
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", fixed.id);
    await expect(page.getByTestId("agent-mark")).toHaveText(["1"]);

    // The agent renders a new take and marks it: the page loads the show again by itself, and a mark opens that
    // take at its frame. A range shows its marks from its start to its end.
    await page.goto(`/#shows/${slug}/direct/${E01[1]}`);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    await expect(page.getByTestId("direct-take")).toHaveCount(0); // one take: no strip
    const [v3] = (await agent(page, "render", { path: dir, shot: E01[1], kind: "video" })).takes;
    await agent(page, "annotate", { path: dir, shot: E01[1], time: 0.5, end: 1.5, marks: [BOX] });
    await expect(note).toContainText("v3 · 0:00.5–0:01.5");
    await note.getByTestId("agent-note-mark").click();
    await expect(page.locator(`[data-take="${v3}"]`)).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => playhead(page)).toBeCloseTo(0.5, 2);
    await expect(page.getByTestId("agent-marks")).toHaveCount(1);
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("agent-marks")).toHaveCount(1); // 1.5 s: the end counts
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    // A still has one picture, so its marks are always on it.
    await page.goto(`/#shows/${slug}/direct/${E01[7]}`);
    await agent(page, "annotate", { path: dir, shot: E01[7], marks: [ARROW] });
    await expect(page.getByTestId("agent-marks")).toHaveCount(1);

    // The full cut: a time in the cut names its shot, and only notes that the cut plays are here.
    await page.goto(`/#shows/${slug}/direct/e01/cut`);
    await expect(page.getByTestId("cut-clip")).toHaveCount(10);
    const inCut = await agent(page, "annotate", { path: dir, episode: "e01", time: 9, marks: [BOX], agent: "Claude" });
    expect(CUT).toContain(inCut.shot);
    await expect(note).toHaveCount(2); // the one on shot 1, and this one (shot 2's is on v3, which the cut does not play)
    await expect(note.first()).toContainText(`Shot ${String(E01.indexOf(inCut.shot) + 1).padStart(2, "0")}`);
    await note.first().getByTestId("agent-note-mark").click();
    await expect.poll(() => playhead(page)).toBeCloseTo(9, 1);
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", inCut.id);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "marks_cut.png") });
    // Phones: the notes go below the viewer, and nothing scrolls sideways.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await noSideways(page, width);
      expect((await page.getByTestId("agent-notes").boundingBox())!.y).toBeGreaterThan((await page.getByTestId("cut-timeline").boundingBox())!.y);
    }
    await page.screenshot({ path: path.join(shots, "marks_cut_320.png"), fullPage: true });
    // A mark in the list brings the picture back on screen, and a long label stays inside the picture.
    const long = { ...BOX, y: 0.18, label: "The painted number on the hull is not the one in the script" };
    await agent(page, "annotate", { path: dir, episode: "e01", time: 9, marks: [long, { ...long, x: 0.29, label: "Right beside it" }] });
    await expect(note).toHaveCount(3);
    for (const size of [{ width: 320, height: 700 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(size);
      const mark = note.first().getByTestId("agent-note-mark").first();
      await mark.scrollIntoViewIfNeeded();
      await mark.click();
      await expect(page.getByTestId("agent-mark-label")).toBeInViewport({ ratio: 1 });
      const pic = (await page.getByTestId("cut-preview").boundingBox())!;
      const label = (await page.getByTestId("agent-mark-label").boundingBox())!;
      expect(label.x >= pic.x && label.y >= pic.y && label.x + label.width <= pic.x + pic.width && label.y + label.height <= pic.y + pic.height).toBe(true);
      await page.screenshot({ path: path.join(shots, `marks_cut_${size.width}_picked.png`) });
    }
    // Two close numbers: a press picks the nearest one.
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const n of [1, 0]) {
      const number = (await page.getByTestId("agent-mark").nth(n).boundingBox())!;
      await page.mouse.click(number.x + (n ? number.width - 4 : 4), number.y + number.height / 2);
      await expect(page.getByTestId("agent-mark").nth(n)).toHaveAttribute("aria-pressed", "true");
    }
    expect(writes()).toBe(0);
    // The director approves v2 and passes over v3: the card still counts the note on v3 (review of #895).
    await page.request.patch("/vinci-api/olf/take", { data: { path: dir, take: `${E01[1]}/v2`, status: "draft" } });
    await page.goto(`/#shows/${slug}/direct/${E01[1]}`);
    await page.reload();
    await page.locator(`[data-take="${E01[1]}/v2"]`).click();
    await page.getByTestId("direct-approve").click();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved v2 · v3 newer");
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[1]).getByTestId("direct-notes")).toHaveText("1 agent note");
    expect(errors).toEqual([]);
  });

  test("read-only sample: Make a copy to approve, and no write", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch);
    // A host's sample answers read_only; here the local copy plays one.
    await page.route("**/vinci-api/olf/project?*", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
    });
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    const writes = count(page, "PATCH", "/take");
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await expect(page.getByTestId("direct-copy")).toHaveText("Make a copy to approve");
    await expect(page.getByTestId("direct-approve")).toHaveCount(0);
    await page.waitForTimeout(700);
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    expect(writes()).toBe(0);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "direct_read_only.png") });
    expect(errors).toEqual([]);
  });

  test.describe("narrow and touch", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test("390 and 320 px: two columns, visible touch controls, no sideways scroll", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch);
      // Three takes of Shot 01: the strip scrolls in its own box, never the page (review round 2 of #894).
      for (let i = 0; i < 2; i++) await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      await expect(page.getByTestId("direct-take")).toHaveCount(3);
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await noSideways(page, width);
        expect(await page.getByTestId("direct-takes").evaluate((row) => row.scrollWidth > row.clientWidth)).toBe(true);
        expect((await page.getByTestId("direct-next").boundingBox())!.x + 44).toBeLessThanOrEqual(width);
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/#shows/${slug}/direct/e01`);
      await expect(cards(page)).toHaveCount(12);
      const columns = await cards(page).evaluateAll((rows) => new Set(rows.map((row) => Math.round(row.getBoundingClientRect().left))).size);
      expect(columns).toBe(2);
      await page.screenshot({ path: path.join(shots, "direct_grid_390.png") });
      await card(page, E01[7]).tap(); // a Scene 2 still, outside the cut
      await expect(page).toHaveURL(new RegExp(`direct/${E01[7]}$`));
      await expect(page.getByTestId("direct-approve")).toHaveText("Approve Shot 08");
      // A failed approve keeps the slot one line high, with Approve and Dismiss on screen (review round 4 of #894).
      await page.route("**/vinci-api/olf/take", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) }), { times: 1 });
      const slotBox = await page.getByTestId("direct-decide").boundingBox();
      await page.getByTestId("direct-approve").tap();
      await expect(page.getByTestId("direct-alert")).toContainText("disk full");
      expect(await page.getByTestId("direct-decide").boundingBox()).toEqual(slotBox);
      for (const id of ["direct-approve", "direct-alert-dismiss"]) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844).toBe(true);
      }
      await page.getByTestId("direct-alert-dismiss").tap();
      await page.getByTestId("cut-play").tap();
      await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
      await page.getByTestId("player-forward").tap(); // a frame step also pauses
      await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
      await framed(page);
      await page.screenshot({ path: path.join(shots, "direct_shot_390.png") });
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 700 });
        await noSideways(page, width);
      }
      await page.getByTestId("direct-back").tap();
      await page.getByTestId("direct-play-cut").tap();
      await expect(page.getByTestId("cut-clip")).toHaveCount(10);
      await noSideways(page, 320);
      const scrubbed = await touchScrub(page);
      expect(new Set(scrubbed).size).toBeGreaterThanOrEqual(4);
      expect(scrubbed).toEqual([...scrubbed].sort((a, b) => a - b));
      await framed(page);
      await page.screenshot({ path: path.join(shots, "direct_cut_320.png") });
      // The Cut editor shares the viewer: a touch drag on its video track scrubs all the way too.
      await page.goto(`/#shows/${slug}/cut/e01`);
      await expect(page.getByTestId("cut-clip")).toHaveCount(10);
      expect(new Set(await touchScrub(page)).size).toBeGreaterThanOrEqual(4);
      expect(errors.filter((line) => !/status of 500/.test(line))).toEqual([]); // 500: the failed approve above
    });
  });
});
