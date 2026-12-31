import { type Locator, type Page, type Request, type Route, expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { approveTake, citeFrom, closeViewer, expectDecision, openViewer, pageMenu, pictureMenu, showAction, unfoldThreads } from "./cite";
import { pageErrors } from "./page-errors";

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
  const errors = pageErrors(page);
  await page.addInitScript((on) => {
    localStorage.setItem("vinci-onboard-v1", "done");
    localStorage.setItem("vinci-shows-guide-v1", "done");
    localStorage.setItem("vinci-shows-activity-open-v2", "0"); // its own spec: shows-activity
    if (!on) localStorage.setItem("vinci-shows-direct-v1", "0");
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

/** All files under `dir`. */
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((row) => (row.isDirectory() ? walk(path.join(dir, row.name)) : [path.join(dir, row.name)]));

/**
 * A Lamp Oil copy with two seasons and five episodes (e02..e05 are copies of e01): Lantern Sound holds
 * E01..E03, The Long Night E04 and E05. For the season and episode grids.
 */
async function sagaShow(tidewatch: string, name = "lamp-oil-saga"): Promise<{ dir: string; slug: string }> {
  const { dir } = await lampOilShow(tidewatch, name);
  writeFileSync(path.join(dir, "project.yaml"), readFileSync(path.join(dir, "project.yaml"), "utf8").replace("title: Lamp Oil", "title: Lamp Oil Saga"));
  for (const [id, title] of [["e02", "Safe Harbor"], ["e03", "The Red Tree"], ["e04", "Keeper's Oath"], ["e05", "The Night Watch"]]) {
    for (const part of ["episodes", "takes"]) {
      cpSync(path.join(dir, part, "e01"), path.join(dir, part, id), { recursive: true });
      for (const file of walk(path.join(dir, part, id)).filter((f) => f.endsWith(".yaml"))) {
        let text = readFileSync(file, "utf8").replaceAll("e01/", `${id}/`).replace(/^id: e01$/m, `id: ${id}`);
        if (file.endsWith("episode.yaml")) text = text.replace(/^title: .*$/m, `title: ${title}`);
        writeFileSync(file, text);
      }
    }
  }
  writeFileSync(path.join(dir, "seasons/01.yaml"), "id: season/01\ntitle: Lantern Sound\nepisodes: [e01, e02, e03]\n");
  writeFileSync(path.join(dir, "seasons/02.yaml"), "id: season/02\ntitle: The Long Night\nepisodes: [e04, e05]\n");
  return { dir, slug: `lamp-oil-saga-${showKey(dir)}` };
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
/** A note with an agent at work in its thread, on no matter which page. `starter`: an agent outside the show's threads started it. */
async function work(page: Page, dir: string, note: Record<string, unknown>, starter = "") {
  const { thread } = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, ...note } })).json();
  if (starter) appendFileSync(path.join(dir, "threads", `${thread}.yaml`), `started_by: {thread: '', agent: ${starter}}\n`);
  const started = await page.request.post("/vinci-api/olf/threads/agent", { data: { path: dir, thread, agent: "cursor_agent" } });
  expect(started.ok(), await started.text()).toBe(true);
}
const BOX = { kind: "box", x: 0.25, y: 0.25, w: 0.5, h: 0.5, label: "The coat has <b>no</b> hood" };
const ARROW = { kind: "arrow", x: 0.9, y: 0.9, x2: 0.6, y2: 0.5, label: "The door is open here" };

/** Open a thread's ⋯ menu: its Settle or Reopen, and Hide marks or Show marks. */
async function menu(thread: Locator): Promise<Locator> {
  await thread.getByTestId("thread-more").click();
  return thread.getByRole("menu");
}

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
 * #894: the clip's own touch capture ended the scrub after the first move). In the director view the
 * timeline is longer than the screen, so there the ruler scrubs (`ruler`). Returns the playheads.
 */
async function touchScrub(page: Page, ruler = false): Promise<number[]> {
  const box = (await page.getByTestId("cut-timeline").boundingBox())!;
  const lane = (await page.locator(ruler ? ".olf-ruler" : ".olf-lane-video").boundingBox())!;
  lane.width = Math.min(lane.width, box.x + box.width - lane.x); // the part on screen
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

/** No sideways scroll: neither the page nor the Shows stage (it scrolls by itself) is wider than the window. WebKit has the old layout for two frames after a new size. */
async function noSideways(page: Page, width: number) {
  await expect.poll(() => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector(".shows-main")?.scrollWidth || 0))).toBeLessThanOrEqual(width);
}

const cards = (page: Page) => page.getByTestId("direct-card");
const card = (page: Page, id: string) => page.locator(`[data-testid="direct-card"][data-shot="${id}"]`);

/** Wait until the viewer shows a frame (a video with data, or a decoded still), so a picture is not blank. */
async function framed(page: Page) {
  await openViewer(page);
  await expect
    .poll(() =>
      page.locator(".olf-player-pic .olf-cut-layer").first().evaluate((el) => (el instanceof HTMLVideoElement ? el.readyState >= 2 : (el as HTMLImageElement).naturalWidth > 0)),
    )
    .toBe(true);
}

/** The page point of a place of the picture itself (fractions from its top left). */
async function picPoint(page: Page, x: number, y: number): Promise<[number, number]> {
  const pic = await page.locator(".olf-player-pic .olf-cut-layer").last().evaluate((el) => {
    const [box, video] = [el.getBoundingClientRect(), el as HTMLVideoElement];
    const height = (box.width * video.videoHeight) / video.videoWidth;
    return { x: box.x, y: box.y + (box.height - height) / 2, width: box.width, height };
  });
  return [pic.x + pic.width * x, pic.y + pic.height * y];
}

/** Press the paused picture at a place of the picture itself (fractions), as a director pins a point. */
async function pinAt(page: Page, x: number, y: number, touch = false) {
  await openViewer(page);
  const [at, to] = await picPoint(page, x, y);
  await (touch ? page.touchscreen.tap(at, to) : page.mouse.click(at, to));
}

/**
 * Drag on the picture from one place to another (fractions; past 0 or 1 is off the picture), with a
 * mouse or a touch (CDP). `between` runs while the pointer is still down.
 */
async function dragOn(page: Page, from: [number, number], to: [number, number], touch = false, between?: () => Promise<void>) {
  await openViewer(page);
  const [a, b] = [await picPoint(page, ...from), await picPoint(page, ...to)];
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const at = (i: number) => ({ x: a[0] + ((b[0] - a[0]) * i) / 6, y: a[1] + ((b[1] - a[1]) * i) / 6 });
  if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
  else await page.mouse.move(a[0], a[1]), await page.mouse.down();
  for (let i = 1; i <= 6; i++) {
    if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(i)] });
    else await page.mouse.move(at(i).x, at(i).y);
  }
  await between?.();
  if (cdp) await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  else await page.mouse.up();
}

/** Drag a range handle by `dx` pixels with a mouse, or a touch (CDP). */
async function dragHandle(page: Page, id: string, dx: number, touch = false) {
  const box = (await page.getByTestId(id).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  if (!touch) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 5 });
    return page.mouse.up();
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let i = 1; i <= 5; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + (dx * i) / 5, y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/** A range handle's frame (`aria-valuenow`). */
const handle = async (page: Page, id: string) => Number(await page.getByTestId(id).getAttribute("aria-valuenow"));

/** The threads of a show as the daemon gives them. */
async function threadsOf(page: Page, dir: string): Promise<Record<string, any>[]> {
  return (await (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json()).threads;
}

/** Each item of the open menu is on top where it is drawn: a short notes list cut the menu off
 * (bug found in the recording of COREPRODUC-897, never in production). */
async function menuShown(page: Page) {
  for (const item of await page.getByRole("menuitem").all())
    expect(await item.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[role="menuitem"]') === el; })).toBe(true);
}

/**
 * How far the chip layer's text is from the field's own text (COREPRODUC-897): the pixels that differ by
 * more than 40 of 255 between the two, for each pixel of text. Anti-aliasing alone gives about 0.15; a
 * shift of one pixel gives more than 2 (measured 2026-12-23).
 */
async function misaligned(page: Page): Promise<number> {
  const field = page.locator(".olf-composer-field");
  await page.getByTestId("composer-text").blur(); // a focused field is a layer of its own, with other anti-aliasing
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await frames(); // the field scrolls its caret into view after the change
  const flat = await page.addStyleTag({ content: ".olf-chip-token, .olf-chip-token > span { background: none !important; box-shadow: none !important; color: inherit !important } .olf-composer-text { caret-color: transparent !important }" });
  await frames();
  const layer = (await field.screenshot()).toString("base64");
  const own = await page.addStyleTag({ content: ".olf-composer-chips { visibility: hidden } .olf-composer-field .olf-composer-text { color: var(--ink) !important }" });
  await frames();
  const text = (await field.screenshot()).toString("base64");
  await flat.evaluate((el) => el.remove());
  await own.evaluate((el) => el.remove());
  return page.evaluate(async (shots) => {
    const [a, b] = await Promise.all(
      shots.map(async (data) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/png" }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        canvas.drawImage(bitmap, 0, 0);
        return canvas.getImageData(0, 0, bitmap.width, bitmap.height);
      }),
    ).then((both) => both.map((one) => Object.assign(one.data, { width: one.width })));
    const far = (x: Uint8ClampedArray, i: number, y: Uint8ClampedArray, j: number) => Math.max(...[0, 1, 2].map((k) => Math.abs(x[i + k] - y[j + k]))) > 40;
    const ground = (6 * b.width + 16) * 4; // a pixel in the field's padding: its background
    let [off, ink] = [0, 0];
    for (let i = 0; i < Math.min(a.length, b.length); i += 4) {
      off += Number(far(a, i, b, i));
      ink += Number(far(b, i, b, ground));
    }
    return a.length === b.length ? off / Math.max(ink, 1) : Infinity;
  }, [layer, text]);
}

/** Choose an agent in the composer's agent menu ("" is No agent), with a press or a tap. */
async function chooseAgent(page: Page, id: string, touch = false) {
  await page.getByTestId("agent-menu")[touch ? "tap" : "click"]();
  await page.locator(`[data-testid="agent-option"][data-agent="${id}"]`)[touch ? "tap" : "click"]();
}

/** Write a note that cites the frame on screen, and send it. */
async function note(page: Page, words: string) {
  await citeFrom(page);
  await page.keyboard.type(words);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("composer-text")).toHaveValue("");
}

/** The composer's caret: [start, end] of its selection. */
const caretOf = (text: Locator) => text.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
/** Put the composer's caret at `at` (or select `at` to `end`). */
const caretAt = (text: Locator, at: number, end = at) => text.evaluate((el: HTMLTextAreaElement, [a, b]) => (el.focus(), el.setSelectionRange(a, b)), [at, end]);
/** The draft of a page as the session keeps it. */
const draftOf = (page: Page, dir: string, place: string) => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) || "{}"), `vinci-shows-draft:${dir}:${place}`);
/** Wait until no transition runs, for a screenshot. */
const still = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().filter((one) => one.effect?.getComputedTiming().iterations !== Infinity).map((one) => one.finished.catch(() => null))).then(() => undefined));

/** A file for a note, as Playwright and `give` take it. */
type Attached = { name: string; mimeType: string; buffer: Buffer };
/** A picture of the sample, and a second of silence: files for a note. */
const PICTURE = (dir: string, name = "coat reference.png"): Attached => ({ name, mimeType: "image/png", buffer: readFileSync(path.join(dir, "bible/characters/mira/sheet.png")) });
const SOUND: Attached = (() => {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + 16000, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  for (const [value, at] of [[1, 20], [1, 22], [2, 32], [16, 34]]) head.writeUInt16LE(value, at);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(16000, 28);
  head.write("data", 36);
  head.writeUInt32LE(16000, 40);
  return { name: "rain.wav", mimeType: "audio/wav", buffer: Buffer.concat([head, Buffer.alloc(16000)]) };
})();
/** Paste or drop files on an element, as the browser does (`text`: what the clipboard also has). True: the page took them. */
const give = (target: Locator, kind: "paste" | "drop" | "dragover", files: Attached[], text = "") =>
  target.evaluate(
    (el, { kind, files, text }) => {
      const data = new DataTransfer();
      for (const file of files) data.items.add(new File([Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))], file.name, { type: file.mimeType }));
      if (text) data.setData("text/plain", text);
      const init = { bubbles: true, cancelable: true };
      return !el.dispatchEvent(kind === "paste" ? new ClipboardEvent(kind, { ...init, clipboardData: data }) : new DragEvent(kind, { ...init, dataTransfer: data }));
    },
    { kind, text, files: files.map(({ name, mimeType, buffer }) => ({ name, mimeType, base64: buffer.toString("base64") })) },
  );

test.describe("Shows director view (COREPRODUC-850)", () => {
  test("a website (flag off): a direct link opens the episode's Storyboard", async ({ page }) => {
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
    // The breadcrumb `Lamp Oil / S1 / E01`: one season, so no season menu; one episode, so no episode menu.
    await expect(page.getByTestId("crumb-show")).toHaveText("Lamp Oil");
    await expect(page.getByTestId("crumb-season")).toHaveText("S1");
    await expect(page.getByTestId("crumb-episode")).toHaveText("E01");
    await expect(page.getByTestId("crumb-menu")).toHaveCount(0);
    // A card names the shot (its `title`) and its number and state; the description is its accessible description.
    await expect(card(page, E01[0]).locator(".olf-gcard-name")).toHaveText("The lighthouse");
    await expect(card(page, E01[0]).locator(".olf-gcard-facts")).toHaveText("Shot 01"); // an approved shot asks for nothing
    await expect(card(page, E01[0])).toHaveAccessibleName(/^Shot 01 · The lighthouse · Approved/);
    // Every open decision is on the grid: both Scene 2 stills wait, outside the cut.
    for (const id of E01) {
      const scene2 = id.includes("/s02/");
      await expect(card(page, id)).toHaveAttribute("data-state", scene2 ? "unapproved" : "approved");
      await expect(card(page, id).locator(".olf-gcard-facts")).toHaveText(scene2 ? /^Shot \d\d · Unapproved take$/ : /^Shot \d\d$/); // it waits, so it is not in the film: no second word for that
      await expect(card(page, id).getByTestId("card-dot")).toHaveCount(0); // a clean picture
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
    await expect(page.getByTestId("cut-time")).toHaveText("00:01:00");
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-frame", "25");
    await page.keyboard.press("ArrowLeft"); // one frame back: 1 s − 1/24 s (the tenths clock still says 0:01.0)
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-frame", "24");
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

    // World is in ⋯ too, and its Back leads to the grid.
    await showAction(page, "World");
    await page.getByTestId("direct-back").first().click();
    await expect(page).toHaveURL(new RegExp(`direct/e01$`));
    await expect(page.getByTestId("show-more")).toBeVisible(); // the sections are in ⋯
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

  test("Shows opens dark until a theme is chosen, Find episode, ⋯ of the top bar, and About this shot (COREPRODUC-953)", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await sagaShow(tidewatch);
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme || "paper");
    // No saved theme: the first page of the Studio is light, the director view is dark, also from the first paint of a link.
    expect(await theme()).toBe("paper");
    await page.goto(`/#shows/${slug}/direct/e01`);
    await expect.poll(theme).toBe("graphite");
    await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => ((window as any).first = document.documentElement.dataset.theme)));
    await page.reload();
    await expect(cards(page)).toHaveCount(12);
    expect(await page.evaluate(() => (window as any).first)).toBe("graphite");
    // One row: the path, Find episode, Activity and ⋯. No tabs, no health pill while the file is valid.
    await expect(page.locator(".top-tabs")).toHaveCount(0);
    await expect(page.getByTestId("shows-health")).toHaveCount(0);

    // `/` opens Find episode; a code or a title finds, Enter opens the first match. Escape gives the focus back.
    const found = page.getByTestId("find-result");
    await page.keyboard.press("/");
    await expect(page.getByTestId("find-query")).toBeFocused();
    await page.keyboard.press("Control+k"); // Bug fixed (COREPRODUC-1026, found by a review): the search of the Studio opened behind an open dialog
    await expect(page.getByTestId("command-box")).toHaveCount(0);
    await expect(found).toHaveCount(5);
    await expect(page.locator('[data-testid="find-result"][aria-current="page"]')).toHaveAttribute("data-episode", "e01");
    for (const [words, ids] of [["s2", ["e04", "e05"]], ["S2 E05", ["e05"]], ["e3", ["e03"]], ["harb", ["e02"]], ["long night", ["e04", "e05"]]] as const) {
      await page.getByTestId("find-query").fill(words);
      await expect.poll(() => found.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-episode"))), words).toEqual(ids);
    }
    await page.getByTestId("find-query").fill("nothing like this");
    await expect(page.getByTestId("find-empty")).toContainText("No episode matches");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-dialog")).toBeHidden();
    await page.getByTestId("find-episode").click();
    await page.getByTestId("find-query").fill("red tree");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`direct/e03$`));
    // A grid above the episodes is in no episode: no row says Here.
    await page.goto(`/#shows/${slug}/seasons`);
    await page.getByTestId("find-episode").click();
    await expect(found).toHaveCount(5);
    await expect(page.locator('[data-testid="find-result"][aria-current="page"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.goBack();

    // A shot page: the picture, and no frame around it for a person who uses the mouse. The description is behind ⋯.
    await card(page, "e03/s01/sh010").click();
    const viewer = page.locator("[data-viewer]");
    await expect(viewer).toBeFocused();
    const frame = () => viewer.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(await frame()).toBe("none");
    await page.keyboard.press("ArrowRight");
    expect(await frame()).toBe("solid");
    await expect(page.getByTestId("direct-desc")).toHaveCount(0);
    await pageMenu(page, "direct-about");
    await expect(page.getByTestId("direct-desc")).not.toBeEmpty();
    await pageMenu(page, "direct-about");
    await expect(page.getByTestId("direct-desc")).toHaveCount(0);
    // `/` in the text field is a character.
    await page.getByTestId("composer-text").fill("");
    await page.getByTestId("composer-text").press("/");
    await expect(page.getByTestId("find-dialog")).toBeHidden();

    // A chosen theme wins on each page.
    await page.goto("/#appearance");
    await expect.poll(theme).toBe("paper");
    await page.getByTestId("theme-toggle").getByRole("button", { name: "Light" }).click();
    await page.goto(`/#shows/${slug}/direct/e01`);
    await expect(cards(page)).toHaveCount(12);
    expect(await theme()).toBe("paper");
    expect(errors).toEqual([]);
  });

  test("seasons and episodes: the grid of each level, the breadcrumb and its menu, keyboard, Back, Forward and reload", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await sagaShow(tidewatch);
    const grid = page.getByTestId("grid-cards").getByTestId("grid-card");
    const at = (key: string) => page.locator(`[data-testid="grid-card"][data-key="${key}"]`);
    // `direct` on a show of two seasons opens the season grid, and that place replaces the link.
    await page.goto(`/#shows/${slug}/direct`);
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/seasons$`));
    await expect(page.getByTestId("grid-page")).toHaveAttribute("data-level", "seasons");
    await expect(page.getByTestId("grid-summary")).toHaveText("2 seasons · 5 episodes");
    expect(await grid.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")))).toEqual(["season/01", "season/02"]);
    await expect(at("season/01").locator(".olf-gcard-name")).toHaveText("Lantern Sound");
    await expect(at("season/01").locator(".olf-gcard-facts")).toHaveText("S1 · 6 to decide"); // two shots wait in each episode
    await expect(at("season/01").getByTestId("grid-steps").locator("i")).toHaveCount(3); // one step for each episode
    await expect(at("season/01").locator("img")).toHaveCount(1); // the first approved still of its first episode
    await expect(page.getByTestId("crumb-show")).toHaveText("Lamp Oil Saga");
    await expect(page.getByTestId("crumb-season")).toHaveCount(0);
    await expect(page.locator(".olf-grids h1")).toBeFocused(); // no card to return to: the heading has the focus
    await page.screenshot({ path: path.join(shots, "grids_seasons_1440.png") });

    // Keyboard only: an arrow moves to the next season, Enter opens its episode grid.
    await at("season/01").focus();
    await page.keyboard.press("ArrowRight");
    await expect(at("season/02")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/season/02$`));
    await expect(page.getByTestId("grid-page")).toHaveAttribute("data-level", "season");
    await expect(page.getByTestId("grid-summary")).toHaveText("Season 2 · 2 episodes");
    expect(await grid.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")))).toEqual(["e04", "e05"]);
    await expect(at("e04").locator(".olf-gcard-name")).toHaveText("Keeper's Oath");
    await expect(at("e04").locator(".olf-gcard-facts")).toHaveText("E04 · 2 to decide");
    await expect(page.getByTestId("grid-next")).toBeDisabled();
    await expect(page.getByTestId("crumb-season")).toHaveText("S2");
    // The menu of the last part switches the season.
    await page.getByTestId("crumb-menu").click();
    const options = page.getByTestId("crumb-option");
    await expect(options).toHaveText(["Lantern Sound", "The Long Night"]);
    await expect(options.nth(1)).toHaveAttribute("aria-checked", "true");
    await options.first().click();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/season/01$`));
    expect(await grid.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-key")))).toEqual(["e01", "e02", "e03"]);
    await page.screenshot({ path: path.join(shots, "grids_episodes_1440.png") });

    // An episode card opens the shot grid; its breadcrumb goes up a level, and its menu switches the episode.
    await at("e02").click();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/direct/e02$`));
    await expect(cards(page)).toHaveCount(12);
    await expect(page.locator(".olf-direct h1")).toHaveText("Safe Harbor");
    await expect(page.getByTestId("crumb-episode")).toHaveText("E02");
    await page.getByTestId("crumb-menu").click();
    await expect(options).toHaveText([/^E01 · /, "E02 · Safe Harbor", "E03 · The Red Tree"]);
    await options.nth(2).click();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/direct/e03$`));
    await expect(page.locator(".olf-direct h1")).toHaveText("The Red Tree");
    // Back returns to E02, then to the season grid with the focus on the card you came from.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`direct/e02$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/season/01$`));
    await expect(at("e02")).toBeFocused();
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`direct/e02$`));
    // The season part of the breadcrumb goes up to its episode grid, the show part to the season grid.
    await page.getByTestId("crumb-season").click();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/season/01$`));
    await expect(at("e02")).toBeFocused();
    await page.getByTestId("crumb-show").click();
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/seasons$`));
    await expect(at("season/01")).toBeFocused();
    // A reload keeps each grid, and a season the show does not have falls back to the first page: its talk, a new one here.
    await page.reload();
    await expect(page.getByTestId("grid-page")).toHaveAttribute("data-level", "seasons");
    await page.goto(`/#shows/${slug}/season/01`);
    await page.reload();
    await expect(page.getByTestId("grid-page")).toHaveAttribute("data-level", "season");
    await expect(grid).toHaveCount(3);
    await page.goto(`/#shows/${slug}/season/09`);
    await expect(page.getByTestId("shows-notice")).toContainText("That place is not in this show");
    await expect(page).toHaveURL(new RegExp(`#shows/${slug}/direct/thread/new$`));
    // The project beside the talk has the seasons as pills, and the episodes of the one that is on.
    const panel = page.getByTestId("project-episodes").getByTestId("grid-card");
    await expect(page.getByTestId("project-season")).toHaveText(["Lantern Sound", "The Long Night"]);
    await expect(panel).toHaveCount(3);
    await page.getByTestId("project-season").nth(1).click();
    await expect(page.getByTestId("project-season").nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(panel.locator(".olf-gcard-name")).toHaveText(["Keeper's Oath", /./]);
    // A press on an episode shows its shots in the panel: the field of the new talk and its words stay.
    const words = page.getByTestId("composer-text");
    await words.fill("A colder sea");
    await panel.first().click();
    await expect(page).toHaveURL(new RegExp(`direct/e04/new$`));
    await expect(cards(page)).toHaveCount(12);
    await expect(words).toHaveValue("A colder sea");
    // A shot has a field of its own, for a note about it; the arrow goes back to the field of before.
    await cards(page).nth(2).click();
    await expect(page).toHaveURL(new RegExp(`direct/e04/s01/sh030$`));
    await expect(words).toHaveValue("");
    await expect(words).toHaveAttribute("placeholder", /Shot 03/);
    await page.getByTestId("direct-back").click();
    await expect(page).toHaveURL(new RegExp(`direct/e04/new$`));
    await expect(words).toBeFocused();
    await expect(words).toHaveValue("A colder sea");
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
    for (const tip of await clips.evaluateAll((rows) => rows.map((row) => row.getAttribute("title")))) expect(tip).toMatch(/^Shot \d\d · (?!.*\bsh\d).* · \d+\.\d s$/); // words, no code of a shot
    await expect(page.locator('[data-testid="sound"][data-kind="voice"]')).toHaveCount(5); // the lines of four clips (shows-sounds.spec.ts)
    // Play cut plays it, as in the prototype. Bug fixed (since the first version, each press, 0 reports, COREPRODUC-1044): it waited for a second press.
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await expect(page.getByTestId("cut-time")).not.toHaveText("00:00:00", { timeout: 10_000 });
    await expect(page.getByTestId("player-picture")).toBeFocused();
    await page.keyboard.press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    await page.keyboard.press("Home");
    await expect(page.getByTestId("cut-time")).toHaveText("00:00:00");
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(page.getByTestId("cut-time")).toHaveText("00:02:00");
    await page.keyboard.press("End");
    await expect(page.getByTestId("cut-time")).toHaveText("00:45:00");
    // A press on a clip goes to that moment, a key press to its start: the 8th occurrence (Scene 3's first shot) starts at 23 s.
    await clips.nth(7).click();
    const px = 45 / (await page.getByTestId("cut-ruler").boundingBox())!.width; // seconds
    await expect.poll(async () => Math.abs((await playhead(page)) - 26)).toBeLessThan(px);
    await clips.nth(7).press("Enter");
    await expect(page.getByTestId("cut-time")).toHaveText("00:23:00");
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
    await clips.nth(7).press("Enter");
    await expect(page.getByTestId("cut-time")).toHaveText("00:23:00");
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
    expect(cutEdits()).toBe(0);
    expect(errors).toEqual([]);
  });

  test("approve a take: Enter, repeat presses, a failed write, and the film plays it (COREPRODUC-1022)", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch);
    // A second video take of Shot 01 ($0 mock in demo mode): the cut still plays v1.
    const made = await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    expect((await made.json()).takes).toEqual([`${E01[0]}/v2`]);
    await page.goto(`/#shows/${slug}/direct/e01`);
    // The time rule: the sample's v1 has no `approved_at` (an approval from before 2026-12-22), so the newer v2 reopens the shot.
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
    await expect(page.getByTestId("direct-approve")).toHaveCount(0); // on a wide page the decision is in ⋯, as in the prototype
    await expectDecision(page, "Approve");
    // The takes are below the timeline, on screen with Approve (COREPRODUC-947: as in the prototype).
    const [controls, strip, timeline] = await Promise.all(["cut-play", "direct-takes", "cut-timeline"].map(async (id) => (await page.getByTestId(id).boundingBox())!.y));
    expect(controls < timeline && timeline < strip && strip < 900).toBe(true);
    // Each take shows its own frame: v2 and v1 are two videos.
    expect(await page.getByTestId("direct-take").evaluateAll((rows) => rows.map((row) => row.querySelector("video")?.getAttribute("src")?.match(/v\d\.mp4/)?.[0]))).toEqual(["v2.mp4", "v1.mp4"]);
    // In WebKit (the Mac app) both were black: it loaded no frame (COREPRODUC-988).
    await expect.poll(() => page.getByTestId("direct-takes").locator("video").evaluateAll((all) => all.map((el) => (el as HTMLVideoElement).readyState >= 2))).toEqual([true, true]);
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
    await approveTake(page);
    await expect(page.getByTestId("direct-alert")).toHaveText("Could not approve v2 · s01/sh010: disk full");
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
    expect([takeWrites(), selects()]).toEqual([0, 1]);
    await page.getByTestId("direct-alert-dismiss").click();

    // A failed write says why and reloads the show, and the button works again.
    await page.route("**/vinci-api/olf/take", diskFull, { times: 1 });
    const reloaded = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/project");
    const slot = async () => (await page.getByTestId("direct-decide").boundingBox())!.height;
    const lane = async () => (await page.getByTestId("cut-timeline").boundingBox())!.y;
    const [slotBefore, laneBefore] = [await slot(), await lane()];
    await approveTake(page);
    // The alert sits in the decision slot, not in a toast over the header (review round 3 of #894).
    await expect(page.getByTestId("direct-alert")).toHaveText("Could not approve v2 · s01/sh010: disk full");
    await expect(page.getByTestId("direct-alert")).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("shows-notice")).toHaveCount(0);
    expect([await slot(), await lane()]).toEqual([slotBefore, laneBefore]); // one line: the slot does not grow
    await reloaded;
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take"); // chosen, but not approved
    await expect(page.getByTestId("viewer-more")).toBeFocused(); // the pressed menu keeps the focus
    await page.waitForTimeout(8000);
    await expect(page.getByTestId("direct-alert")).toContainText("disk full"); // until Dismiss
    await page.getByTestId("direct-alert-dismiss").click();
    await expect(page.getByTestId("direct-alert")).toHaveText("");
    await expect(page.locator("[data-viewer]")).toBeFocused(); // Dismiss gives the focus back, never to the page body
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
    await expect(page.getByTestId("direct-decide")).toContainText("Approving…");
    await expectDecision(page, "An approval of this shot is being saved");
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    expect(takeWrites()).toBe(2);
    // The reload after the writes is held: a press in that window still writes nothing (last review of #894).
    let load = () => {};
    const loading = new Promise<void>((done) => (load = done));
    const loads = count(page, "GET", "/project");
    await page.route("**/vinci-api/olf/project?*", async (route) => {
      await loading;
      await route.continue();
    }, { times: 1 });
    const written = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/take");
    release();
    await written;
    await expect(page.getByTestId("direct-decide")).toContainText("Approving…");
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    await expectDecision(page, "An approval of this shot is being saved");
    await expect.poll(loads).toBe(1);
    await page.waitForTimeout(3500); // longer than the page's own read, which loads nothing during an approval
    expect(loads()).toBe(1);
    await expect(page.getByTestId("direct-decide")).toContainText("Approving…");
    await page.getByTestId("player-picture").focus(); // the look in ⋯ left the focus on its button
    await page.keyboard.press("Enter");
    load();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    // The slot says so in place of the button, and keeps its height: the timeline does not move.
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    expect([await slot(), await lane()]).toEqual([slotBefore, laneBefore]);
    await expect(page.getByTestId("player-picture")).toBeFocused();
    await expectDecision(page, ""); // nothing to press
    expect([takeWrites(), selects()]).toEqual([2, 2]);
    // The film plays it at once, at the place of the shot. Before COREPRODUC-1022 it kept v1, and the page said "cut unchanged".
    const film = () => readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8").match(/^cut:\n  - \{ take: ([^ ,]+)/m)?.[1];
    expect(film()).toBe(`${E01[0]}/v2`);
    expect(readFileSync(path.join(dir, `takes/${E01[0]}/v2.yaml`), "utf8")).toMatch(/status: approved/);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "direct_approved.png") });
    // Enter on the approved take never sets it back to draft (the editor's toggle would).
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Enter");
    expect(takeWrites()).toBe(2);
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0])).toHaveAttribute("aria-label", "Shot 01 · The lighthouse · Approved");
    // The older approved take is not chosen: it offers Use v1. Chosen again, the cut plays the take in use.
    await card(page, E01[0]).click();
    await page.getByTestId("direct-take").nth(1).click();
    await expectDecision(page, "Use v1");
    await approveTake(page);
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1"); // the shot said Approved before too, for v2
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    expect([takeWrites(), selects()]).toEqual([3, 3]); // a new decision: the approval is sent again, with a new time
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0])).toHaveAttribute("aria-label", "Shot 01 · The lighthouse · Approved");

    // One approval per shot: while v3 is approved, Use v2 waits and writes nothing.
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    await page.reload();
    await card(page, E01[0]).click();
    await expectDecision(page, "Approve"); // v3, the newest
    let free = () => {};
    const slow = new Promise<void>((done) => (free = done));
    await page.route("**/vinci-api/olf/take", async (route) => {
      await slow;
      await route.continue();
    }, { times: 1 });
    await approveTake(page);
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v2"]`).click();
    await expect(page.getByTestId("direct-decide")).toContainText("Approving…");
    await expectDecision(page, "An approval of this shot is being saved");
    free();
    await expect(page.getByTestId("direct-decide")).not.toContainText("Approving…");
    await expectDecision(page, "Use v2");
    expect([takeWrites(), selects()]).toEqual([4, 4]);
    // The time rule (review round 4 of #894): a draft rendered after the approval reopens the shot.
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
    await page.reload();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
    await expectDecision(page, "Approve"); // v4, the newest
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Unapproved take");
    await expect(page.getByTestId("direct-summary")).toContainText("3 to decide");
    // A draft that was there at the decision is only a note: Use v2 passes over v4, and the card names the chosen take.
    await card(page, E01[0]).click();
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v2"]`).click();
    await expectDecision(page, "Use v2");
    await approveTake(page);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved v2 · v4 newer");
    expect(film()).toBe(`${E01[0]}/v2`);
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved v2 · v4 newer");
    await expect(card(page, E01[0])).toHaveAccessibleDescription(new RegExp(`${E01[0].slice(4)} · v2$`)); // the chosen take, off the card's face
    await expect(page.getByTestId("direct-summary")).toContainText("2 to decide");

    // The write lands but the reload after it fails: the slot says so and offers Try again (review round 4 of #894).
    await card(page, E01[0]).click();
    await page.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v4"]`).click();
    const [slotNow, laneNow] = [await slot(), await lane()];
    await page.route("**/vinci-api/olf/project?*", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "daemon busy" }) }));
    await approveTake(page);
    await expect(page.getByTestId("direct-alert")).toHaveText("Approved v4, but the show did not reload: daemon busy");
    await expect(page.getByTestId("viewer-more")).toBeFocused(); // the menu gives the focus back to its button
    expect([await slot(), await lane()]).toEqual([slotNow, laneNow]);
    const again = page.waitForResponse((res) => res.url().includes("/olf/project?"));
    await page.getByTestId("direct-reload").click(); // it fails again: the alert and the button stay
    await again;
    await expect(page.getByTestId("direct-alert")).toContainText("the show did not reload");
    await page.unroute("**/vinci-api/olf/project?*"); // now a press, or the page's own next read, loads it
    await page.getByTestId("direct-reload").click({ timeout: 1000 }).catch(() => undefined);
    await expect(page.getByTestId("direct-alert")).toHaveText("");
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v4");
    expect(film()).toBe(`${E01[0]}/v4`);
    expect(errors.filter((line) => !/status of 50[03]/.test(line))).toEqual([]);
  });

  test("approval time is in the show: a new browser context keeps Approved, a newer draft reopens", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, "lamp-oil-approval-time");
    const v2 = path.join(dir, `takes/${E01[0]}/v2.yaml`);
    const stamp = () => readFileSync(v2, "utf8").match(/^approved_at: "(.+)"$/m)?.[1];
    await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } }); // v2, $0 mock
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await approveTake(page);
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    const first = stamp();
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/); // set_take wrote it into the take file
    // A new browser context has none of the first one's storage: the show itself says Approved (COREPRODUC-884).
    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 1440, height: 900 } });
    const fresh = await other.newPage();
    const more = await boot(fresh);
    await fresh.goto(`/#shows/${slug}/direct/e01`);
    await expect(card(fresh, E01[0])).toHaveAttribute("aria-label", "Shot 01 · The lighthouse · Approved");
    // A draft rendered after the approval reopens the shot, in this context too.
    await fresh.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } }); // v3
    await fresh.reload();
    await expect(card(fresh, E01[0]).getByTestId("direct-state")).toHaveText("Unapproved take");
    // An approve again by an agent (no `renew`) keeps the first time, so the shot stays open.
    await fresh.waitForTimeout(1100); // the next second: a new time would differ from the first
    await fresh.request.patch("/vinci-api/olf/take", { data: { path: dir, take: `${E01[0]}/v2`, status: "approved" } });
    expect(stamp()).toBe(first);
    await fresh.reload();
    await expect(card(fresh, E01[0]).getByTestId("direct-state")).toHaveText("Unapproved take");
    // The director keeps v2: a new decision writes a new time, and v3 is now only a note.
    await card(fresh, E01[0]).click();
    await fresh.locator(`[data-testid="direct-take"][data-take="${E01[0]}/v2"]`).click();
    await expectDecision(fresh, "Keep v2");
    await approveTake(fresh);
    await expect(fresh.getByTestId("direct-shot-state")).toHaveText("Approved v2 · v3 newer");
    await expect(fresh.getByTestId("direct-done")).toHaveText("✓ Approved v2");
    expect(stamp()! > first!).toBe(true);
    await framed(fresh);
    await fresh.screenshot({ path: path.join(shots, "direct_approval_time_new_context.png") });
    // The first context reads the same files.
    await page.goto(`/#shows/${slug}/direct/e01`);
    await page.reload();
    await expect(card(page, E01[0]).getByTestId("direct-state")).toHaveText("Approved v2 · v3 newer");
    await other.close();
    expect([...errors, ...more.errors]).toEqual([]);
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
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · 0 in the cut · 1 to decide");
    await expect(page.getByTestId("direct-grid")).not.toContainText(/Not.in.the.cut/); // an empty cut leaves no shot out
    await expect(card(page, "e02/s03/sh014").getByTestId("direct-state")).toHaveText("No takes");
    await expect(card(page, "e02/s03/sh015").getByTestId("direct-state")).toHaveText("Missing media");
    await expect(page.getByTestId("shows-banner")).toBeVisible(); // the engine's error for the lost file
    await page.screenshot({ path: path.join(shots, "direct_grid_missing.png") });

    // No film yet: its page says how a shot comes in it, and shows the shots in order, each with Open shot.
    await page.getByTestId("direct-play-cut").click();
    await expect(page).toHaveURL(/direct\/e02\/cut$/);
    await expect(page.getByTestId("direct-cut-empty")).toContainText("No film yet. Approve a shot, and it goes in the film at its place in the story.");
    await expect(page.getByTestId("direct-use-approved")).toHaveCount(0);
    await expect(page.getByTestId("direct-open-shot")).toHaveCount(3);
    await page.screenshot({ path: path.join(shots, "direct_cut_empty.png") });
    expect(cutEdits()).toBe(0);
    await page.getByTestId("direct-open-shot").nth(1).click();
    await expect(page).toHaveURL(/direct\/e02\/s03\/sh015$/);
    // A take with no file has no Approve: there is nothing to approve (R4).
    await expect(page.getByTestId("direct-approve")).toHaveCount(0);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Missing media");
    await expect(page.getByTestId("direct-decide")).toContainText("This take has no file. Ask for a new one in a note.");
    // The viewer never asks for a missing file: it says so, with no Try again.
    await expect(page.getByTestId("player-missing")).toHaveText("No file for kf1");
    await expect(page.getByTestId("player-retry")).toHaveCount(0);
    expect(lostFile()).toBe(0);
    await page.screenshot({ path: path.join(shots, "direct_shot_missing.png") });
    const lostAgain = seen(page, "GET", "sh015/kf1.png");
    // A shot with no take shows its plan.
    await page.getByTestId("direct-prev").click();
    await expect(page.getByTestId("shot-plan")).toBeVisible();
    await expect(page.getByTestId("direct-next")).toBeFocused(); // the first shot: Previous is off, so Next keeps the focus

    // The cut does not load: the page says so in place and offers Try again (the grid says so too).
    let failing = true;
    await page.route("**/vinci-api/olf/cut?*", (route) =>
      failing ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "boom" }) }) : route.continue(),
    );
    await page.goto(`/#shows/tidewatch-${showKey(tidewatch)}/direct/e02/cut`);
    await page.reload(); // a fresh load of the page, so the cut is asked for again
    await expect(page.getByTestId("cut-error")).toContainText("Could not load the cut: boom");
    await page.getByTestId("direct-back").click();
    await expect(page.getByTestId("direct-summary")).toHaveText("3 shots · the cut did not load · 1 to decide");
    await page.getByTestId("direct-play-cut").click();
    failing = false;
    await page.getByTestId("cut-retry").click();
    await expect(page.getByTestId("direct-cut-empty")).toBeVisible();
    expect(cutEdits()).toBe(0);
    expect(lostAgain()).toBe(0);
    expect(errors.filter((line) => !/status of 500|404/.test(line))).toEqual([]); // 404: the editor's request for the lost file
  });

  test("a browser that lets no film start by itself (Safari can) leaves it at rest, and the play button plays it", async ({ page }) => {
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch);
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      let pressed = false;
      document.addEventListener("click", (event) => void (pressed ||= Boolean((event.target as HTMLElement).closest('[data-testid="cut-play"]'))), true);
      HTMLMediaElement.prototype.play = function () {
        return pressed ? play.call(this) : Promise.reject(new DOMException("a press first", "NotAllowedError"));
      };
    });
    await page.goto(`/#shows/${slug}/direct/e01`);
    await page.reload(); // with the script
    await page.getByTestId("direct-play-cut").click();
    await framed(page);
    const button = page.getByTestId("cut-play");
    await expect(button).toHaveAttribute("aria-label", "Play");
    await expect(page.getByTestId("cut-time")).toHaveText("00:00:00");
    await button.click();
    await expect(button).toHaveAttribute("aria-label", "Pause");
    await expect(page.getByTestId("cut-time")).not.toHaveText("00:00:00", { timeout: 10_000 });
    expect(errors).toEqual([]);
  });

  test("agent marks (COREPRODUC-886, 888): live on the grid, the shot and the cut; hide; another take; a director's note", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-marks-${Date.now()}`); // notes stay with a folder
    const writes = count(page, "PATCH", "/take");
    await page.goto(`/#shows/${slug}/direct/e01`);
    await expect(cards(page)).toHaveCount(12);
    await expect(page.getByTestId("card-dot")).toHaveCount(0);

    // The agent marks a frame while the page is open: the card says so with no reload.
    const first = await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, marks: [BOX, ARROW], text: "Two things to check here.", agent: "Claude" });
    expect(existsSync(path.join(dir, "threads", `${first.thread}.yaml`))).toBe(true); // the note is in the show folder
    await expect(card(page, E01[0]).locator(".olf-gcard-facts")).toHaveText(/^Shot 01 · 1.note$/);
    await expect(page.getByTestId("card-dot")).toHaveCount(1); // the one mark on the picture
    await expect(card(page, E01[0])).toHaveAttribute("data-state", "approved"); // a mark changes no state
    await page.screenshot({ path: path.join(shots, "marks_grid.png") });

    // The shot: the words beside the viewer, and no marks on another frame.
    await card(page, E01[0]).click();
    const note = page.getByTestId("thread");
    await expect(note).toHaveCount(1);
    await expect(note).toContainText("Claude");
    await expect(note).toContainText("v1 · 0:01.0");
    await expect(note).toContainText("The coat has <b>no</b> hood"); // text, never HTML
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await note.getByTestId("cite").nth(1).click();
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
      await expect(page.getByTestId("cut-time")).toHaveAttribute("data-frame", String(n));
      await expect.poll(frameNo).toBe(n);
    }
    await page.getByTestId("player-picture").press("End");
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-frame", "120");
    await expect.poll(frameNo).toBe(120); // the file goes on after the clip's Out
    await note.getByTestId("cite").nth(1).click();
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
    await (await menu(note)).getByTestId("thread-hide").click();
    await expect(note).toContainText("marks hidden");
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await page.reload();
    await expect((await menu(note)).getByTestId("thread-hide")).toHaveText("Show marks");
    await page.keyboard.press("Escape");
    await note.getByTestId("cite").first().click();
    await expect((await menu(note)).getByTestId("thread-hide")).toHaveText("Hide marks");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", first.id);

    // The agent corrects its note: the new marks take the place of the old ones.
    const fixed = await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, marks: [ARROW], replaces: first.id });
    expect(fixed.thread).toBe(first.thread);
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", fixed.id);
    await expect(page.getByTestId("agent-mark")).toHaveText(["3"]); // new numbers: 1 and 2 stay with the old message

    // The agent renders a new take and marks it: the page loads the show again by itself, and a mark opens that
    // take at its frame. A range shows its marks from its start to its end.
    await page.goto(`/#shows/${slug}/direct/${E01[1]}`);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
    await expect(page.getByTestId("direct-take")).toHaveCount(0); // one take: no strip
    const [v3] = (await agent(page, "render", { path: dir, shot: E01[1], kind: "video" })).takes;
    await agent(page, "annotate", { path: dir, shot: E01[1], time: 0.5, end: 1.5, marks: [BOX] });
    await expect(note).toContainText("v3 · 0:00.5–0:01.5");
    await note.getByTestId("cite").click();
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
    await note.first().getByTestId("cite").click();
    await expect.poll(() => playhead(page)).toBeCloseTo(9, 1);
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", inCut.id);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "marks_cut.png") });
    // Phones: the viewer is in its drawer over the notes, and nothing scrolls sideways.
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await openViewer(page);
      await noSideways(page, width);
    }
    await page.screenshot({ path: path.join(shots, "marks_cut_320.png"), fullPage: true });
    // A mark in the list brings the picture back on screen, and a long label stays inside the picture.
    const long = { ...BOX, y: 0.18, label: "The painted number on the hull is not the one in the script" };
    await agent(page, "annotate", { path: dir, episode: "e01", time: 9, marks: [long, { ...long, x: 0.29, label: "Right beside it" }] });
    await expect(note).toHaveCount(3);
    for (const size of [{ width: 320, height: 700 }, { width: 844, height: 390 }]) {
      await page.setViewportSize(size);
      if (size.width < 760) await closeViewer(page); // wider: the drawer goes with the resize
      const mark = note.first().getByTestId("cite").first();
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
    await approveTake(page);
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved v2 · v3 newer");
    await page.getByTestId("direct-back").click();
    await expect(card(page, E01[1]).getByTestId("direct-facts")).toHaveText(/1.note/);
    // A director's note (POST /olf/threads, as the composer of COREPRODUC-851 sends it) shows the same way, with its
    // point. An agent's reply with no citation is not a note on the picture.
    const cite = { take: `${E01[0]}/v1`, time: 1, until: 1 + 1 / 24, mark: { kind: "point", x: 0.5, y: 0.5 } };
    const posted = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, text: "Warmer here", cites: [cite] } })).json();
    expect(existsSync(path.join(dir, "threads", `${posted.thread}.yaml`))).toBe(true);
    await agent(page, "reply", { path: dir, thread: posted.thread, text: "On it.", agent: "Claude" });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await unfoldThreads(page);
    const mine = page.locator(`[data-testid="thread-message"][data-message="${posted.message.id}"]`);
    await expect(mine).toContainText("Director");
    await expect(mine).toContainText("Warmer here");
    await expect(page.locator(`[data-thread="${posted.thread}"]`)).toContainText("On it."); // a reply with no citation is in its thread
    await mine.getByTestId("cite").click();
    await expect(page.getByTestId("agent-marks")).toHaveAttribute("data-note", posted.message.id);
    await expect(page.getByTestId("agent-mark")).toHaveText(["1"]);
    await page.screenshot({ path: path.join(shots, "marks_director_point.png") });
    // A thread's head and its row are two buttons: the focus goes from one to the other, and a press on the mark opens the thread.
    const thread = page.locator(`[data-thread="${posted.thread}"]`);
    for (const open of ["false", "true", "false"]) {
      await thread.getByTestId("thread-row").press("Enter");
      await expect(thread.getByTestId("thread-row")).toHaveAttribute("aria-expanded", open);
      await expect(thread.getByTestId("thread-row")).toBeFocused();
    }
    await page.getByTestId("agent-mark").click();
    await expect(mine).toContainText("Warmer here");
    expect(errors).toEqual([]);
  });

  test("director note: cite a frame and a point, send, reload and a new context (COREPRODUC-851)", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-notes-${Date.now()}`);
    const posts = count(page, "POST", "/threads");
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done)); // before the first answer the page must not say "No threads"
    await page.route("**/vinci-api/olf/threads?*", async (route) => (await held, route.continue()));
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(page.getByTestId("threads-empty")).toHaveCount(0);
    answer();
    await expect(page.getByTestId("threads-empty")).toHaveText("No threads on this shot yet.");
    await page.unroute("**/vinci-api/olf/threads?*");
    await framed(page);
    await page.screenshot({ path: path.join(shots, "notes_empty.png") });
    const text = page.getByTestId("composer-text");
    await text.fill("The lamp");
    for (let i = 0; i < 3; i++) await page.getByTestId("player-forward").click();
    // Cite this frame: the video stays paused there, and [1] goes in at the cursor.
    await citeFrom(page);
    await expect(text).toHaveValue("The lamp [1] ");
    await expect(text).toBeFocused();
    await page.keyboard.type("is too cold, and here");
    // A press on the paused picture pins a point: its number is on the picture before the send.
    await page.getByTestId("player-forward").click();
    await pinAt(page, 0.5, 0.4);
    await expect(page.locator('[data-testid="agent-marks"][data-note="draft"]').getByTestId("agent-mark")).toHaveText("2");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play"); // a pin does not play
    // C cites the frame from the viewer, but not while the person types.
    await text.press("c");
    await expect(page.getByTestId("composer-cite")).toHaveCount(2);
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("c");
    await expect(page.getByTestId("composer-cite")).toHaveCount(3);
    await expect(text).toHaveValue("The lamp [1] is too cold, and here [2] c [3] ");
    // Remove the first chip: its [1] goes, and the rest move down.
    await page.getByTestId("composer-remove").first().click();
    await expect(page.getByTestId("composer-cite").locator("i")).toHaveText(["1", "2"]);
    await expect(text).toHaveValue("The lamp is too cold, and here [1] c [2] ");
    await text.fill("The lamp is too cold, and here [1] [2] ");
    await page.screenshot({ path: path.join(shots, "notes_draft.png") });
    // The draft stays while the director looks at another shot.
    await page.getByTestId("direct-next").click();
    await expect(page.getByTestId("composer-text")).toHaveValue("");
    await page.getByTestId("direct-prev").click();
    await expect(text).toHaveValue("The lamp is too cold, and here [1] [2] ");
    await expect(page.getByTestId("composer-cite")).toHaveCount(2);
    // Send fires once, also on a double click.
    await page.getByTestId("composer-send").dblclick();
    const thread = page.getByTestId("thread");
    await expect(thread).toHaveCount(1);
    await expect(text).toHaveValue("");
    await expect(page.getByTestId("composer-cite")).toHaveCount(0);
    expect(posts()).toBe(1);
    const [saved] = await threadsOf(page, dir);
    expect(existsSync(path.join(dir, "threads", `${saved.id}.yaml`))).toBe(true);
    const [message] = saved.messages;
    expect(message.parts).toEqual(["The lamp is too cold, and here ", { cite: 1 }, " ", { cite: 2 }, " "]);
    expect(message.cites.map((cite: any) => [cite.take, cite.time, cite.until])).toEqual([1, 2].map(() => [`${E01[0]}/v1`, 4 / 24, 5 / 24]));
    expect(message.cites[0].mark).toMatchObject({ kind: "point" });
    expect(message.cites[0].mark.x).toBeCloseTo(0.5, 1);
    expect(message.cites[0].mark.y).toBeCloseTo(0.4, 1);
    expect(message.cites[0].size).toEqual([await page.locator(".olf-player-pic video").evaluate((el) => (el as HTMLVideoElement).videoWidth), expect.any(Number)]);
    expect(message.cites[1].mark).toBeUndefined();
    // A chip goes to its frame and shows the point.
    await page.getByTestId("player-picture").press("Home");
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
    await thread.getByTestId("cite").first().click();
    await expect.poll(() => playhead(page)).toBeCloseTo(4 / 24, 3);
    await expect(page.getByTestId("agent-mark")).toHaveText("1");
    await page.screenshot({ path: path.join(shots, "notes_sent.png") });
    // In a small window too, Approve stays on the control row.
    await page.setViewportSize({ width: 1280, height: 720 });
    const top = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;
    expect(Math.abs((await top("direct-decide")) - (await top("cut-play")))).toBeLessThan(10);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Reload, and another browser: the note is in the show; the composer there is empty.
    await page.reload();
    await expect(thread).toContainText("The lamp is too cold, and here");
    const other = await browser.newPage();
    await boot(other);
    await other.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await expect(other.getByTestId("thread")).toHaveCount(1);
    await expect(other.getByTestId("thread").getByTestId("cite")).toHaveCount(2);
    await expect(other.getByTestId("composer-text")).toHaveValue("");
    await other.close();
    // The cut page lists it too, and a note there keeps its place in the cut.
    await page.goto(`/#shows/${slug}/direct/e01/cut`);
    await expect(page.getByTestId("thread")).toHaveCount(1);
    await expect(page.getByTestId("thread")).toContainText("Shot 01 · v1");
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("c");
    await page.getByTestId("composer-text").pressSequentially("in the cut");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread")).toHaveCount(2);
    const cut = (await threadsOf(page, dir)).find((row) => row.id !== saved.id)!;
    expect(cut.episode).toBe("e01");
    expect(cut.messages[0].cites[0]).toMatchObject({ take: `${E01[0]}/v1`, cut: { episode: "e01", clip: 0, time: 1 } });
    expect(errors).toEqual([]);
  });

  test("range and box (COREPRODUC-897): cite a range, play it, draw a box, Escape, a chip plays its range", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-range-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    const text = page.getByTestId("composer-text");
    for (let i = 0; i < 5; i++) await page.getByTestId("player-forward").click();
    // Range: one second from the frame on screen, paused; Cite range takes the place of Cite this frame.
    await page.getByTestId("cut-play").click();
    await citeFrom(page, "cite-range-open");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    const from = await handle(page, "range-start");
    expect(await handle(page, "range-end")).toBe(from + 24);
    expect(await playhead(page)).toBeCloseTo(from / 24, 3);
    await expect(page.getByTestId("range-length")).toHaveText("1.0 s");
    await expect(page.getByTestId("range-start")).toBeFocused();
    await expect(page.getByTestId("range-cite")).toHaveAccessibleName("Cite range");
    // The handles are sliders: one frame, one second, the limits; they never cross, and the picture shows their frame.
    await page.keyboard.press("ArrowRight");
    expect(await handle(page, "range-start")).toBe(from + 1);
    expect(await playhead(page)).toBeCloseTo((from + 1) / 24, 3);
    await page.keyboard.press("End");
    expect(await handle(page, "range-start")).toBe(from + 23);
    await page.keyboard.press("Home");
    expect(await handle(page, "range-start")).toBe(0);
    await page.keyboard.press("Shift+ArrowRight");
    expect(await handle(page, "range-start")).toBe(24);
    await page.getByTestId("range-end").focus();
    await page.keyboard.press("Home");
    expect(await handle(page, "range-end")).toBe(25);
    expect(await playhead(page)).toBeCloseTo(24 / 24, 3); // the last frame
    // A mouse drag on the end handle: whole frames, and the picture shows the last one.
    await dragHandle(page, "range-end", 60);
    await expect.poll(() => handle(page, "range-end")).toBeGreaterThan(25); // on a busy computer the last move is drawn a moment later
    const end = await handle(page, "range-end");
    expect(await playhead(page)).toBeCloseTo((end - 1) / 24, 3);
    await expect(page.getByTestId("range-length")).toHaveText(`${((end - 24) / 24).toFixed(1)} s`);
    // A seek while Play range plays goes on from there, past the end of the range (review of #906).
    await page.getByTestId("range-play").click();
    await page.getByTestId("player-picture").press("Home");
    await expect.poll(() => playhead(page), { timeout: 15_000 }).toBeGreaterThan((end + 2) / 24);
    await page.getByTestId("player-picture").press(" ");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    // A box on a frame outside the open range is a citation of that frame, never the range's mark (review of #906).
    await dragOn(page, [0.2, 0.3], [0.5, 0.7]);
    await expect(page.getByTestId("composer-cite")).toHaveCount(1);
    await expect(page.getByTestId("composer-cite")).not.toContainText("–");
    await page.getByTestId("composer-remove").click();
    await expect(page.getByTestId("range-band")).toHaveCount(1);
    // Play range plays from its start and stops on its last frame.
    await page.getByTestId("range-play").click();
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play", { timeout: 10_000 });
    expect(await playhead(page)).toBeCloseTo((end - 1) / 24, 3);
    // A drag on the paused picture draws a box live; with a range open it stays with the range, unsent.
    await dragOn(page, [0.2, 0.3], [0.5, 0.7], false, async () => {
      await expect(page.getByTestId("draw-box")).toHaveCount(1);
    });
    await expect(page.getByTestId("draw-box")).toHaveCount(0);
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play"); // a drag never plays
    await expect(page.getByTestId("composer-cite")).toHaveCount(0);
    await expect(page.locator('[data-testid="agent-marks"][data-note="draft"]').getByTestId("agent-mark")).toHaveText("1");
    expect(await page.evaluate(() => String(window.getSelection()))).toBe(""); // and selects no text
    // Escape during a drag cancels it; the range and its box stay.
    await dragOn(page, [0.6, 0.6], [0.9, 0.9], false, async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("draw-box")).toHaveCount(0);
    });
    await expect(page.getByTestId("range-band")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "range_box_desktop.png") });
    // C cites the range: one chip with its times and "box"; the note is not sent.
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("c");
    await expect(page.getByTestId("range-band")).toHaveCount(0);
    await expect(page.getByTestId("composer-cite")).toHaveCount(1);
    await expect(page.getByTestId("composer-cite")).toContainText(`v1 · 0:01.0–0:${((end - 1) / 24).toFixed(1).padStart(4, "0")} · box`);
    await expect(text).toHaveValue("[1] ");
    await expect(text).toBeFocused();
    await expect(page.getByTestId("thread")).toHaveCount(0);
    // No range open: a box is on the frame on screen, a box under 1 % is a point, and it stays inside the picture.
    await page.getByTestId("player-picture").press("Home");
    await dragOn(page, [0.7, 0.6], [1.3, 1.4]);
    await dragOn(page, [0.4, 0.4], [0.405, 0.45]);
    await expect(page.getByTestId("composer-cite")).toHaveCount(3);
    await expect(page.getByTestId("composer-cite").nth(1)).toContainText("v1 · 0:00.0 · box");
    await expect(page.getByTestId("composer-cite").nth(2)).toContainText("· point");
    // R opens a range again; Escape (and ×) close it and bring back the frame from before.
    await page.getByTestId("player-picture").press("Shift+ArrowRight");
    await page.getByTestId("player-picture").press("r");
    await expect(page.getByTestId("range-band")).toHaveCount(1);
    await page.getByTestId("range-end").press("End");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("range-band")).toHaveCount(0);
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", E01[0]); // the page stays
    expect(await playhead(page)).toBeCloseTo(1, 3);
    await expect(page.getByTestId("player-picture")).toBeFocused();
    await page.keyboard.press("r");
    await page.getByTestId("range-cancel").click();
    await expect(page.getByTestId("range-band")).toHaveCount(0);
    await text.fill("Warmer here [1] and [2] [3]");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread")).toHaveCount(1);
    const [saved] = await threadsOf(page, dir);
    const [range, frame, point] = saved.messages[0].cites;
    expect([range.time, range.end, range.until]).toEqual([1, (end - 1) / 24, end / 24]);
    expect(range.mark).toMatchObject({ kind: "box" });
    expect([range.mark.x, range.mark.y, range.mark.w, range.mark.h].map((v: number) => Math.round(v * 10) / 10)).toEqual([0.2, 0.3, 0.3, 0.4]);
    expect([frame.time, frame.end, frame.mark.kind]).toEqual([0, null, "box"]);
    expect(frame.mark.x + frame.mark.w).toBeCloseTo(1, 3); // the pointer left the picture: the box stops at its edge
    expect(frame.mark.y + frame.mark.h).toBeCloseTo(1, 3);
    expect(point.mark).toMatchObject({ kind: "point" });
    // A sent range chip goes to its first frame and plays through its last frame, then stops; its box shows.
    await page.getByTestId("player-picture").press("End");
    await page.getByTestId("thread").getByTestId("cite").first().click();
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play", { timeout: 10_000 });
    expect(await playhead(page)).toBeCloseTo((end - 1) / 24, 3);
    await expect(page.getByTestId("agent-mark")).toHaveText("1");
    expect(errors).toEqual([]);
  });

  test("range in the full cut (COREPRODUC-897): one citation for each clip, all or none at the limit; no Range on a keyframe", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-range-cut-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/e01/cut`);
    await expect(page.getByTestId("cut-clip")).toHaveCount(10);
    await framed(page);
    // Half a second before the second clip: a one-second range spans two clips.
    await page.getByTestId("cut-clip").nth(1).press("Enter"); // its start
    const second = await playhead(page);
    for (let i = 0; i < 12; i++) await page.getByTestId("player-picture").press("ArrowLeft");
    await citeFrom(page, "cite-range-open");
    await dragOn(page, [0.1, 0.1], [0.4, 0.5]);
    await page.getByTestId("range-cite").click();
    await expect(page.getByTestId("composer-cite")).toHaveCount(2);
    await expect(page.getByTestId("composer-cite").nth(0)).toContainText("Shot 01 · v1");
    await expect(page.getByTestId("composer-cite").nth(1)).toContainText(`Shot 02 · v2 · 0:${second.toFixed(1).padStart(4, "0")}–`);
    await expect(page.getByTestId("composer-text")).toHaveValue("[1] [2] ");
    // At the limit of 20 the whole range is refused, and the composer says so.
    for (let i = 0; i < 17; i++) await page.getByTestId("player-picture").press("c"); // a citation moves the focus to the text
    await expect(page.getByTestId("composer-cite")).toHaveCount(19);
    await page.getByTestId("player-picture").press("End");
    await page.getByTestId("cut-clip").nth(1).press("Enter"); // its start
    for (let i = 0; i < 12; i++) await page.getByTestId("player-picture").press("ArrowLeft");
    await page.getByTestId("player-picture").press("r");
    await page.getByTestId("player-picture").press("c");
    await expect(page.getByTestId("composer-error")).toHaveText("A note has at most 20 citations: this range needs 2.");
    await expect(page.getByTestId("composer-cite")).toHaveCount(19);
    await expect(page.getByTestId("range-band")).toHaveCount(1);
    await page.getByTestId("range-cancel").click();
    for (let i = 0; i < 17; i++) await page.getByTestId("composer-remove").last().click();
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread")).toHaveCount(1);
    const cites = (await threadsOf(page, dir))[0].messages[0].cites;
    expect(cites.map((cite: any) => [cite.take, cite.cut.clip])).toEqual([[`${CUT[0]}/v1`, 0], [`${CUT[1]}/v2`, 1]]);
    expect(cites[1]).toMatchObject({ time: 0, end: expect.any(Number), cut: { time: expect.closeTo(second, 3) } });
    expect(cites[0].end).toBeGreaterThan(cites[0].time); // the first clip's part is a range too
    expect(cites.every((cite: any) => cite.mark?.kind === "box")).toBe(true);
    // A sent chip of the cut plays its part and stops.
    await page.getByTestId("thread").getByTestId("cite").nth(1).click();
    await expect.poll(() => playhead(page), { timeout: 10_000 }).toBeCloseTo(second + cites[1].end, 2); // from `second`: it played
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
    // A keyframe take has no range: Shot 08 is a Scene 2 still.
    await page.goto(`/#shows/${slug}/direct/${E01[7]}`);
    await pictureMenu(page);
    await expect(page.getByTestId("cite-range-open")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await page.keyboard.press("r");
    await expect(page.getByTestId("range-band")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("threads: an agent reply, Reply, Settle and Reopen, a failed send, a removed take, a poll while typing (COREPRODUC-851)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-threads-${Date.now()}`);
    const cite = { take: `${E01[0]}/v1`, time: 1, until: 1 + 1 / 24 };
    const posted = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["Warmer ", { cite: 1 }], cites: [cite] } })).json();
    await agent(page, "reply", { path: dir, thread: posted.thread, text: "On it: <i>warmer</i> in v2.", agent: "Claude" });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    const thread = page.locator(`[data-thread="${posted.thread}"]`);
    await expect(thread.getByTestId("thread-message")).toHaveCount(2);
    await expect(thread.getByTestId("thread-message").nth(1)).toContainText("ClaudeAgent");
    await expect(thread.getByTestId("thread-message").nth(1)).toContainText("On it: <i>warmer</i> in v2."); // text, never HTML
    await expect(thread.getByTestId("thread-message").first().getByTestId("cite")).toHaveText("1v1 · 0:01.0");
    await page.screenshot({ path: path.join(shots, "notes_answered.png") });
    // Reply: the chip shows the number that the citation gets in the thread.
    await thread.getByTestId("thread-reply").click();
    await expect(page.getByTestId("composer")).toContainText("Reply to Warmer");
    await expect(page.getByTestId("composer-text")).toBeFocused();
    await citeFrom(page);
    await expect(page.getByTestId("composer-cite").locator("i")).toHaveText("2");
    await page.keyboard.type("and here too");
    // A failed send keeps the words and the chips, and says why.
    let fail = true;
    await page.route("**/vinci-api/olf/threads", (route) => (route.request().method() === "POST" && fail ? ((fail = false), route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) })) : route.fallback()));
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-error")).toHaveText("disk full");
    await expect(page.getByTestId("composer-text")).toHaveValue("[2] and here too");
    await expect(page.getByTestId("composer-cite")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "notes_send_failed.png") });
    await page.getByTestId("composer-send").click();
    await expect(thread.getByTestId("thread-message")).toHaveCount(3);
    await expect(page.getByTestId("composer-error")).toHaveText("");
    expect((await threadsOf(page, dir))[0].messages[2].cites[0].n).toBe(2);
    // A poll while the director types moves neither the focus nor the cursor, and closes no menu.
    const text = page.getByTestId("composer-text");
    await text.fill("Keep the flame");
    await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
    await agent(page, "reply", { path: dir, thread: posted.thread, text: "Done.", agent: "Claude" });
    await expect(thread.getByTestId("thread-message")).toHaveCount(4);
    await expect(text).toBeFocused();
    expect(await text.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.value])).toEqual([5, "Keep the flame"]);
    const more = await menu(thread);
    await agent(page, "reply", { path: dir, thread: posted.thread, text: "One more.", agent: "Claude" });
    await expect(thread.getByTestId("thread-message")).toHaveCount(5);
    await expect(more).toBeVisible();
    // Settle: the thread folds into Settled, the focus stays near, and Reopen brings it back.
    await more.getByTestId("thread-settle").click();
    const settled = page.getByTestId("threads-settled");
    await expect(settled.locator("summary")).toHaveText("Settled · 1");
    await expect(settled.locator("summary")).toBeFocused();
    await expect(thread).toBeHidden();
    await settled.locator("summary").click();
    await expect(thread).toContainText("Settled");
    await page.screenshot({ path: path.join(shots, "notes_settled.png") });
    await expect((await menu(thread)).getByTestId("thread-settle")).toHaveText("Reopen");
    await thread.getByTestId("thread-settle").click();
    await expect(settled).toHaveCount(0);
    await expect(thread.getByTestId("thread-more")).toBeFocused();
    // A new message opens a settled thread again.
    await (await menu(thread)).getByTestId("thread-settle").click();
    await expect(settled).toHaveCount(1);
    await agent(page, "reply", { path: dir, thread: posted.thread, text: "A last word.", agent: "Claude" });
    await expect(settled).toHaveCount(0);
    await expect(thread).toBeVisible();
    // A take that goes away: its chip says so, and a draft that cites it is refused with the reason.
    const [v2] = (await agent(page, "render", { path: dir, shot: E01[2], kind: "video" })).takes;
    await page.goto(`/#shows/${slug}/direct/${E01[2]}`);
    await page.locator(`[data-take="${v2}"]`).click();
    await framed(page);
    await citeFrom(page);
    await page.keyboard.type("too dark");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread")).toHaveCount(1);
    await citeFrom(page);
    await page.keyboard.type("still too dark");
    for (const end of [".yaml", ".inputs.json"]) rmSync(path.join(dir, "takes", `${v2}${end}`), { force: true });
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("composer-error")).toContainText("no such take");
    await expect(page.getByTestId("composer-text")).toHaveValue("[1] still too dark");
    await page.reload();
    await expect(page.getByTestId("composer-cite")).toContainText(`${v2.split("/").pop()} is gone`); // the draft survives the reload
    const gone = page.getByTestId("thread").getByTestId("cite");
    await expect(gone).toHaveText(`1${v2.split("/").pop()} is gone`);
    await expect(gone).toHaveAttribute("aria-disabled", "true");
    expect(errors.filter((line) => !/status of 500|400|422/.test(line))).toEqual([]); // the refused sends above
  });

  test("composer faults: no empty note, no double note, nothing lost in a send, a thread or a file that is gone, Enter on Settled (COREPRODUC-851)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-faults-${Date.now()}`);
    const posts = count(page, "POST", "/threads");
    const [text, sendButton, chips, thread] = [page.getByTestId("composer-text"), page.getByTestId("composer-send"), page.getByTestId("composer-cite"), page.getByTestId("thread")];
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    // An empty note, or only spaces: nothing goes out.
    await sendButton.click({ force: true }); // aria-disabled: a person can still press it
    await text.fill("    ");
    await text.press("ControlOrMeta+Enter");
    expect(posts()).toBe(0);
    // A press on the bar above the picture pins nothing (this take is wider than 16:9).
    const pic = (await page.getByTestId("player-picture").boundingBox())!;
    await page.mouse.click(pic.x + pic.width / 2, pic.y + 12);
    await expect(chips).toHaveCount(0);
    // The answer of a send is lost: the same note does not go in twice, and the composer clears by itself.
    const post = (route: Route) => route.request().method() === "POST";
    await page.route("**/vinci-api/olf/threads", async (route) => (post(route) ? (await route.fetch(), route.abort()) : route.fallback()));
    await text.fill("Warmer light");
    await sendButton.click();
    await expect(text).toHaveValue("");
    await expect(page.getByTestId("composer-error")).toHaveText("");
    await expect(thread).toHaveCount(1);
    await page.unroute("**/vinci-api/olf/threads");
    // A slow send: a citation added meanwhile does not go in and get lost, and a page left meanwhile does not bring the note back.
    await page.route("**/vinci-api/olf/threads", async (route) => (post(route) ? (await new Promise((done) => setTimeout(done, 1500)), route.fallback()) : route.fallback()));
    await citeFrom(page);
    await page.keyboard.type("first");
    await sendButton.click();
    await page.getByTestId("player-picture").focus();
    await page.keyboard.press("c");
    await expect(chips).toHaveCount(0); // Send clears the composer at once, and C cites nothing before the answer
    await expect(thread).toHaveCount(2);
    await expect(chips).toHaveCount(0);
    await text.fill("Sent while I leave");
    await sendButton.click();
    await page.getByTestId("direct-back").click();
    await expect.poll(async () => (await threadsOf(page, dir)).length).toBe(3);
    await card(page, E01[0]).click();
    await expect(thread).toHaveCount(3);
    await expect(text).toHaveValue("");
    await page.unroute("**/vinci-api/olf/threads");
    // The thread of a reply goes away: × makes the draft a new note.
    const gone = (await threadsOf(page, dir))[0].id;
    await unfoldThreads(page);
    await page.locator(`[data-thread="${gone}"]`).getByTestId("thread-reply").click();
    await text.fill("Still here");
    rmSync(path.join(dir, "threads", `${gone}.yaml`));
    await expect(thread).toHaveCount(2);
    await sendButton.click();
    await expect(page.getByTestId("composer-error")).toContainText("no thread");
    await page.getByTestId("composer-new").click();
    await sendButton.click();
    await expect(thread).toHaveCount(3);
    // Settle puts the focus on "Settled · 1": Enter opens it, and approves no take.
    await page.request.patch("/vinci-api/olf/take", { data: { path: dir, take: `${E01[0]}/v1`, status: "draft" } });
    const edits = count(page, "PATCH", "/take");
    await page.reload();
    await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
    await unfoldThreads(page);
    await (await menu(thread.first())).getByTestId("thread-settle").click();
    await expect(page.getByTestId("threads-settled").locator("summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("threads-settled")).toHaveAttribute("open", "");
    expect(edits()).toBe(0);
    // No picture to point at: the note names its shot, so the director can ask for a new take there (COREPRODUC-1012).
    rmSync(path.join(dir, "takes", `${E01[3]}/v1.mp4`));
    await page.goto(`/#shows/${slug}/direct/${E01[3]}`);
    await page.reload();
    const before = posts();
    await text.fill("Where does this go?");
    await sendButton.click();
    await expect(thread.filter({ hasText: "Where does this go?" })).toHaveCount(1);
    await expect(text).toHaveValue("");
    expect(posts()).toBe(before + 1);
    const { threads } = await (await page.request.get("/vinci-api/olf/threads", { params: { path: dir } })).json();
    expect(threads[0]).toMatchObject({ shot: E01[3], messages: [{ cites: [] }] });
    expect(errors.filter((line) => !/status of 400|404|ERR_FAILED/.test(line))).toEqual([]);
  });

  test("the words typed right after Send are the next note: a slow answer, a refused send, a lost answer, a page left, a correction (COREPRODUC-1002)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-ahead-${Date.now()}`);
    const [text, sendButton, chips, thread, failed] = [page.getByTestId("composer-text"), page.getByTestId("composer-send"), page.getByTestId("composer-cite"), page.getByTestId("thread"), page.getByTestId("composer-error")];
    const words = async () => (await threadsOf(page, dir)).flatMap((row: any) => row.messages.map((one: any) => one.parts.filter((part: unknown) => typeof part === "string").join("").trim())).sort();
    const sendAndType = async (next: string, click = false) => {
      await (click ? sendButton.click() : text.press("ControlOrMeta+Enter"));
      await page.keyboard.type(next); // before the answer
      await expect(sendButton).toHaveAttribute("aria-busy", "true");
      await expect(text).toHaveValue(next);
      await expect(chips).toHaveCount(0);
      // From here on, each text that the composer shows, also for one moment.
      await page.getByTestId("composer").evaluate((form) => {
        const all: string[] = ((window as any).shown = []);
        new MutationObserver(() => all.push(form.textContent || "")).observe(form, { subtree: true, childList: true, characterData: true });
      });
    };
    const shown = async () => (await page.evaluate(() => (window as any).shown as string[])).join("|");
    let answer: "slow" | "refused" | "lost" = "slow";
    await page.route("**/vinci-api/olf/threads", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (answer === "lost") await route.fetch();
      await new Promise((done) => setTimeout(done, 1000));
      return answer === "slow" ? route.fallback() : answer === "lost" ? route.abort() : route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) });
    });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    // A slow answer: Send clears the field at once, and no letter is lost when the answer comes. A click on Send leaves the focus in the field.
    await citeFrom(page);
    await page.keyboard.type("One");
    await sendAndType("Two", true);
    await expect(thread).toHaveCount(1);
    await expect(sendButton).toHaveAttribute("aria-busy", "false");
    expect(await shown()).not.toContain("One");
    await page.keyboard.type(" and more");
    await expect(text).toHaveValue("Two and more");
    expect(await words()).toEqual(["One"]);
    // A refused send: its words and its citation come back, above those typed since then. The caret stays in these.
    answer = "refused";
    await citeFrom(page);
    await sendAndType("Three");
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowLeft");
    await expect(failed).toHaveText("disk full");
    await expect(text).toHaveValue("Two and more [1] \nThree");
    await expect(chips).toHaveCount(1);
    await page.keyboard.type("Now ");
    await expect(text).toHaveValue("Two and more [1] \nNow Three");
    // A lost answer: the note is there, so its words and the error never show, not even for the moment of one key.
    answer = "lost";
    await sendAndType("Four");
    await expect(thread).toHaveCount(2);
    await expect(sendButton).toHaveAttribute("aria-busy", "false");
    await expect(text).toHaveValue("Four");
    expect(await shown()).not.toMatch(/Three|failed/i);
    // A page left before the answer: the words are in the field when the person comes back.
    answer = "slow";
    await sendAndType("Five");
    await page.getByTestId("direct-back").click();
    await expect.poll(async () => (await words()).length).toBe(3);
    await card(page, E01[0]).click();
    await expect(thread).toHaveCount(3);
    await expect(text).toHaveValue("Five");
    // A correction: the words go behind the note that waited.
    await unfoldThreads(page);
    await page.getByTestId("message-more").first().click();
    await page.getByTestId("message-edit").click();
    await expect(page.getByTestId("composer-editing")).toBeVisible();
    await page.keyboard.type("!");
    await sendAndType("Six");
    await expect(page.getByTestId("composer-editing")).toHaveCount(0);
    await expect(text).toHaveValue("Five\nSix");
    await page.keyboard.type(" and seven");
    await expect(text).toHaveValue("Five\nSix and seven");
    expect(errors.filter((line) => !/status of 500|ERR_FAILED/.test(line))).toEqual([]);
  });

  test("chips in the text: one character, its frame, undo, and exact while typing, scrolling and resizing (COREPRODUC-897)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-chips-${Date.now()}`);
    const [text, chips, tokens] = [page.getByTestId("composer-text"), page.getByTestId("composer-cite"), page.getByTestId("composer-chips").locator(".olf-chip-token")];
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await text.fill("The lamp");
    for (let i = 0; i < 3; i++) await page.getByTestId("player-forward").click();
    await citeFrom(page);
    await page.keyboard.type("is cold [7] and");
    await page.getByTestId("player-forward").click();
    await citeFrom(page);
    await expect(text).toHaveValue("The lamp [1] is cold [7] and [2] ");
    // Each [n] of a citation is a chip on its own characters; [7] cites nothing, so it stays text.
    await expect(tokens).toHaveText(["[1]", "[2]"]);
    expect(await misaligned(page)).toBeLessThan(0.5);
    await page.locator(".olf-composer").screenshot({ path: path.join(shots, "notes_chips.png") });
    // ← and → step over a chip, and a press in it puts the caret beside it; a selection takes it whole.
    await caretAt(text, 12);
    await text.press("ArrowLeft");
    expect(await caretOf(text)).toEqual([9, 9]);
    await text.press("ArrowRight");
    expect(await caretOf(text)).toEqual([12, 12]);
    await text.press("ArrowRight");
    expect(await caretOf(text)).toEqual([13, 13]); // a plain character is one step
    const chip = (await tokens.first().boundingBox())!;
    await page.mouse.click(chip.x + chip.width * 0.3, chip.y + chip.height / 2);
    await expect.poll(() => caretOf(text)).toEqual([9, 9]);
    await page.mouse.click(chip.x + chip.width * 0.75, chip.y + chip.height / 2);
    await expect.poll(() => caretOf(text)).toEqual([12, 12]);
    await text.press("Shift+ArrowLeft");
    await expect.poll(() => caretOf(text)).toEqual([9, 12]);
    // Backspace after a chip takes its [n] and its citation, and the later numbers move down. Undo gives both back.
    await caretAt(text, 12);
    await text.press("Backspace");
    await expect(text).toHaveValue("The lamp  is cold [7] and [1] ");
    await expect(chips.locator("i")).toHaveText(["1"]);
    expect(await caretOf(text)).toEqual([9, 9]);
    await text.press("ControlOrMeta+z");
    await expect(text).toHaveValue("The lamp [1] is cold [7] and [2] ");
    await expect(chips.locator("i")).toHaveText(["1", "2"]);
    expect(await caretOf(text)).toEqual([12, 12]);
    // Delete before a chip does the same.
    await caretAt(text, 29);
    await text.press("Delete");
    await expect(text).toHaveValue("The lamp [1] is cold [7] and  ");
    await expect(chips).toHaveCount(1);
    await text.press("ControlOrMeta+z");
    await expect(chips).toHaveCount(2);
    // A selection cut or typed over is another edit: the row above the field keeps the citation, as before.
    await caretAt(text, 29, 32);
    await page.keyboard.type("x");
    await expect(text).toHaveValue("The lamp [1] is cold [7] and x ");
    await expect(tokens).toHaveText(["[1]"]);
    await expect(chips).toHaveCount(2);
    // A press on a chip above the field shows its frame.
    const draft = await draftOf(page, dir, E01[0]);
    await page.getByTestId("player-picture").press("Home");
    await page.getByTestId("composer-cite-go").nth(1).click();
    await expect.poll(() => playhead(page)).toBeCloseTo(draft.cites[1].time, 3);
    await page.getByTestId("composer-cite-go").nth(0).click();
    await expect.poll(() => playhead(page)).toBeCloseTo(draft.cites[0].time, 3);
    // The chips stay on their characters with long words, line breaks, a scroll and a resize.
    await caretAt(text, (await text.inputValue()).length);
    await page.keyboard.type("a-very-long-word-with-no-break-at-all-and-more-and-more-letters-to-wrap");
    for (let i = 0; i < 14; i++) await page.keyboard.press("Enter"); // more than the field shows
    await page.keyboard.type("last line");
    await citeFrom(page);
    await expect(tokens).toHaveText(["[1]", "[3]"]);
    expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight && el.scrollTop > 0)).toBe(true);
    expect(await misaligned(page)).toBeLessThan(0.5);
    await text.evaluate((el) => (el.scrollTop = 20));
    expect(await misaligned(page)).toBeLessThan(0.5);
    await page.setViewportSize({ width: 1280, height: 720 });
    expect(await misaligned(page)).toBeLessThan(0.5);
    await text.evaluate((el) => (el.style.height = "220px")); // as the field's own resize handle
    expect(await misaligned(page)).toBeLessThan(0.5);
    await page.evaluate(() => localStorage.setItem("vinci-theme", "graphite"));
    await page.reload();
    await expect(tokens).toHaveText(["[1]", "[3]"]);
    expect(await misaligned(page)).toBeLessThan(0.5);
    await page.locator(".olf-composer").screenshot({ path: path.join(shots, "notes_chips_graphite.png") });
    await page.evaluate(() => localStorage.setItem("vinci-theme", "paper"));
    expect(errors).toEqual([]);
  });

  test("correct, delete and rename a note: Edit keeps the page's draft, Delete asks once more, no number twice (COREPRODUC-897)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-edit-${Date.now()}`);
    const cite = { take: `${E01[0]}/v1`, time: 1, until: 1 + 1 / 24 };
    const posted = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["The lamp ", { cite: 1 }, " is too cold"], cites: [cite] } })).json();
    await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, thread: posted.thread, marks: [BOX], text: "Here is the lamp.", agent: "Claude" });
    const [text, thread, messages, title] = [page.getByTestId("composer-text"), page.getByTestId("thread"), page.getByTestId("thread-message"), page.getByTestId("thread-title-input")];
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await expect(messages).toHaveCount(2);
    // Only the director's own message has a ⋯.
    await expect(messages.nth(0).getByTestId("message-more")).toHaveCount(1);
    await expect(messages.nth(1).getByTestId("message-more")).toHaveCount(0);
    await text.fill("Words I did not send");
    await citeFrom(page);
    const unsent = await text.inputValue();
    // Edit: its words and citation go in the composer, with the thread's next number ([2] is the agent's box).
    await messages.nth(0).getByTestId("message-more").click();
    // The Mac app and Safari give the focus to the thread when a menu item is pressed: the menu stays, so the click counts (COREPRODUC-950).
    await thread.evaluate((el: HTMLElement) => el.focus());
    await page.getByTestId("message-edit").click();
    await expect(page.getByTestId("composer-editing")).toContainText("Edit your note");
    await expect(text).toHaveValue("The lamp [3] is too cold");
    await expect(text).toBeFocused();
    expect(await caretOf(text)).toEqual([24, 24]);
    await expect(messages.nth(0)).toHaveAttribute("data-editing", "true");
    await expect(page.getByTestId("composer-chips").locator(".olf-chip-token")).toHaveText(["[3]"]);
    await page.locator(".olf-marked").screenshot({ path: path.join(shots, "notes_edit.png") });
    await page.keyboard.type(", warmer please");
    await page.getByTestId("composer-send").click();
    // Send writes the correction in the note's place; the page's draft comes back.
    await expect(text).toHaveValue(unsent);
    await expect(page.getByTestId("composer-cite")).toHaveCount(1);
    await expect(page.getByTestId("composer-editing")).toHaveCount(0);
    await expect(messages.nth(0)).toContainText("is too cold, warmer please");
    await expect(messages.nth(0)).toContainText("edited");
    await expect(messages.nth(1)).toContainText("Here is the lamp.");
    let [row] = await threadsOf(page, dir);
    expect(row.messages.map((one: any) => [one.by.role, one.replaced_by || ""])).toEqual([["director", row.messages[2].id], ["agent", ""], ["director", ""]]);
    expect(row.messages[2].cites).toMatchObject([{ n: 3, take: cite.take, time: 1 }]);
    // Edit again, then ×: the page's draft is back as it was, and the focus is in the field.
    await messages.nth(0).getByTestId("message-more").click();
    await page.getByTestId("message-edit").click();
    await expect(text).toHaveValue("The lamp [4] is too cold, warmer please");
    await page.getByTestId("composer-stop").click();
    await expect(text).toHaveValue(unsent);
    await expect(text).toBeFocused();
    // Reply does not drop a changed correction; when another window corrects the note, the words become a reply.
    await messages.nth(0).getByTestId("message-more").click();
    await page.getByTestId("message-edit").click();
    await text.fill("My second correction [4]");
    await thread.getByTestId("thread-reply").click();
    await expect(page.getByTestId("composer-error")).toContainText("Send your correction first");
    await expect(text).toHaveValue("My second correction [4]");
    const now = row.messages[2];
    await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["The lamp ", { cite: 1 }, " is too cold, warmer please"], cites: [cite], replaces: now.id } });
    await expect(page.getByTestId("composer-editing")).toHaveCount(0);
    await expect(page.getByTestId("composer-error")).toContainText("Your words are now a reply");
    await expect(text).toHaveValue("My second correction [4]");
    await page.getByTestId("composer-send").click();
    await expect(messages).toHaveCount(3);
    await expect(text).toHaveValue(unsent);
    [row] = await threadsOf(page, dir);
    await page.request.delete("/vinci-api/olf/threads", { data: { path: dir, thread: posted.thread, message: row.messages[row.messages.length - 1].id } });
    await expect(messages).toHaveCount(2);
    // Rename: Enter saves, Escape stops, 60 characters at most, and an empty title is the first words again.
    await (await menu(thread)).getByTestId("thread-rename").click();
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute("maxlength", "60");
    await title.fill("Lamp colour");
    await title.press("Enter");
    await expect(thread.locator(".olf-thread-title")).toHaveText("Lamp colour");
    await expect(thread.getByTestId("thread-more")).toBeFocused();
    // A long title wraps, and ⋯ stays at its right (it dropped under the title: found in the recording of this change).
    await (await menu(thread)).getByTestId("thread-rename").click();
    await title.fill("The lamp is too cold here, make it warmer and softer too, OK");
    await title.press("Enter");
    await expect(thread.locator(".olf-thread-title")).toContainText("softer too, OK");
    await page.setViewportSize({ width: 1000, height: 900 }); // a narrow column
    const [name, more] = [(await thread.locator(".olf-thread-title").boundingBox())!, (await thread.getByTestId("thread-more").boundingBox())!];
    expect(name.height).toBeGreaterThan(30); // two lines
    expect(more.x).toBeGreaterThanOrEqual(name.x + name.width);
    await page.setViewportSize({ width: 1440, height: 900 });
    await (await menu(thread)).getByTestId("thread-rename").click();
    await title.fill("Lamp colour");
    await title.press("Enter");
    await expect(thread.locator(".olf-thread-title")).toHaveText("Lamp colour");
    await (await menu(thread)).getByTestId("thread-rename").click();
    await title.fill("Something else");
    await title.press("Escape");
    await expect(thread.locator(".olf-thread-title")).toHaveText("Lamp colour");
    expect((await threadsOf(page, dir))[0].title).toBe("Lamp colour");
    await (await menu(thread)).getByTestId("thread-rename").click();
    await title.fill("");
    await title.press("Enter");
    await expect(thread.locator(".olf-thread-title")).toHaveText("The lamp is too cold, warmer please");
    // Delete asks once more in place; Escape takes the question back.
    await messages.nth(0).getByTestId("message-more").click();
    const remove = page.getByTestId("message-delete");
    await remove.click();
    await expect(remove).toHaveText("Delete for good");
    await page.keyboard.press("Escape");
    await messages.nth(0).getByTestId("message-more").click();
    await expect(remove).toHaveText("Delete");
    await remove.click();
    await remove.click();
    // The message and its older version are gone for good; the agent's answer (it cites a frame) stays; no number is used twice.
    await expect(messages).toHaveCount(1);
    await expect(messages).toContainText("Here is the lamp.");
    await expect(thread.getByTestId("thread-more")).toBeFocused();
    [row] = await threadsOf(page, dir);
    expect([row.messages.length, row.next_cite]).toEqual([1, 6]); // [4] and [5] are used too
    await thread.getByTestId("thread-reply").click();
    await expect(text).toHaveValue(unsent.replace("[1]", "[6]"));
    // A note whose answers cite nothing would be on no page without it: Delete takes the whole thread and says so.
    const other = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, text: "Too dark", cites: [cite] } })).json();
    await agent(page, "reply", { path: dir, thread: other.thread, text: "Brighter in v2.", agent: "Claude" });
    const lone = page.locator(`[data-thread="${other.thread}"]`);
    await expect(lone.getByTestId("thread-message")).toHaveCount(2);
    await lone.getByTestId("message-more").click();
    await page.getByTestId("message-delete").click();
    await expect(page.getByTestId("message-delete")).toHaveText("Delete with the answers");
    // An answer that the page has not shown yet does not go with it: the page says so, and shows it.
    await page.route("**/olf/threads?*", (route) => route.abort());
    await agent(page, "reply", { path: dir, thread: other.thread, text: "One more answer.", agent: "Claude" });
    const refused = page.waitForResponse((one) => one.request().method() === "DELETE");
    await page.getByTestId("message-delete").click();
    expect((await refused).status()).toBe(400);
    await page.unroute("**/olf/threads?*");
    await expect(page.getByTestId("threads").getByText("A new message came in this note")).toBeVisible();
    await expect(lone.getByTestId("thread-message")).toHaveCount(3);
    await (await menu(lone)).getByTestId("thread-delete").click();
    await expect(page.getByTestId("thread-delete")).toHaveText("Delete note and answers");
    await page.keyboard.press("Escape");
    await lone.getByTestId("message-more").click();
    await page.getByTestId("message-delete").click();
    await page.getByTestId("message-delete").click();
    await expect(lone).toHaveCount(0);
    await expect(thread.getByTestId("thread-more")).toBeFocused();
    expect((await threadsOf(page, dir)).map((one) => one.id)).toEqual([posted.thread]);
    // Delete note takes the whole thread with its answers, and its file.
    await (await menu(thread)).getByTestId("thread-delete").click();
    await expect(page.getByTestId("thread-delete")).toHaveText("Delete for good"); // one message is left in it
    await page.getByTestId("thread-delete").click();
    await expect(thread).toHaveCount(0);
    await expect(text).toBeFocused();
    expect(await threadsOf(page, dir)).toEqual([]);
    expect(existsSync(path.join(dir, "threads", `${posted.thread}.yaml`))).toBe(false);
    // One short note: the ⋯ of its message is low in a short list, and its whole menu shows.
    await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["Short ", { cite: 1 }, " here."], cites: [cite] } });
    await expect(messages).toHaveCount(1);
    await messages.nth(0).getByTestId("message-more").click();
    await menuShown(page);
    expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]); // 400: the delete that was refused
  });

  test("files in a note: paper clip, paste, drop, remove, files only, reload, open, edit (COREPRODUC-865)", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-files-${Date.now()}`);
    const video: Attached = { name: "walk test.mp4", mimeType: "video/mp4", buffer: readFileSync(path.join(dir, "takes", E01[0], "v1.mp4")) };
    const before = await (await page.request.get(`/vinci-api/olf/show?path=${encodeURIComponent(dir)}`)).json();
    const logs: string[] = [];
    page.on("console", (msg) => logs.push(msg.text()));
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    const box = page.getByTestId("composer");
    const chips = box.getByTestId("note-file");
    const text = page.getByTestId("composer-text");
    const send = page.getByTestId("composer-send");
    // The paper clip is the first control under the text; the same file can be chosen again.
    const clip = page.getByTestId("composer-clip");
    await expect(clip).toHaveAccessibleName("Add files");
    const [left, right] = [(await clip.boundingBox())!, (await send.boundingBox())!];
    expect(left.x).toBeLessThan(right.x);
    expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(2); // in one row
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), clip.click()]);
    expect(chooser.isMultiple()).toBe(true);
    await chooser.setFiles([PICTURE(dir), SOUND]);
    await expect(chips).toHaveCount(2);
    await expect(chips.first()).toContainText(/coat reference\.png.*(KB|MB)/);
    await expect.poll(() => chips.first().locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    // A paste of text stays text (a Word copy also has a picture); a copy of files has only their names as text.
    await text.fill("Match this coat. ");
    expect(await give(text, "paste", [PICTURE(dir, "word.png")], "some words")).toBe(false);
    expect(await give(text, "paste", [video], "walk test.mp4")).toBe(true);
    await expect(chips).toHaveCount(3);
    // A drop anywhere on the notes, with a line around them while the files are over them.
    const notes = page.getByTestId("threads");
    expect(await give(page.getByTestId("threads-empty"), "dragover", [])).toBe(false); // no files: not ours
    expect(await give(page.getByTestId("threads-empty"), "dragover", [SOUND])).toBe(true);
    await expect(notes).toHaveAttribute("data-dragged", "true");
    await page.screenshot({ path: path.join(shots, "files_drag.png") });
    expect(await give(page.getByTestId("threads-empty"), "drop", [{ ...PICTURE(dir, "door.png"), buffer: Buffer.concat([PICTURE(dir).buffer, Buffer.from("2")]) }])).toBe(true);
    await expect(notes).not.toHaveAttribute("data-dragged", "true");
    await expect(chips).toHaveCount(4);
    // × takes one off, and the focus stays in the composer.
    await chips.nth(3).getByTestId("file-remove").click();
    await expect(chips).toHaveCount(3);
    await expect(clip).toBeFocused();
    // The draft has its files after a reload, and on the way back from another shot.
    await page.reload();
    await expect(chips).toHaveCount(3);
    await page.getByTestId("direct-next").click();
    await expect(chips).toHaveCount(0);
    await page.getByTestId("direct-prev").click();
    await expect(chips).toHaveCount(3);
    await expect(text).toHaveValue("Match this coat. ");
    await page.screenshot({ path: path.join(shots, "files_draft.png") });
    await send.click();
    const thread = page.getByTestId("thread").first();
    const sent = thread.getByTestId("note-file");
    await expect(sent).toHaveCount(3);
    await expect(chips).toHaveCount(0);
    await page.reload();
    await expect(sent).toHaveCount(3);
    await framed(page);
    await page.screenshot({ path: path.join(shots, "files_sent.png") });
    // A press opens the picture, the sound and the video over the page; Escape gives the focus back.
    for (const [i, media] of [[0, "img"], [1, "audio"], [2, "video"]] as const) {
      await sent.nth(i).getByTestId("file-open").click();
      const view = page.getByRole("dialog", { name: ["coat reference.png", "rain.wav", "walk test.mp4"][i] });
      await expect(view.locator(media)).toBeVisible();
      if (media === "img") await expect.poll(() => view.locator("img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      else await expect.poll(() => view.locator(media).evaluate((el) => (el as HTMLMediaElement).readyState)).toBeGreaterThan(0);
      if (media === "audio") await page.screenshot({ path: path.join(shots, "files_sound.png") });
      await page.keyboard.press("Escape");
      await expect(view).toHaveCount(0);
      await expect(sent.nth(i).getByTestId("file-open")).toBeFocused();
    }
    await expect(page).toHaveURL(new RegExp(`direct/${E01[0]}$`)); // Escape did not leave the page
    // Edit has the files of the note; one goes and the words change.
    await thread.getByTestId("message-more").click();
    await page.getByTestId("message-edit").click();
    await expect(chips).toHaveCount(3);
    await chips.nth(1).getByTestId("file-remove").click();
    await text.fill("Match this coat [1]");
    await send.click();
    await expect(thread).toContainText("· edited");
    await expect(sent).toHaveCount(2);
    // A note with files and no words, as a reply.
    await thread.getByTestId("thread-reply").click();
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await page.getByTestId("composer-files").setInputFiles(SOUND);
    await expect(send).toHaveAttribute("aria-disabled", "false");
    await send.click();
    await expect(thread.getByTestId("thread-message")).toHaveCount(2);
    await expect(thread.getByTestId("thread-message").nth(1).getByTestId("note-file")).toContainText("rain.wav");
    // The show has the bytes and the message has the ID; no take, state or price changed; no name in the log.
    const [saved] = await threadsOf(page, dir);
    const kept = saved.messages[2].files[0];
    expect(kept).toEqual({ id: expect.stringMatching(/^asset\/[0-9a-f]{64}$/), name: "rain.wav", type: "audio/wav", size: SOUND.buffer.length, file: expect.stringMatching(/^threads\/files\//) });
    expect(readFileSync(path.join(dir, kept.file)).equals(SOUND.buffer)).toBe(true);
    expect(await (await page.request.get(`/vinci-api/olf/show?path=${encodeURIComponent(dir)}`)).json()).toEqual(before);
    expect(logs.filter((line) => /coat|rain\.wav|walk test/.test(line))).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a file that a note does not take: its type, its size, its bytes, too many, a failed upload; the words stay (COREPRODUC-865)", async ({ page }) => {
    test.setTimeout(180_000);
    const { tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-refused-${Date.now()}`);
    await page.route("**/vinci-api/doctor", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), limits: { upload_bytes: 40_000_000 } } });
    });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await page.reload(); // the limit comes with the boot
    await framed(page);
    const chips = page.getByTestId("composer").getByTestId("note-file");
    const text = page.getByTestId("composer-text");
    const failed = page.getByTestId("composer-error");
    const add = (...files: Attached[]) => page.getByTestId("composer-files").setInputFiles(files);
    const uploads = count(page, "POST", "/../assets");
    await text.fill("Keep these words");
    // A wrong type beside a good one: the good one is there, the other says why.
    await add({ name: "page.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") }, PICTURE(dir));
    await expect(failed).toContainText("page.svg is not a file that a note takes: use PNG");
    await expect(chips).toHaveCount(1);
    await give(text, "drop", [{ name: "long.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(41_000_000) }]);
    await expect(failed).toHaveText("long.mov is 41 MB; this server takes files up to 40 MB.");
    await page.screenshot({ path: path.join(shots, "files_refused.png") });
    expect(uploads()).toBe(0); // neither left the browser
    // An upload that fails, and one that waits: Send says to wait, × stops it.
    await page.route("**/vinci-api/assets", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) }), { times: 1 });
    await add(SOUND);
    await expect(failed).toHaveText("rain.wav was not added: disk full.");
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/vinci-api/assets", async (route) => (await held, route.continue()), { times: 1 });
    await add(SOUND);
    await expect(page.getByTestId("file-upload")).toContainText("rain.wavUploading…");
    await page.screenshot({ path: path.join(shots, "files_uploading.png") });
    await page.getByTestId("composer-send").click({ force: true });
    await expect(failed).toContainText("Your files still upload.");
    await page.getByTestId("file-upload").getByTestId("file-remove").click();
    await expect(page.getByTestId("file-upload")).toHaveCount(0);
    release();
    // Bug fixed (first occurrence, found in a review, COREPRODUC-1037): "Your files still upload" stayed when none did.
    let end = () => {};
    const slow = new Promise<void>((done) => (end = done));
    await page.route("**/vinci-api/assets", async (route) => (await slow, route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) })), { times: 1 });
    await add(SOUND);
    await page.getByTestId("composer-send").click({ force: true });
    await expect(failed).toHaveText("Your files still upload. Send the note when they are there.");
    end();
    await expect(failed).toHaveText("rain.wav was not added: disk full.");
    await add(...["a", "b", "c", "d", "e", "f"].map((name, i) => ({ ...SOUND, name: `${name}.wav`, buffer: Buffer.concat([SOUND.buffer, Buffer.alloc(2 * i + 2)]) })));
    await expect(failed).toHaveText("A note has at most 6 files.");
    await expect(chips).toHaveCount(6);
    await expect(page.getByTestId("composer")).not.toContainText("rain.wav"); // × held
    // The engine reads the bytes: a page with the name of a picture is refused at Send, and nothing is lost.
    for (let i = 0; i < 5; i++) await chips.last().getByTestId("file-remove").click();
    await add({ name: "trick.png", mimeType: "image/png", buffer: Buffer.from("<!doctype html><script>1</script>") });
    await expect(chips).toHaveCount(2);
    const logs: string[] = [];
    page.on("console", (msg) => logs.push(msg.text()));
    await page.getByTestId("composer-send").click();
    await expect(failed).toContainText("cannot read trick.png: what is in it does not fit its name");
    expect(logs.join("\n")).not.toContain("trick");
    await expect(text).toHaveValue("Keep these words");
    await expect(chips).toHaveCount(2);
    expect(await threadsOf(page, dir)).toEqual([]);
    await chips.last().getByTestId("file-remove").click();
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread").getByTestId("note-file")).toHaveCount(1);
    // The file is gone from the show: the note says so, and does not open it.
    rmSync(path.join(dir, "threads/files"), { recursive: true });
    await page.reload();
    await expect(page.getByTestId("thread").getByTestId("note-file")).toContainText("Gone");
    await expect(page.getByTestId("thread").getByTestId("file-open")).toHaveAttribute("aria-disabled", "true");
  });

  test("a host without threads and a read-only sample: no composer, and the picture plays (COREPRODUC-851, 887)", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch);
    await page.request.post("/vinci-api/olf/threads", { data: { path: dir, text: "A note", cites: [{ take: `${E01[0]}/v1`, time: 1, until: 1.04 }] } });
    await page.route("**/vinci-api/routes", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      delete body.paths["/olf/threads"];
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await expect(page.getByTestId("composer")).toHaveCount(0);
    await expect(page.getByTestId("thread")).toHaveCount(0);
    await page.getByTestId("player-picture").click({ button: "right" });
    await expect(page.getByTestId("picture-menu")).toHaveCount(0); // nothing to cite from
    await page.getByTestId("player-picture").press("r");
    await expect(page.getByTestId("range-band")).toHaveCount(0);
    await page.getByTestId("player-picture").click(); // no pin: a press plays
    await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
    await page.getByTestId("player-picture").click();
    await page.unroute("**/vinci-api/routes");
    await page.route("**/vinci-api/olf/project?*", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
    });
    await page.reload();
    await expect(page.getByTestId("thread")).toHaveCount(1); // a sample's notes can be read
    await expect(page.getByTestId("composer")).toHaveCount(0);
    await expect(page.getByTestId("thread-more")).toHaveCount(0);
    await expect(page.getByTestId("thread-reply")).toHaveCount(0);
    await expect(page.getByTestId("message-more")).toHaveCount(0); // no Edit, Delete or Rename (COREPRODUC-897)
    await page.getByTestId("player-picture").click({ button: "right" });
    await expect(page.getByTestId("picture-menu")).toHaveCount(0); // nothing to cite from
    await framed(page); // the picture has its size: the drag is on it
    await dragOn(page, [0.2, 0.2], [0.6, 0.6]); // no box either
    await expect(page.getByTestId("agent-marks")).toHaveCount(0);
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

    test("the grids on a phone: two columns, still left and words right, 44 px targets, both themes, no sideways scroll at 320", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { slug } = await sagaShow(tidewatch, "lamp-oil-saga-phone");
      for (const [hash, name, testId] of [["seasons", "seasons", "grid-card"], ["season/01", "episodes", "grid-card"], ["direct/e01", "shots", "direct-card"]]) {
        await page.goto(`/#shows/${slug}/${hash}`);
        const all = page.getByTestId(testId);
        await expect(all.first()).toBeVisible();
        if ((await all.count()) > 1) {
          // Two columns: the first two cards share a row.
          const [one, two] = [(await all.nth(0).boundingBox())!, (await all.nth(1).boundingBox())!];
          expect(two.y).toBeCloseTo(one.y, 0);
          expect(two.x).toBeGreaterThan(one.x + one.width - 1);
        }
        // In a card the still is at the left of the words.
        const [pic, words] = [(await all.first().locator(".olf-gcard-still").boundingBox())!, (await all.first().locator(".olf-gcard-words").boundingBox())!];
        expect(words.x).toBeGreaterThanOrEqual(pic.x + pic.width - 1);
        expect(await all.first().evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight))).toBeGreaterThanOrEqual(44);
        for (const crumb of await page.locator(".olf-crumbs button:visible").all()) {
          expect(await crumb.evaluate((el: HTMLElement) => el.offsetHeight)).toBeGreaterThanOrEqual(44);
        }
        for (const theme of ["graphite", "paper"]) {
          await page.evaluate((one) => (document.documentElement.dataset.theme = one), theme);
          await page.screenshot({ path: path.join(shots, `grids_${name}_390_${theme}.png`) });
          await noSideways(page, 390);
        }
        await page.setViewportSize({ width: 320, height: 700 });
        await noSideways(page, 320);
        await page.setViewportSize({ width: 390, height: 844 });
      }
      expect(errors).toEqual([]);
    });

    test("the top bar on a phone: one row of the show, and ⋯ has the sections, both exports and All shows (COREPRODUC-947, 1022)", async ({ page }) => {
      const { errors, tidewatch } = await boot(page);
      const { slug } = await lampOilShow(tidewatch);
      await page.goto(`/#shows/${slug}/direct/e01`);
      const more = page.getByTestId("show-more");
      await more.tap();
      const menu = page.getByRole("menu", { name: "Show menu" });
      await expect(menu.getByRole("menuitem")).toHaveText(["World", "Shot list from script", "New episode", "Export film", "Export show (.volf)", "All shows"]);
      for (const one of await menu.getByRole("menuitem").all()) expect((await one.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: path.join(shots, "direct_phone_menu.png") });
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(more).toBeFocused();
      for (const at of ["/e01", `/${E01[0]}`, "/e01/cut"]) {
        await page.goto(`/#shows/${slug}/direct${at}`);
        await expect(more).toBeVisible();
        expect((await page.locator(".top").boundingBox())!.height, at).toBeLessThan(125); // two rows with the Studio's own
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      }
      await more.tap();
      await menu.getByRole("menuitem", { name: "World" }).tap();
      await expect(page).toHaveURL(/world$/);
      expect(errors).toEqual([]);
    });

    test("files in a note on a phone: 44 px targets, long names, both themes (COREPRODUC-865)", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-files-phone-${Date.now()}`);
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.getByTestId("composer-clip").tap()]);
      await chooser.setFiles([PICTURE(dir, "a very long name of a photo from the camera roll of a phone 2026-12-23.png"), SOUND]);
      const chips = page.getByTestId("composer").getByTestId("note-file");
      await expect(chips).toHaveCount(2);
      await page.getByTestId("composer-text").fill("Match this coat");
      const [clip, send] = await Promise.all(["composer-clip", "composer-send"].map(async (one) => (await page.getByTestId(one).boundingBox())!));
      expect(Math.abs(clip.y + clip.height / 2 - send.y - send.height / 2)).toBeLessThan(2); // one row
      for (const one of [page.getByTestId("composer-clip"), chips.first().getByTestId("file-open"), chips.first().getByTestId("file-remove")]) {
        // The size without the press animation (scale 0.96) of the button that the finger just left.
        expect(await one.evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight))).toBeGreaterThanOrEqual(44);
      }
      for (const theme of ["graphite", "paper"]) {
        await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
        await page.getByTestId("composer").scrollIntoViewIfNeeded();
        await still(page);
        await page.screenshot({ path: path.join(shots, `files_draft_390_${theme}.png`) });
        await noSideways(page, 390);
      }
      await page.getByTestId("composer-send").tap();
      const sent = page.getByTestId("thread").getByTestId("note-file");
      await expect(sent).toHaveCount(2);
      await noSideways(page, 390);
      await sent.first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, "files_sent_390.png") });
      await sent.first().getByTestId("file-open").tap();
      await expect(page.getByRole("dialog").locator("img")).toBeVisible();
      await still(page);
      await page.screenshot({ path: path.join(shots, "files_open_390.png") });
      await page.getByRole("button", { name: "Close", exact: true }).tap();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("390 and 320 px: two columns, visible touch controls, no sideways scroll", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch);
      // Three takes of Shot 01: the strip scrolls in its own box, never the page (review round 2 of #894).
      for (let i = 0; i < 2; i++) await page.request.post("/vinci-api/olf/render", { data: { path: dir, shot: E01[0], kind: "video" } });
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      await openViewer(page);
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
      await openViewer(page);
      await expect(page.getByTestId("direct-approve")).toHaveText("Approve Shot 08");
      // A failed approve moves no button: its words are a line under them, with Approve and Dismiss on screen (review round 4 of #894, COREPRODUC-927).
      await page.route("**/vinci-api/olf/take", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "disk full" }) }), { times: 1 });
      const approveBox = await page.getByTestId("direct-approve").boundingBox();
      await page.getByTestId("direct-approve").tap();
      await expect(page.getByTestId("direct-alert")).toContainText("disk full");
      expect(await page.getByTestId("direct-approve").boundingBox()).toEqual(approveBox);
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
      // Play cut opens the drawer with the film, and plays it. Bug fixed (since the first version, each press, found in a
      // review, 0 reports, COREPRODUC-1044): the page had only the words, and the film was behind the closed bar.
      await page.getByTestId("direct-play-cut").tap();
      await expect(page.getByTestId("player-picture")).toBeInViewport({ ratio: 0.9 });
      await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
      await expect(page.getByTestId("cut-time")).not.toHaveText("00:00:00", { timeout: 10_000 });
      await page.getByTestId("cut-play").tap();
      await openViewer(page);
      await expect(page.getByTestId("cut-clip")).toHaveCount(10);
      await noSideways(page, 320);
      const scrubbed = await touchScrub(page, true);
      expect(new Set(scrubbed).size).toBeGreaterThanOrEqual(4);
      expect(scrubbed).toEqual([...scrubbed].sort((a, b) => a - b));
      await framed(page);
      await page.screenshot({ path: path.join(shots, "direct_cut_320.png") });
      expect(errors.filter((line) => !/status of 500/.test(line))).toEqual([]); // 500: the failed approve above
    });

    test("a scrub leaves no download behind: a clip that left the page stops its request (COREPRODUC-921)", async ({ page }) => {
      const { errors, tidewatch } = await boot(page);
      const { slug } = await lampOilShow(tidewatch);
      await page.goto(`/#shows/${slug}/direct/e01/cut`);
      await framed(page);
      // The videos that leave the page: the browser goes on with their requests, unless somebody stops them.
      await page.evaluate(() => {
        const gone: HTMLVideoElement[] = ((window as any).gone = []);
        new MutationObserver((rows) => rows.forEach((row) => row.removedNodes.forEach((node) => node instanceof HTMLVideoElement && gone.push(node)))).observe(document.body, { childList: true, subtree: true });
      });
      await touchScrub(page, true);
      await framed(page);
      const states = () => page.evaluate(() => (window as any).gone.map((video: HTMLVideoElement) => (video.isConnected ? "back" : video.networkState === HTMLMediaElement.NETWORK_EMPTY ? "stopped" : "loads")));
      expect((await states()).length).toBeGreaterThan(0);
      await expect.poll(states).not.toContain("loads");
      expect(errors).toEqual([]);
    });

    test("phones: a range and a box by touch, a swipe up or down scrolls, 44 px handles, both themes (COREPRODUC-897)", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-range-phone-${Date.now()}`);
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      await framed(page);
      await citeFrom(page, "cite-range-open", true);
      await expect(page.getByTestId("range-band")).toHaveCount(1);
      await expect(page.getByTestId("range-start")).not.toBeFocused(); // a touch moves no focus
      for (const id of ["range-start", "range-end", "range-play", "range-cite", "range-cancel"]) {
        expect(await page.getByTestId(id).evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight)), id).toBeGreaterThanOrEqual(44);
      }
      // A touch drag on a handle moves it by whole frames.
      const before = await handle(page, "range-end");
      await dragHandle(page, "range-end", 40, true);
      expect(await handle(page, "range-end")).toBeGreaterThan(before);
      // A swipe up or down on the picture is the page's (touch-action: pan-y): no box, no point, no play.
      expect(await page.getByTestId("player-picture").evaluate((el) => getComputedStyle(el).touchAction)).toBe("pan-y");
      await dragOn(page, [0.5, 0.2], [0.52, 0.9], true);
      await expect(page.locator('[data-testid="agent-marks"][data-note="draft"]')).toHaveCount(0);
      await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
      // A sideways drag draws the range's box; Cite range adds it, and no keyboard opens.
      await dragOn(page, [0.2, 0.3], [0.6, 0.6], true);
      await expect(page.locator('[data-testid="agent-marks"][data-note="draft"]')).toHaveCount(1);
      await noSideways(page, 390);
      await page.screenshot({ path: path.join(shots, "range_box_phone.png") });
      await page.getByTestId("range-cite").tap();
      await expect(page.getByTestId("composer-cite")).toHaveCount(1);
      await expect(page.getByTestId("composer-cite")).toContainText("· box");
      await expect(page.getByTestId("composer-text")).not.toBeFocused();
      // No range: a sideways drag beside the first box is a box on the frame (in it, it moves that box), a tap a point.
      await dragOn(page, [0.3, 0.7], [0.7, 0.8], true);
      await pinAt(page, 0.5, 0.5, true);
      await expect(page.getByTestId("composer-cite")).toHaveCount(3);
      await expect(page.getByTestId("composer-cite").nth(1)).toContainText("· box");
      await expect(page.getByTestId("composer-cite").nth(2)).toContainText("· point");
      await closeViewer(page);
      await page.getByTestId("composer-send").tap();
      await expect(page.getByTestId("thread")).toHaveCount(1);
      const cites = (await threadsOf(page, dir))[0].messages[0].cites;
      expect(cites.map((cite: any) => [cite.mark.kind, cite.end === null])).toEqual([["box", false], ["box", true], ["point", true]]);
      for (const theme of ["graphite", ""]) {
        await page.evaluate((name) => (name ? localStorage.setItem("vinci-theme", name) : localStorage.setItem("vinci-theme", "paper")), theme);
        await page.reload();
        await framed(page);
        await citeFrom(page, "cite-range-open", true);
        await dragOn(page, [0.25, 0.25], [0.65, 0.6], true);
        await page.screenshot({ path: path.join(shots, `range_phone_${theme || "light"}.png`) });
        await page.getByTestId("range-cancel").tap();
      }
      expect(errors).toEqual([]);
    });

    test("phones: the composer under the drawer of the viewer, 44 px targets, no keyboard on a pin, both themes (COREPRODUC-851)", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-phone-${Date.now()}`);
      const posted = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["The lamp ", { cite: 1 }, " is too cold"], cites: [{ take: `${E01[0]}/v1`, time: 1, until: 1 + 1 / 24, mark: { kind: "point", x: 0.5, y: 0.4 } }] } })).json();
      await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, thread: posted.thread, marks: [BOX], text: "Here is the lamp.", agent: "Claude" });
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      await expect(page.getByTestId("thread-message")).toHaveCount(2);
      await framed(page);
      await citeFrom(page, "cite-frame", true);
      await pinAt(page, 0.3, 0.3, true); // a touch does not open the keyboard
      await expect(page.getByTestId("composer-cite")).toHaveCount(2);
      await expect(page.getByTestId("composer-text")).not.toBeFocused();
      for (const size of [{ width: 390, height: 844 }, { width: 320, height: 700 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(size);
        await noSideways(page, size.width);
        for (const id of ["composer-send", "composer-remove", "thread-more", "thread-reply"]) {
          // The layout size: a tapped button can still be in its 0.96 press scale.
          expect(await page.getByTestId(id).first().evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight)), id).toBeGreaterThanOrEqual(44);
        }
        await page.getByTestId("composer").scrollIntoViewIfNeeded(); // the Shows stage scrolls by itself
        await page.screenshot({ path: path.join(shots, `notes_phone_${size.width}x${size.height}.png`) });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => localStorage.setItem("vinci-theme", "graphite"));
      await page.reload();
      await expect(page.getByTestId("composer-cite")).toHaveCount(2);
      await page.getByTestId("thread-more").scrollIntoViewIfNeeded();
      await page.getByTestId("thread-more").tap();
      await expect(page.getByRole("menu")).toBeInViewport();
      await page.screenshot({ path: path.join(shots, "notes_phone_390_graphite.png") });
      await page.evaluate(() => localStorage.setItem("vinci-theme", "paper"));
      expect(errors).toEqual([]);
    });
    test("phones: chips by touch, Edit, Rename and Delete by touch, 44 px targets, both themes (COREPRODUC-897)", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-phone-edit-${Date.now()}`);
      const cite = { take: `${E01[0]}/v1`, time: 1, until: 1 + 1 / 24 };
      const posted = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["The lamp ", { cite: 1 }, " is too cold"], cites: [cite] } })).json();
      await agent(page, "annotate", { path: dir, shot: E01[0], time: 1, thread: posted.thread, marks: [BOX], text: "Warmer in v2.", agent: "Claude" });
      const [text, thread, messages, tokens] = [page.getByTestId("composer-text"), page.getByTestId("thread"), page.getByTestId("thread-message"), page.getByTestId("composer-chips").locator(".olf-chip-token")];
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      await expect(messages).toHaveCount(2);
      await text.tap();
      await page.keyboard.type("Too dark");
      await citeFrom(page, "cite-frame", true);
      await expect(text).toHaveValue("Too dark [1] ");
      await expect(tokens).toHaveText(["[1]"]);
      await closeViewer(page);
      expect(await misaligned(page)).toBeLessThan(0.5);
      // A tap in a chip puts the caret beside it; Backspace then takes the chip and its citation.
      const chip = (await tokens.first().boundingBox())!;
      await page.touchscreen.tap(chip.x + chip.width * 0.8, chip.y + chip.height / 2);
      await expect.poll(() => caretOf(text)).toEqual([12, 12]);
      await page.keyboard.press("Backspace");
      await expect(text).toHaveValue("Too dark  ");
      await expect(page.getByTestId("composer-cite")).toHaveCount(0);
      await citeFrom(page, "cite-frame", true);
      await expect(page.getByTestId("composer-cite")).toHaveCount(1);
      await closeViewer(page);
      // Edit by touch: the composer says so, and every control is 44 px or more.
      await messages.nth(0).getByTestId("message-more").tap();
      await page.getByTestId("message-edit").tap();
      await expect(page.getByTestId("composer-editing")).toBeVisible();
      await expect(text).toHaveValue("The lamp [3] is too cold"); // [2] is the agent's box
      for (const id of ["message-more", "thread-more", "composer-stop", "composer-cite-go", "composer-remove", "composer-send"]) {
        expect(await page.getByTestId(id).first().evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight)), id).toBeGreaterThanOrEqual(44);
      }
      await noSideways(page, 390);
      await page.getByTestId("composer").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, "notes_phone_edit_390.png") });
      await page.getByTestId("composer-stop").tap();
      await expect(text).toHaveValue("Too dark [1] ");
      // Rename by touch: Done on the keyboard (Enter) saves.
      await thread.getByTestId("thread-more").tap();
      await page.getByTestId("thread-rename").tap();
      await page.getByTestId("thread-title-input").fill("Too cold");
      await page.getByTestId("thread-title-input").press("Enter");
      await expect(thread.locator(".olf-thread-title")).toHaveText("Too cold");
      await noSideways(page, 390);
      // Delete by two taps: the director's note goes, the agent's answer stays; then the whole note.
      await messages.nth(0).getByTestId("message-more").tap();
      await page.getByTestId("message-delete").tap();
      await expect(page.getByTestId("message-delete")).toHaveText("Delete for good");
      await expect(page.getByRole("menu")).toBeInViewport();
      await page.screenshot({ path: path.join(shots, "notes_phone_delete_390.png") });
      await page.getByTestId("message-delete").tap();
      await expect(messages).toHaveCount(1);
      await expect(messages).toContainText("Warmer in v2.");
      await page.evaluate(() => localStorage.setItem("vinci-theme", "graphite"));
      await page.reload();
      await expect(tokens).toHaveText(["[1]"]);
      expect(await misaligned(page)).toBeLessThan(0.5);
      await thread.getByTestId("thread-more").tap();
      await page.getByTestId("thread-delete").tap();
      await expect(thread.locator(".olf-thread-title")).toBeInViewport(); // the menu does not scroll the list
      expect(await page.locator(".olf-talk").evaluate((list) => list.scrollTop)).toBe(0);
      await page.getByTestId("composer").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, "notes_phone_390_graphite_delete.png") });
      await page.getByTestId("thread-delete").tap();
      await expect(thread).toHaveCount(0);
      expect(await threadsOf(page, dir)).toEqual([]);
      await page.evaluate(() => localStorage.setItem("vinci-theme", "paper"));
      expect(errors).toEqual([]);
    });
  });
});

test.describe("the person's agent in a thread (COREPRODUC-861)", () => {
  // The fake adapter of shows-predict.spec.ts is on the path: here Claude Code still needs its own.
  test.beforeEach(({ page }) =>
    page.route("**/vinci-api/olf/agents", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((one: { id: string }) => (one.id === "claude_code" ? { ...one, ready: false } : one)) } });
    }),
  );
  test("the menu by keyboard, a turn with its step, the answer, no start on a reload, Reply and Edit start the thread's agent, Stop", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-agent-${Date.now()}`);
    const starts = seen(page, "POST", "/olf/threads/agent");
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    // A new person: No agent. The menu works with the arrows, Enter and Escape, and the focus comes back.
    const pick = page.getByTestId("agent-menu");
    await expect(page.getByTestId("agent-chosen")).toHaveText("No agent");
    await pick.focus();
    await page.keyboard.press("Enter");
    const options = page.getByTestId("agent-option");
    await expect(options).toHaveText(["No agent", "Claude CodeSet up", "Cursor Agent"]);
    await expect(options.first()).toBeFocused();
    await expect(options.first()).toHaveAttribute("aria-checked", "true");
    await page.screenshot({ path: path.join(shots, "agent_menu.png") });
    await page.keyboard.press("Escape");
    await expect(options).toHaveCount(0);
    await expect(pick).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowUp"); // the arrows wrap: up from No agent is the last one
    await expect(options.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await expect(pick).toBeFocused();
    expect(await page.evaluate(() => localStorage.getItem("vinci-shows-agent"))).toBe("cursor_agent");
    // Send: the note is saved first, then the agent answers in its thread.
    await note(page, "The lamp is too cold");
    const thread = page.getByTestId("thread").first();
    const turn = thread.getByTestId("agent-turn");
    await expect(thread.getByTestId("thread-message")).toHaveCount(2);
    await expect(thread.getByTestId("thread-message").nth(1)).toContainText("Cursor AgentAgent");
    await expect(thread.getByTestId("thread-message").nth(1)).toContainText("The lamp is too cold. I have 1 prompts.");
    await expect(turn).toHaveCount(0);
    await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent answered in");
    await page.screenshot({ path: path.join(shots, "agent_answered.png") });
    expect(starts()).toBe(1);
    // A reload and another page start nothing; the remembered agent stays.
    await page.reload();
    await expect(thread.getByTestId("thread-message")).toHaveCount(2);
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await page.waitForTimeout(3500); // one poll
    expect(starts()).toBe(1);
    // No agent for new notes; Reply still offers the agent that answered in the thread.
    await chooseAgent(page, "");
    await expect(page.getByTestId("agent-chosen")).toHaveText("No agent");
    await thread.getByTestId("thread-reply").click();
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await page.getByTestId("composer-new").click();
    await expect(page.getByTestId("agent-chosen")).toHaveText("No agent");
    // Edit: the correction starts the thread's agent too.
    await thread.getByTestId("message-more").click();
    await page.getByTestId("message-edit").click();
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await page.getByTestId("composer-text").fill("The lamp is far too cold");
    await page.getByTestId("composer-send").click();
    await expect(thread.getByTestId("thread-message")).toHaveCount(3);
    await expect(thread.getByTestId("thread-message").nth(2)).toContainText("I have 2 prompts.");
    expect(starts()).toBe(2);
    // A slow turn: the quiet line with its step and Stop, the start for a screen reader (no step).
    await thread.getByTestId("thread-reply").click();
    await expect(page.getByTestId("composer-text")).toBeFocused();
    await page.keyboard.type("Go slow on this one");
    await page.getByTestId("composer-send").click();
    await expect(turn).toContainText("Cursor Agent is working");
    await expect(page.getByTestId("agent-news")).toHaveText(/^Cursor Agent is working in .+\.$/);
    await expect(turn.getByTestId("agent-step")).toHaveText(" · Looking at a frame");
    await expect(page.getByTestId("agent-news")).not.toContainText("frame");
    await page.screenshot({ path: path.join(shots, "agent_working.png") });
    // A page opened while the agent works shows it, and announces nothing: that is no start.
    await page.reload();
    await expect(turn.getByTestId("agent-step")).toHaveText(" · Looking at a frame");
    await page.waitForTimeout(3500); // one poll
    await expect(page.getByTestId("agent-news")).toHaveText("");
    // A Stop that did not reach the daemon: the button works again.
    await page.route("**/vinci-api/olf/threads/agent", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "busy" }) }), { times: 1 });
    await turn.getByTestId("agent-stop").click();
    await expect(turn.getByTestId("agent-stop")).toHaveText("Stop");
    await expect(turn.getByTestId("agent-stop")).toHaveAttribute("aria-disabled", "false");
    // Stop: it says so with ×, and the focus moves from Stop to × and then to Reply.
    await turn.getByTestId("agent-stop").focus();
    await page.keyboard.press("Enter");
    await expect(turn).toContainText("You stopped Cursor Agent.");
    await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent stopped in");
    await expect(turn.getByTestId("agent-close")).toBeFocused();
    await page.screenshot({ path: path.join(shots, "agent_stopped.png") });
    await page.keyboard.press("Enter");
    await expect(turn).toHaveCount(0);
    await expect(thread.getByTestId("thread-reply")).toBeFocused();
    expect(starts()).toBe(6); // 3 starts and 3 stops (the failed one, Stop, then ×)
    // No agent chosen in a thread stays for the next reply there.
    await thread.getByTestId("thread-reply").click();
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await chooseAgent(page, "");
    await page.getByTestId("composer-text").fill("A note for me only");
    await page.getByTestId("composer-send").click();
    await expect(thread.getByTestId("thread-message")).toHaveCount(5);
    await expect(page.getByTestId("agent-chosen")).toHaveText("No agent");
    expect(starts()).toBe(6);
    expect(errors.filter((line) => !/status of 503/.test(line))).toEqual([]);
  });

  test("the agent of the thread looks at the files of the note (COREPRODUC-865)", async ({ page }) => {
    test.setTimeout(120_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-agent-files-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await chooseAgent(page, "cursor_agent");
    const picture = PICTURE(dir);
    await page.getByTestId("composer-files").setInputFiles(picture);
    await expect(page.getByTestId("composer").getByTestId("note-file")).toHaveCount(1);
    const id = createHash("sha256").update(picture.buffer).digest("hex").slice(0, 12);
    await page.getByTestId("composer-text").fill(`!{"tool": "frame", "file": "asset/${id}"}`); // what the fake agent does
    await page.getByTestId("composer-send").click();
    const answer = page.getByTestId("thread").first().getByTestId("thread-message").nth(1);
    await expect(answer).toContainText('"name": "coat reference.png"');
    await expect(answer).toContainText('"type": "image/png"');
    expect(errors).toEqual([]);
  });

  test("a failed turn with Try again and ×, a refused start keeps the note, no menu on a host or with no agent", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-agent-fail-${Date.now()}`);
    await page.addInitScript(() => localStorage.getItem("vinci-shows-agent") ?? localStorage.setItem("vinci-shows-agent", "cursor_agent"));
    const starts = seen(page, "POST", "/olf/threads/agent");
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    // Failed: the engine's error, Try again (the same place as Stop) and ×.
    await note(page, "This one will crash");
    const turn = page.getByTestId("agent-turn");
    await expect(turn).toHaveAttribute("data-state", "failed");
    await expect(turn).toContainText("Cursor Agent could not answer:");
    await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent could not answer in");
    await page.screenshot({ path: path.join(shots, "agent_failed.png") });
    const again = page.waitForResponse((res) => res.url().endsWith("/olf/threads/agent") && res.request().method() === "POST");
    await turn.getByTestId("agent-retry").click();
    await again;
    expect(starts()).toBe(2);
    const state = async () => Object.values((await (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json()).turns).map((one: any) => one.state);
    await expect.poll(state).toEqual(["failed"]);
    await expect(turn).toHaveAttribute("data-state", "failed");
    await turn.getByTestId("agent-close").click();
    await expect(turn).toHaveCount(0);
    expect(starts()).toBe(3);
    expect((await threadsOf(page, dir))[0].messages).toHaveLength(1); // the note stays, with no answer
    // Refused (its CLI is gone): the note is saved, the composer clears, and the reason shows in its thread.
    await page.route("**/vinci-api/olf/threads/agent", (route) => route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: "Cursor Agent is not installed on this computer" }) }));
    await page.getByTestId("direct-next").click();
    await framed(page);
    await note(page, "A note on the next shot");
    const refused = page.getByTestId("agent-refused");
    await expect(refused).toContainText("Cursor Agent did not start: Cursor Agent is not installed on this computer");
    await expect(page.getByTestId("thread-message")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "agent_refused.png") });
    await refused.getByTestId("agent-close").click();
    await expect(refused).toHaveCount(0);
    await expect(page.getByTestId("thread-reply")).toBeFocused();
    await page.unroute("**/vinci-api/olf/threads/agent");
    // No agent on this computer: no menu, and Send starts nothing.
    await page.route("**/vinci-api/olf/agents", (route) => route.fulfill({ json: { agents: [] } }));
    await page.reload();
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(page.getByTestId("agent-menu")).toHaveCount(0);
    const before = starts();
    await note(page, "Nobody answers this one");
    await expect(page.getByTestId("thread")).toHaveCount(2);
    expect(starts()).toBe(before);
    await page.unroute("**/vinci-api/olf/agents");
    // A host (or an older daemon) with no /olf/agents: no menu, and no request for it.
    const lists = seen(page, "GET", "/olf/agents");
    await page.route("**/vinci-api/routes", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      delete body.paths["/olf/agents"];
      await route.fulfill({ response: res, json: body });
    });
    await page.reload();
    await expect(page.getByTestId("composer")).toBeVisible();
    await expect(page.getByTestId("agent-menu")).toHaveCount(0);
    expect(lists()).toBe(0);
    expect(errors.filter((line) => !/status of 409/.test(line))).toEqual([]);
  });

  test("an agent that needs its adapter asks first: package and version, Cancel, Install with progress, an error, Try again", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch, `lamp-oil-agent-setup-${Date.now()}`);
    // No real npm install in a test: the route answers as the daemon does, an error first.
    const installs: string[] = [];
    await page.route("**/vinci-api/olf/agents/install", async (route) => {
      installs.push(route.request().postDataJSON().agent);
      await new Promise((done) => setTimeout(done, 1500));
      if (installs.length === 1) return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ detail: "npm could not install it: ETIMEDOUT" }) });
      const listed = await (await page.request.get("/vinci-api/olf/agents")).json();
      await route.fulfill({ json: { agents: listed.agents.map((one: { id: string }) => ({ ...one, ready: true })) } });
    });
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await chooseAgent(page, "claude_code");
    const setup = page.getByTestId("agent-setup");
    await expect(setup).toContainText("Claude Code needs its adapter to answer here.");
    await expect(setup).toContainText("@agentclientprotocol/claude-agent-acp");
    await expect(setup).toContainText("version 0.119.2");
    await expect(setup).toContainText("your own sign-in and plan");
    await expect(page.getByTestId("agent-install")).toBeFocused();
    await expect(page.getByTestId("agent-chosen")).toHaveText("No agent"); // not chosen before it is installed
    await page.screenshot({ path: path.join(shots, "agent_setup_question.png") });
    await page.getByTestId("agent-cancel").click();
    await expect(setup).toHaveCount(0);
    await expect(page.getByTestId("agent-menu")).toBeFocused();
    expect(installs).toEqual([]);
    // Install: progress, then the error with Try again (the focus stays), then the agent is chosen.
    await chooseAgent(page, "claude_code");
    await page.getByTestId("agent-install").click();
    await expect(page.getByTestId("agent-installing")).toContainText("Installing.");
    await expect(page.getByTestId("agent-install")).toHaveText("Installing…");
    await page.screenshot({ path: path.join(shots, "agent_setup_installing.png") });
    await expect(page.getByTestId("agent-setup-error")).toHaveText("npm could not install it: ETIMEDOUT");
    await expect(page.getByTestId("agent-install")).toHaveText("Try again");
    await expect(page.getByTestId("agent-install")).toBeFocused();
    await page.screenshot({ path: path.join(shots, "agent_setup_error.png") });
    await page.keyboard.press("Enter");
    await expect(setup).toHaveCount(0);
    await expect(page.getByTestId("agent-chosen")).toHaveText("Claude Code");
    await expect(page.getByTestId("agent-menu")).toBeFocused();
    await expect(page.getByTestId("agent-news")).toHaveText("Claude Code is ready.");
    expect(installs).toEqual(["claude_code", "claude_code"]);
    expect(await page.evaluate(() => localStorage.getItem("vinci-shows-agent"))).toBe("claude_code");
    expect(errors.filter((line) => !/status of 502/.test(line))).toEqual([]);
  });

  test.describe("phones", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
    test("390 px, both themes: the menu, a turn, the question; 44 px targets and no sideways scroll", async ({ page }) => {
      test.setTimeout(180_000);
      const { errors, tidewatch } = await boot(page);
      const { slug } = await lampOilShow(tidewatch, `lamp-oil-agent-phone-${Date.now()}`);
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      const big = async (id: string) => expect(await page.getByTestId(id).first().evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight)), id).toBeGreaterThanOrEqual(44);
      for (const theme of ["", "graphite"]) {
        await page.evaluate((one) => (one ? localStorage.setItem("vinci-theme", one) : localStorage.setItem("vinci-theme", "paper")), theme);
        await page.reload();
        await page.getByTestId("agent-menu").scrollIntoViewIfNeeded();
        await page.getByTestId("agent-menu").tap();
        await expect(page.getByRole("menu")).toBeInViewport({ ratio: 1 }); // near the bottom it opens upward
        for (const id of ["agent-menu", "agent-option"]) await big(id);
        await noSideways(page, 390);
        await page.screenshot({ path: path.join(shots, `agent_phone_menu${theme && "_" + theme}.png`) });
        await page.locator('[data-testid="agent-option"][data-agent="claude_code"]').tap();
        await expect(page.getByTestId("agent-setup")).toBeVisible();
        for (const id of ["agent-install", "agent-cancel"]) await big(id);
        await noSideways(page, 390);
        await page.getByTestId("agent-setup").scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(shots, `agent_phone_setup${theme && "_" + theme}.png`) });
        await page.getByTestId("agent-cancel").tap();
        await chooseAgent(page, "cursor_agent", true);
        await citeFrom(page, "cite-frame", true);
        await closeViewer(page);
        await page.getByTestId("composer-text").fill("[1] Go slow, please");
        await page.getByTestId("composer-send").tap();
        const turn = page.getByTestId("agent-turn");
        await expect(turn).toContainText("Cursor Agent is working");
        await big("agent-stop");
        await noSideways(page, 390);
        await turn.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(shots, `agent_phone_working${theme && "_" + theme}.png`) });
        await turn.getByTestId("agent-stop").tap();
        await expect(turn).toContainText("You stopped");
        await big("agent-close");
        await turn.getByTestId("agent-close").tap();
        await expect(turn).toHaveCount(0);
      }
      await page.evaluate(() => localStorage.setItem("vinci-theme", "paper"));
      expect(errors).toEqual([]);
    });
  });
});

/** Send a note to Cursor Agent (the fake) that starts a helper's thread for each task; its thread. */
async function team(page: Page, ...tasks: string[]): Promise<Locator> {
  await note(page, `Use helpers: ${tasks.map((task) => `"${task}"`).join(" and ")}`);
  const thread = page.getByTestId("thread").first();
  await expect(thread.getByTestId("helper")).toHaveCount(tasks.length);
  return thread;
}

test.describe("agents that work with other threads (COREPRODUC-898)", () => {
  const LAMP = "Is the lamp warm enough? Take your time.";
  const COAT = "Does the coat match the last shot? Take your time.";

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("vinci-shows-agent", "cursor_agent"));
  });

  test("two helpers: rows in the parent's thread, waiting, a reload in the middle, their results in one line each", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-team-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    const thread = await team(page, LAMP, COAT);
    const helpers = thread.getByTestId("helper");
    const lamp = helpers.filter({ hasText: "Is the lamp" }); // two that start in one second have no order
    // The helpers cite nothing: they show in the parent's thread, folded, and nowhere else.
    await expect(page.getByTestId("thread")).toHaveCount(1);
    await expect(lamp).toContainText("Cursor Agent Is the lamp warm enough?");
    await expect(lamp).toContainText("Working · ");
    await expect(lamp.getByTestId("helper-open")).toHaveAttribute("aria-expanded", "false");
    // The parent waits: it is live, and its Stop says that it stops all three.
    const turn = thread.getByTestId("agent-turn");
    await expect(turn).toContainText("Cursor Agent waits for 2 agents");
    await expect(turn.getByRole("button", { name: "Stop Cursor Agent and the 2 agents that work for it" })).toHaveText("Stop all 3");
    await expect(page.getByTestId("agents-count")).toHaveText("0/3");
    // One line for a screen reader: the parent's start. The helpers say nothing.
    await expect(page.getByTestId("agent-news")).toHaveText(/^Cursor Agent is working in Use helpers: "Is the lamp warm enough\? Take your time\."…\.$/);
    await page.screenshot({ path: path.join(shots, "team_waiting.png") });
    await page.reload();
    await expect(turn).toContainText("Cursor Agent waits for");
    await expect(helpers).toHaveCount(2);
    await expect(page.getByTestId("agent-news")).toHaveText("");
    // The last answer folds what came before it. Each end is one line in there, never a message of the director; a press shows what the helper said.
    await expect(page.getByTestId("agents-pill")).toHaveCount(0, { timeout: 40_000 });
    await thread.getByTestId("work-fold").click();
    const ends = thread.getByTestId("thread-handoff");
    await expect(ends).toHaveCount(2, { timeout: 40_000 });
    await expect(ends.first()).toContainText("Finished");
    await expect(ends.first()).not.toContainText("Director");
    await expect(thread.getByText("I looked at three frames.").first()).toBeHidden();
    await ends.first().locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(ends.first().getByText("I looked at three frames.")).toBeVisible();
    // All is over: no pill, the rows say Done, and the last answer is the parent's.
    await expect(page.getByTestId("agents-pill")).toHaveCount(0, { timeout: 20_000 });
    await expect(lamp).toHaveAttribute("data-state", "done");
    await expect(helpers.filter({ hasText: "Does the coat" })).toContainText("Done");
    await expect(page.getByTestId("agent-news")).toHaveText(/^Cursor Agent answered in Use helpers: "Is the lamp warm enough\? Take your time\."…\.$/);
    // Press a row: the whole thread with its task (folded), its answer and its own Reply; press again: folded.
    const row = lamp.getByTestId("helper-open");
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    await expect(row).toBeFocused();
    await expect(lamp.getByTestId("thread-started-by")).toHaveText("Started by Cursor Agent");
    await expect(lamp.getByTestId("thread-handoff")).toContainText("Task");
    await expect(lamp.getByTestId("thread-message")).toHaveCount(1);
    await lamp.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "team_done_open.png") });
    await page.keyboard.press("Enter");
    await expect(lamp.getByTestId("thread-reply")).toHaveCount(0);
    // The director writes in a helper's thread: a normal reply, by the agent that works there.
    await row.press("Enter");
    await lamp.getByTestId("thread-reply").click();
    await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
    await page.getByTestId("composer-text").fill("Which frame is the warmest?");
    await page.getByTestId("composer-send").click();
    await expect(lamp.getByTestId("thread-message")).toHaveCount(3);
    // Delete of that reply takes no answers with it: the thread shows without a citation.
    await lamp.getByTestId("message-more").click();
    await page.getByTestId("message-delete").click();
    await expect(page.getByTestId("message-delete")).toHaveText("Delete for good");
    await page.getByTestId("message-delete").click();
    await expect(lamp.getByTestId("thread-message")).toHaveCount(2);
    // The parent is deleted: the helpers cite nothing, so they are in a fold on every page.
    const gone = thread.getByTestId("thread-more").first();
    await gone.click();
    await page.getByTestId("thread-delete").click();
    await page.getByTestId("thread-delete").click();
    await expect(page.getByTestId("threads-strays")).toContainText("Started by agents · 2");
    await expect(page.getByTestId("thread").first()).toBeHidden();
    await page.getByTestId("threads-strays").locator("summary").first().click();
    await expect(page.getByTestId("thread").first().getByTestId("thread-started-by")).toHaveText("Started by Cursor Agent");
    expect(await threadsOf(page, dir)).toHaveLength(2);
    await page.goto(`/#shows/${slug}/direct/${E01[3]}`);
    await expect(page.getByTestId("threads-strays")).toContainText("Started by agents · 2");
    expect(errors).toEqual([]);
  });

  test("words while a helper works are not final; the last answer folds them in one row (COREPRODUC-902)", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch, `lamp-oil-interim-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    const thread = await team(page, "Is the wall right?", COAT);
    const [fold, answers] = [thread.getByTestId("work-fold"), thread.getByTestId("thread-message").filter({ hasNotText: "Use helpers" })];
    // The first helper ended and woke the agent: only its newest words show, and they say that they are not the end.
    await expect(fold).toHaveText(/^Worked for \d+s/, { timeout: 30_000 });
    await expect(thread.getByTestId("agent-turn")).toContainText("Cursor Agent waits for 1 agent");
    await expect(answers).toHaveCount(1);
    await expect(answers).toContainText("I have 2 prompts.");
    await expect(answers).toContainText("not final");
    await expect(page.getByTestId("agent-news")).toHaveText(/is working in/); // nothing is announced as done
    await page.screenshot({ path: path.join(shots, "interim_waiting.png") });
    // The end: one row, and the last answer as a normal message.
    await expect(page.getByTestId("agent-news")).toHaveText(/answered in/, { timeout: 30_000 });
    await expect(answers).toHaveCount(1);
    await expect(answers).toContainText("I have 3 prompts.");
    await expect(answers).not.toContainText("not final");
    await expect(thread.getByTestId("thread-handoff")).toHaveCount(0);
    await expect(thread.getByTestId("helper")).toHaveCount(2);
    await page.screenshot({ path: path.join(shots, "interim_done.png") });
    // Nothing is lost: a press shows all of it in its place, also after a reload.
    await page.reload();
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await fold.focus();
    await page.keyboard.press("Enter");
    await expect(answers).toHaveCount(3);
    await expect(answers.first()).toContainText("I gave each check to a helper.");
    await expect(answers.filter({ hasText: "not final" })).toHaveCount(2);
    await expect(thread.getByTestId("thread-handoff")).toHaveCount(2);
    await page.screenshot({ path: path.join(shots, "interim_open.png") });
    await page.keyboard.press("Enter");
    await expect(answers).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("Stop one helper, Stop on the parent stops all, a helper that failed, the list from another shot, Stop all", async ({ page }) => {
    test.setTimeout(240_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-team-stop-${Date.now()}`);
    const states = async () => Object.values((await (await page.request.get(`/vinci-api/olf/threads?path=${encodeURIComponent(dir)}`)).json()).turns).map((one: any) => one.state).sort();
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    const thread = await team(page, "Go slow on the lamp", "Go slow on the coat", "This one will crash");
    const [lamp, coat, crash] = ["the lamp", "the coat", "will crash"].map((words) => thread.getByTestId("helper").filter({ hasText: words }));
    const turn = thread.getByTestId("agent-turn").last();
    // A helper that failed: its row, one line in the parent, and its error with Try again when it is open.
    await expect(crash).toHaveAttribute("data-state", "failed");
    await expect(thread.getByTestId("thread-handoff")).toHaveText(/Cursor AgentDid not finishThis one will crash/);
    await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent could not answer in This one will crash");
    await expect(turn).toContainText("Cursor Agent waits for 2 agents"); // it had the result, and waits again
    await expect(page.getByTestId("agents-count")).toHaveText("1/4");
    await crash.getByTestId("helper-open").click();
    await expect(crash.getByTestId("agent-turn")).toContainText("could not answer: ");
    await expect(crash.getByTestId("agent-retry")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "team_failed.png") });
    // Closing the error keeps the state: the parent's thread has it.
    await crash.getByTestId("agent-close").focus();
    await page.keyboard.press("Enter");
    await expect(crash.getByTestId("agent-turn")).toHaveCount(0);
    await expect(crash.getByTestId("thread-reply")).toBeFocused();
    await expect(crash).toHaveAttribute("data-state", "failed");
    await crash.getByTestId("helper-open").click();
    // Stop one helper: the focus stays on its row; the other one works on.
    await lamp.getByTestId("helper-stop").focus();
    await page.keyboard.press("Enter");
    await expect(lamp).toHaveAttribute("data-state", "stopped");
    await expect(lamp.getByTestId("helper-open")).toBeFocused();
    await expect(coat).toHaveAttribute("data-state", "working");
    await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent stopped in Go slow on the lamp");
    // The list on the page of another shot: by keyboard to the helper's own talk, beside the shot of its parent.
    await expect(turn).toContainText("Cursor Agent waits for 1 agent");
    await page.goto(`/#shows/${slug}/direct/${E01[4]}`);
    await framed(page);
    await expect(page.getByTestId("thread")).toHaveCount(0);
    await expect(page.getByTestId("agents-count")).toHaveText("2/4");
    await page.getByTestId("agents-pill").focus();
    await page.keyboard.press("Enter");
    const rows = page.getByTestId("agents-row");
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toContainText("Waiting for 1 agent");
    await expect(rows.nth(0).getByTestId("agents-stop")).toHaveText("Stop all 2");
    const [works, failed] = ["the coat", "will crash"].map((words) => rows.filter({ hasText: words }));
    await expect(works).toContainText("Working · Looking at a frame");
    await expect(works.getByTestId("agents-stop")).toHaveText("Stop");
    await expect(failed).toContainText("Failed");
    await expect(failed.getByTestId("agents-stop")).toHaveCount(0);
    await expect(page.getByTestId("agents-stop-all")).toHaveCount(0); // one tree: "Stop all 2" is that button
    await page.screenshot({ path: path.join(shots, "team_list.png") });
    await works.getByTestId("agents-go").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`${E01[0]}/th-`));
    const talk = page.locator('[data-testid="threads"][data-thread]');
    await expect(talk).toContainText("Go slow on the coat");
    // Its parent is one press away. Stop on the parent stops what it started too, and says so.
    await talk.getByTestId("thread-up").click();
    const [own, mine] = [talk.getByTestId("agent-turn").last(), talk.getByTestId("helper").filter({ hasText: "the coat" })];
    await expect(own).toContainText("Cursor Agent waits for 1 agent");
    await expect(mine).toHaveAttribute("data-state", "working");
    await own.getByTestId("agent-stop").focus();
    await page.keyboard.press("Enter");
    await expect(own).toContainText("You stopped Cursor Agent.");
    await expect(own.getByTestId("agent-close")).toBeFocused();
    await expect(mine).toHaveAttribute("data-state", "stopped");
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    expect(await states()).toEqual(["stopped", "stopped", "stopped"]);
    // Stop all, in the list: two notes and one helper; the focus goes to the composer when the list goes.
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await team(page, "Go slow on the door");
    await note(page, "Go slow on this one");
    await expect(page.getByTestId("agents-count")).toHaveText("0/3");
    await page.getByTestId("agents-pill").click();
    await page.getByTestId("agents-stop-all").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    await expect(page.getByTestId("agent-menu")).toBeFocused();
    expect(errors).toEqual([]);
  });

  test("the list goes to a thread in another episode: its talk opens beside its shot", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-team-episodes-${Date.now()}`);
    // A second episode: a copy of the first one.
    for (const part of ["episodes", "takes"]) {
      cpSync(path.join(dir, part, "e01"), path.join(dir, part, "e02"), { recursive: true });
      for (const file of readdirSync(path.join(dir, part, "e02"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".yaml"))) {
        const at = path.join(dir, part, "e02", file);
        writeFileSync(at, readFileSync(at, "utf8").replace(/\be01\b/g, "e02"));
      }
    }
    const season = path.join(dir, "seasons", "01.yaml");
    writeFileSync(season, readFileSync(season, "utf8").replace("[e01]", "[e01, e02]"));
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    const there = E01[1].replace("e01", "e02");
    await work(page, dir, { parts: ["Go slow on the path ", { cite: 1 }], cites: [{ take: `${there}/v2`, kind: "video", time: 1, until: 1.04 }] });
    await expect(page.getByTestId("agents-count")).toHaveText("0/1");
    await expect(page.getByTestId("thread")).toHaveCount(0);
    await page.getByTestId("agents-pill").click();
    await page.getByTestId("agents-go").click();
    await expect(page).toHaveURL(new RegExp(`${there}/th-`));
    const thread = page.locator('[data-testid="threads"][data-thread]');
    await expect(thread).toContainText("Go slow on the path");
    await expect(page.getByTestId("player-picture")).toBeFocused(); // the list is gone: the picture has the focus
    await thread.getByTestId("agent-stop").click();
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("a helper that cites another shot: alone there with a way to its parent; an agent outside the show; a helper of a helper", async ({ page }) => {
    test.setTimeout(180_000);
    const { errors, tidewatch } = await boot(page);
    const { dir, slug } = await lampOilShow(tidewatch, `lamp-oil-team-tree-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    // The steps are for the fake agent: a helper that cites the next shot, and has its own helper.
    const deep = `!${JSON.stringify({ tool: "start", to: "cursor_agent", text: "Go slow on the glass" })}`;
    const take = `${E01[1]}/v2`;
    const step = JSON.stringify({ tool: "start", to: "cursor_agent", text: `Match the light in [1]\n${deep}`, cites: [{ take, time: 1 }] });
    await note(page, `Compare the light\n!${step}`);
    const thread = page.getByTestId("thread").first();
    const helper = thread.getByTestId("helper").first();
    await expect(helper).toContainText("Waiting for 1 agent");
    await helper.getByTestId("helper-open").click();
    await expect(helper.getByTestId("helper")).toContainText("Go slow on the glass");
    await expect(page.getByTestId("agents-count")).toHaveText("0/3");
    await page.screenshot({ path: path.join(shots, "team_levels.png") });
    // On the other shot the helper stands alone, with its own helper; its parent is one press away.
    await page.getByTestId("direct-next").click();
    await framed(page);
    await expect(thread.getByTestId("thread-started-by").first()).toContainText("Started by Cursor Agent in Compare the light");
    await expect(thread.getByTestId("helper")).toHaveCount(1);
    await expect(thread.getByTestId("agent-stop")).toHaveText("Stop all 2");
    await thread.getByTestId("thread-up").click();
    await expect(page).toHaveURL(new RegExp(`${E01[0]}/th-`));
    const talk = page.locator('[data-testid="threads"][data-thread]');
    await expect(talk.getByTestId("thread-message").first()).toContainText("Compare the light");
    await talk.getByTestId("agent-stop").last().click();
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    // A thread of an agent outside the show's threads, and it cites nothing: in the fold, and the list opens it.
    await work(page, dir, { text: "Go slow on the sound" }, "Codex");
    await expect(page.getByTestId("agents-count")).toHaveText("0/1");
    const strays = page.getByTestId("threads-strays");
    await expect(strays).toContainText("Started by agents · 1");
    await page.getByTestId("agents-pill").click();
    await page.getByTestId("agents-go").click();
    await expect(strays.getByTestId("thread")).toBeFocused();
    await expect(strays.getByTestId("thread-started-by")).toHaveText("Started by Codex");
    await strays.getByTestId("agent-stop").click();
    await expect(page.getByTestId("agents-pill")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test.describe("phones", () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
    test("390 px, both themes: the rows, a level below, the list and Stop; 44 px targets and no sideways scroll", async ({ page }) => {
      test.setTimeout(120_000);
      const { errors, tidewatch } = await boot(page);
      const { slug } = await lampOilShow(tidewatch, `lamp-oil-team-phone-${Date.now()}`);
      await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
      const big = async (part: Locator, what: string) => expect(await part.evaluate((el: HTMLElement) => Math.min(el.offsetWidth, el.offsetHeight)), what).toBeGreaterThanOrEqual(44);
      for (const theme of ["", "graphite"]) {
        const shot = (name: string) => page.screenshot({ path: path.join(shots, `team_phone_${name}${theme && "_" + theme}.png`) });
        await page.evaluate((one) => (one ? localStorage.setItem("vinci-theme", one) : localStorage.setItem("vinci-theme", "paper")), theme);
        await page.reload();
        const deep = JSON.stringify({ tool: "start", to: "cursor_agent", text: "Go slow on the glass in the lamp" });
        await page.getByTestId("composer-text").fill(`Compare the light of these shots\n!${JSON.stringify({ tool: "start", to: "cursor_agent", text: `Match the light of the next shot\n!${deep}` })}`);
        await page.getByTestId("composer-send").tap();
        const thread = page.getByTestId("thread").first();
        const helper = thread.getByTestId("helper").first();
        await expect(helper).toContainText("Waiting for 1 agent");
        await helper.getByTestId("helper-open").tap();
        const inner = helper.getByTestId("helper");
        await inner.getByTestId("helper-open").tap();
        await expect(inner.getByTestId("thread-reply")).toBeVisible();
        for (const id of ["helper-open", "helper-stop", "agent-stop"]) await big(thread.getByTestId(id).first(), id);
        await big(helper.locator("summary").first(), "a folded line");
        expect(await inner.getByTestId("helper-open").evaluate((el) => el.clientWidth)).toBeGreaterThan(180); // two levels stay readable
        await noSideways(page, 390);
        await helper.scrollIntoViewIfNeeded();
        await shot("levels");
        await page.getByTestId("agents-pill").tap();
        await expect(page.getByRole("menu")).toBeInViewport({ ratio: 1 });
        for (const id of ["agents-pill", "agents-go", "agents-stop"]) await big(page.getByTestId(id).first(), id);
        await noSideways(page, 390);
        await shot("list");
        await page.getByTestId("agents-stop").first().tap();
        await expect(page.getByTestId("agents-pill")).toHaveCount(0);
        await expect(thread.getByTestId("agent-turn").last()).toContainText("You stopped");
        await shot("stopped");
      }
      await page.evaluate(() => localStorage.setItem("vinci-theme", "paper"));
      expect(errors).toEqual([]);
    });
  });
});

test.describe("an agent's Markdown (COREPRODUC-901)", () => {
  /** The first shot with a note in Markdown and the agent's answer in Markdown; the answer. */
  async function answered(page: Page) {
    await page.addInitScript(() => localStorage.setItem("vinci-shows-agent", "cursor_agent"));
    const { errors, tidewatch } = await boot(page);
    const { slug } = await lampOilShow(tidewatch, `lamp-oil-markdown-${Date.now()}`);
    await page.goto(`/#shows/${slug}/direct/${E01[0]}`);
    await framed(page);
    await note(page, "Is the **lamp** too cold? Answer in Markdown");
    const thread = page.getByTestId("thread").first();
    await expect(thread.getByTestId("thread-message")).toHaveCount(2);
    return { errors, thread, answer: thread.getByTestId("thread-message").nth(1) };
  }

  test("the answer is formatted, Copy gives the code, the director's note stays as typed, and a task keeps its chips", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const remote = seen(page, "GET", "example.test");
    const { errors, thread, answer } = await answered(page);
    await expect(thread.getByTestId("thread-message").first()).toContainText("Is the **lamp** too cold?");
    await expect(answer.locator("strong")).toHaveText(["The lamp is too cold.", "0:01"]);
    await expect(answer.locator("em")).toHaveText("wall");
    await expect(answer.locator("li")).toHaveText(["The wall behind it is fine", "lamp_glow drops at 0:01, and 2 * 3 stops are too many", "Warm the lamp", "Keep the coat dark"]);
    await expect(answer).toContainText("<b>No HTML</b> and ![no picture](https://example.test/a.png)");
    await expect(answer.locator("b, img, a").filter({ hasNotText: "Cursor Agent" })).toHaveCount(0);
    expect(remote()).toBe(0);
    await answer.getByTestId("code-copy").click();
    await expect(answer.getByRole("status")).toHaveText("Copied.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^A small oil lamp .* slow push in$/);
    // A task for another agent: its chip works in bold and in a list, `[1]` in code is text, and the title has no marks.
    const cites = [{ take: `${E01[0]}/v1`, time: 1 }];
    const task = { tool: "start", to: "cursor_agent", text: "**Is the lamp [1] warm?**\n- See [1], not `[1]`", cites };
    await page.getByTestId("composer-text").fill(`Ask a helper\n!${JSON.stringify(task)}`);
    await page.getByTestId("composer-send").click();
    const helper = page.getByTestId("helper");
    await expect(helper.getByTestId("helper-open")).toContainText("Cursor Agent Is the lamp warm? See, not");
    await helper.getByTestId("helper-open").click();
    await helper.locator("summary").first().click();
    const words = helper.getByTestId("thread-handoff").first();
    await expect(words.locator("strong").getByTestId("cite")).toHaveCount(1);
    await expect(words.locator("li").getByTestId("cite")).toHaveCount(1);
    await expect(words.locator("code")).toHaveText("[1]");
    await words.locator("strong").getByTestId("cite").click();
    await expect.poll(() => playhead(page)).toBeCloseTo(1, 1);
    expect(errors).toEqual([]);
  });

  test("a long code line scrolls in its block, on a desktop and on a phone, in both themes", async ({ page }) => {
    const { errors, answer } = await answered(page);
    for (const [theme, width, height] of [["graphite", 1440, 900], ["paper", 1440, 900], ["paper", 390, 844], ["graphite", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((one) => (document.documentElement.dataset.theme = one), theme);
      expect(await answer.locator("pre").evaluate((el) => [el.scrollWidth > el.clientWidth, el.scrollHeight > el.clientHeight])).toEqual([true, false]);
      expect(await answer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true); // the thread is not wider
      await noSideways(page, width);
      await answer.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, `markdown_${theme}_${width}.png`) });
    }
    expect(errors).toEqual([]);
  });
});
