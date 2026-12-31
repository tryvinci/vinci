import { type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { lampOil as sample, shots } from "./lamp-oil";
import { approveTake, openViewer, showAction } from "./cite";

/**
 * An agent shows the director a place in the open director view, and reads what is on the screen
 * (`vinci.olf_view`, COREPRODUC-861): each kind of place, Back, an offer while the director works, two
 * tabs, a hidden tab, a daemon that went away, keys, a screen reader and a phone. The agent is a call
 * to `/mcp`. No model runs.
 */

const [S1, S2, S7] = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh070"];

type Show = { dir: string; slug: string; errors: string[] };

/** The Lamp Oil copy, with an older take of Shot 02 and a second episode. */
async function lampOil(page: Page): Promise<Show> {
  const show = await sample(page);
  const { dir } = show;
  // Shot 02 has one video in the sample: an older take of it, with the same file.
  const v2 = path.join(dir, "takes", `${S2}/v2.yaml`);
  writeFileSync(v2.replace("v2.yaml", "v1.yaml"), readFileSync(v2, "utf8").replace("sh020/v2", "sh020/v1").replace("status: approved", "status: draft").replace("2026-12-03", "2026-12-02"));
  for (const part of ["episodes", "takes"]) {
    cpSync(path.join(dir, part, "e01"), path.join(dir, part, "e02"), { recursive: true });
    for (const file of readdirSync(path.join(dir, part, "e02"), { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".yaml"))) {
      const at = path.join(dir, part, "e02", file);
      writeFileSync(at, readFileSync(at, "utf8").replace(/\be01\b/g, "e02"));
    }
  }
  const season = path.join(dir, "seasons", "01.yaml");
  writeFileSync(season, readFileSync(season, "utf8").replace("[e01]", "[e01, e02]"));
  return show;
}

/** Call `vinci.olf_view` as an agent does. */
async function view(page: Page, dir: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const params = { name: "vinci.olf_view", arguments: { path: dir, ...(Object.keys(args).length ? { agent: "Claude Code" } : {}), ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

const said = (page: Page) => page.getByTestId("view-said");
const at = (page: Page) => page.getByTestId("direct-page");
const playhead = async (page: Page) => Number(await page.getByTestId("cut-time").getAttribute("data-time"));
/** The viewer has a picture. */
const framed = async (page: Page) => {
  await openViewer(page);
  await expect.poll(() => page.locator(".olf-player-pic video").evaluateAll((all) => all.some((el) => (el as HTMLVideoElement).readyState >= 2 && !(el as HTMLVideoElement).seeking))).toBe(true);
};
/** The page is still: the last key or press is more than two seconds ago. */
const quiet = (page: Page) => page.waitForTimeout(2100);
/** Open a place, and wait until the daemon knows it: for 5 seconds it can still know the page of the test before. */
async function openAt(page: Page, { dir, slug }: Show, place: string) {
  await page.goto(`/#shows/${slug}/direct/${place}`);
  await expect(at(page)).toBeVisible();
  await expect.poll(() => view(page, dir).then(({ shot, episode }) => shot || episode)).toBe(place);
}
/** Hide the page, or bring it back, as another tab in front does. */
const hide = (page: Page, hidden: boolean) =>
  page.evaluate((off) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => off });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

test("an agent goes to each kind of place, and Back returns to the place and the time (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(180_000);
  const show = await lampOil(page);
  const { dir } = show;
  await openAt(page, show, "e01");
  await expect(page.getByTestId("view-line")).toHaveText("");

  // From the grid to a shot.
  const moved = await view(page, dir, { shot: S7 });
  expect(moved).toMatchObject({ state: "moved", place: { episode: "e01", at: S7 } });
  await expect(at(page)).toHaveAttribute("data-at", S7);
  await expect(said(page)).toHaveText("Claude Code opened Shot 07");
  await expect(page.getByTestId("player-picture")).toBeFocused();
  await framed(page);
  await page.screenshot({ path: path.join(shots, "view_moved_shot.png") });
  await page.getByTestId("view-back").click();
  await expect(at(page)).toHaveAttribute("data-at", "grid");
  await expect(said(page)).toHaveText("");
  await expect(page.locator(`[data-testid="direct-card"][data-shot="${S7}"]`)).toBeFocused();

  // A take and a second; the shot opens with v2 (chosen), and v1 is another take.
  await page.locator(`[data-testid="direct-card"][data-shot="${S2}"]`).click();
  await expect(at(page)).toHaveAttribute("data-at", S2);
  await page.getByTestId("player-picture").press("ArrowRight");
  const before = await playhead(page);
  const own = await page.locator('[data-testid="direct-take"][aria-selected="true"]').getAttribute("data-take");
  expect(own).toBe(`${S2}/v2`);
  await quiet(page);
  expect((await view(page, dir, { take: `${S2}/v1`, time: 1.5 })).state).toBe("moved");
  await expect(page.locator('[data-testid="direct-take"][aria-selected="true"]')).toHaveAttribute("data-take", `${S2}/v1`);
  await expect.poll(() => playhead(page)).toBeCloseTo(1.5, 1);
  await expect(said(page)).toHaveText("Claude Code opened Shot 02 · v1 at 0:01.5");
  // A second move with no input between them: Back goes to the director's own place.
  expect((await view(page, dir, { episode: "e01", time: 12 })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", "cut");
  await expect.poll(() => playhead(page)).toBeCloseTo(12, 1);
  await expect(said(page)).toHaveText("Claude Code opened the full cut at 0:12.0");
  await framed(page);
  await page.screenshot({ path: path.join(shots, "view_moved_cut.png") });
  await expect(page.getByTestId("view-back")).toHaveAttribute("aria-label", /^Back to Shot 02 · v2 at 0:00/);
  await page.getByTestId("view-back").click();
  await expect(at(page)).toHaveAttribute("data-at", S2);
  await expect(page.locator('[data-testid="direct-take"][aria-selected="true"]')).toHaveAttribute("data-take", own!);
  await expect.poll(() => playhead(page)).toBeCloseTo(before, 1);

  // A thread: its talk opens beside its shot.
  const cites = [{ take: `${S7}/v2`, kind: "video", time: 1, until: 1.04 }];
  const { thread } = await (await page.request.post("/vinci-api/olf/threads", { data: { path: dir, parts: ["She turns too fast ", { cite: 1 }], cites } })).json();
  await quiet(page);
  expect((await view(page, dir, { thread })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", S7);
  await expect(page.locator(`[data-testid="threads"][data-thread="${thread}"]`)).toContainText("She turns too fast");
  await expect(said(page)).toHaveText(/^Claude Code opened (a note|the note “She turns too fast.*”)$/);
  await expect.poll(async () => (await view(page, dir)).thread).toBe(thread);

  // Another episode: the talk stays, and so do the line and Back. Then its shots, from there.
  const there = S1.replace("e01", "e02");
  expect((await view(page, dir, { shot: there, time: 1 })).state).toBe("moved");
  await expect(page).toHaveURL(new RegExp(`${there}/${thread}$`));
  await expect(said(page)).toHaveText("Claude Code opened E02 · Shot 01 · v1 at 0:01.0");
  await expect.poll(() => playhead(page)).toBeCloseTo(1, 1);
  expect((await view(page, dir, { episode: "e02" })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", "grid");
  await expect(said(page)).toHaveText("Claude Code opened all shots");
  await page.getByTestId("view-back").click();
  await expect(page).toHaveURL(new RegExp(`${S2}$`)); // still the director's own place, in the first episode, with no talk beside it as before
  await expect(page.locator('[data-testid="threads"][data-thread]')).toHaveCount(0);

  // The line ends when the director goes on.
  await quiet(page);
  await view(page, dir, { shot: S7 });
  await expect(said(page)).toHaveText("Claude Code opened Shot 07");
  await page.getByTestId("direct-prev").click();
  await expect(said(page)).toHaveText("");
  expect(show.errors).toEqual([]);
});

test("the agent plays a moment, and a playing film is not pulled away (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(120_000);
  const show = await lampOil(page);
  const { dir } = show;
  await openAt(page, show, S1);
  await page.getByTestId("player-picture").focus();
  await quiet(page);
  expect((await view(page, dir, { episode: "e01", time: 5, play: true })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", "cut");
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
  await expect.poll(() => playhead(page)).toBeGreaterThan(5.2);
  await expect.poll(async () => (await view(page, dir)).playing).toBe(true);
  const offered = await view(page, dir, { shot: S7 });
  expect(offered).toMatchObject({ state: "offered", work: "plays the film" });
  await expect(said(page)).toHaveText("Claude Code wants to show Shot 07");
  await expect(at(page)).toHaveAttribute("data-at", "cut");
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause"); // it goes on
  // A second one takes its place.
  expect((await view(page, dir, { shot: S2 })).state).toBe("offered");
  await expect(said(page)).toHaveText("Claude Code wants to show Shot 02");
  await page.screenshot({ path: path.join(shots, "view_offer_playing.png") });
  await page.getByTestId("view-dismiss").click();
  await expect(said(page)).toHaveText("");
  await expect(at(page)).toHaveAttribute("data-at", "cut");
  expect(show.errors).toEqual([]);
});

test("an offer while the director types, marks a range, changes a color or uploads (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(180_000);
  const show = await lampOil(page);
  const { dir } = show;
  await openAt(page, show, S1);
  const box = page.getByTestId("composer-text");
  await box.fill("Make this");
  const place = async () => (await said(page).boundingBox())!;
  const text = (await box.boundingBox())!;
  expect(await view(page, dir, { shot: S7, time: 1 })).toMatchObject({ state: "offered", work: "writes a note" });
  await expect(said(page)).toHaveText("Claude Code wants to show Shot 07 · v2 at 0:01.0");
  await expect(box).toBeFocused(); // nothing moved, and nothing under the pointer shifts
  expect((await box.boundingBox())!.y).toBe(text.y);
  expect((await place()).y).toBeLessThan(text.y);
  await page.keyboard.type(" warmer");
  await expect(box).toHaveValue("Make this warmer");
  await page.screenshot({ path: path.join(shots, "view_offer_typing.png") });
  // Go with the keyboard; the draft waits on its own shot.
  await page.getByTestId("view-go").focus();
  await expect(page.getByRole("button", { name: "Go to Shot 07 · v2 at 0:01.0" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(at(page)).toHaveAttribute("data-at", S7);
  await expect.poll(() => playhead(page)).toBeCloseTo(1, 1);
  await expect(page.getByTestId("player-picture")).toBeFocused();
  await expect(said(page)).toHaveText("Claude Code opened Shot 07 · v2 at 0:01.0");
  await page.getByTestId("view-back").click();
  await expect(at(page)).toHaveAttribute("data-at", S1);
  await expect(box).toHaveValue("Make this warmer");
  await box.fill("");

  // A range.
  await page.getByTestId("player-picture").focus();
  await page.keyboard.press("r");
  await quiet(page);
  expect(await view(page, dir, { shot: S7 })).toMatchObject({ state: "offered", work: "marks a range" });
  await page.getByTestId("range-cancel").click();

  // An unsaved color: the preview stays.
  await page.getByTestId("viewer-more").click();
  await page.getByTestId("grade-open").click();
  await page.getByTestId("grade-warmth").press("ArrowRight");
  await quiet(page);
  expect(await view(page, dir, { shot: S7 })).toMatchObject({ state: "offered", work: "changes a color" });
  await expect(page.getByTestId("grade-warmth")).toHaveValue("1");
  await page.screenshot({ path: path.join(shots, "view_offer_color.png") });
  await page.getByTestId("grade-cancel").click();

  // An upload that runs.
  let free = () => undefined as void;
  const held = new Promise<void>((done) => (free = done));
  await page.route("**/vinci-api/assets", async (route) => (await held, route.abort()));
  await page.getByTestId("composer-files").setInputFiles({ name: "coat.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") });
  await quiet(page);
  const { state, work } = await view(page, dir, { shot: S7 });
  expect([state, work]).toEqual(["offered", "adds a file"]);
  free();
  await expect.poll(async () => (await view(page, dir)).work ?? "").toBe("");
  // A pointer that is down.
  await page.mouse.move(700, 20);
  await page.mouse.down();
  await quiet(page);
  expect(await view(page, dir, { shot: S2 })).toMatchObject({ state: "offered", work: "uses the page" });
  await page.mouse.up();
  await quiet(page);
  expect((await view(page, dir, { shot: S2 })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", S2);
});

test("the agent reads the screen, and a press just after a move approves nothing (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(120_000);
  const show = await lampOil(page);
  const { dir } = show;
  await openAt(page, show, "e01");
  expect(await view(page, dir)).toMatchObject({ open: true, on_screen: true, page: "episode", episode: "e01" });
  await page.locator(`[data-testid="direct-card"][data-shot="${S2}"]`).click();
  await page.getByTestId("player-picture").press("ArrowRight");
  await expect.poll(async () => (await view(page, dir)).time ?? 0).toBeGreaterThan(0);
  const seen = await view(page, dir);
  expect(seen).toMatchObject({ page: "shot", episode: "e01", shot: S2, take: `${S2}/v2`, playing: false });
  expect(seen.age).toBeLessThan(3);
  // The same second works for the tools that take a take and a time.
  expect((await view(page, dir, { take: seen.take, time: seen.time })).place).toMatchObject({ take: seen.take, time: expect.any(Number) });
  await page.goto(`/#shows/${show.slug}/direct/e01/cut`);
  await expect.poll(async () => (await view(page, dir)).clip).toBe(0); // the cut is there
  expect(await view(page, dir)).toMatchObject({ clip: 0, take: `${S1}/v1`, time: 0 });

  const writes: string[] = [];
  page.on("request", (req) => void (/\/olf\/(take|select)/.test(req.url()) && req.method() !== "GET" && writes.push(req.url())));
  writeFileSync(path.join(dir, "takes", `${S2}/v2.yaml`), readFileSync(path.join(dir, "takes", `${S2}/v2.yaml`), "utf8").replace("status: approved", "status: draft"));
  await page.reload();
  await expect.poll(async () => (await view(page, dir)).open).toBe(true);
  await quiet(page);
  await page.evaluate((id) => {
    // As soon as the shot is there: an Enter that was on its way.
    new MutationObserver((_, watch) => {
      const picture = document.querySelector<HTMLElement>("[data-viewer]");
      if (!picture || !document.querySelector(`[data-at="${id}"]`)) return;
      watch.disconnect();
      picture.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      (window as any).pressed = true;
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  }, S2);
  expect((await view(page, dir, { shot: S2 })).state).toBe("moved");
  await expect.poll(() => page.evaluate(() => (window as any).pressed)).toBe(true);
  await page.waitForTimeout(1000);
  expect(writes).toEqual([]);
  await approveTake(page); // now it is a decision
  await expect.poll(() => writes.length).toBeGreaterThan(0);
  expect(show.errors).toEqual([]);
});

test("two tabs, a hidden tab, no tab, and a daemon that went away (COREPRODUC-861)", async ({ page, context }) => {
  test.setTimeout(180_000);
  const show = await lampOil(page);
  const { dir } = show;
  await openAt(page, show, "e01");
  await page.mouse.move(300, 300);
  const second = await context.newPage();
  await second.goto("/");
  await expect(second).toHaveURL(/[?&]project=/);
  await second.goto(`/#shows/${show.slug}/direct/${S1}`);
  await expect(second.getByTestId("player-picture")).toBeVisible();
  await second.mouse.move(300, 300);
  await second.waitForTimeout(1300);
  // The tab that the director used last moves.
  expect((await view(page, dir, { shot: S7 })).state).toBe("moved");
  await expect(at(second)).toHaveAttribute("data-at", S7);
  await expect(at(page)).toHaveAttribute("data-at", "grid");
  await page.mouse.move(320, 320);
  await page.waitForTimeout(1300);
  expect((await view(page, dir, { shot: S2 })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", S2);
  await expect(at(second)).toHaveAttribute("data-at", S7);
  // A tab on screen goes before a hidden one that was used later.
  await hide(page, true);
  await page.waitForTimeout(300);
  expect((await view(page, dir, { shot: S1 })).state).toBe("moved");
  await expect(at(second)).toHaveAttribute("data-at", S1);

  // Only a hidden view: it asks nothing, and the move is there when the director comes back.
  await second.close();
  await expect.poll(async () => (await view(page, dir)).on_screen).toBe(false); // the closed tab says goodbye: slowly on a busy computer
  let asked = 0;
  page.on("request", (req) => void (req.url().endsWith("/olf/view") && (asked += 1)));
  expect(await view(page, dir)).toMatchObject({ open: true, on_screen: false });
  expect((await view(page, dir, { shot: S7 })).state).toBe("waiting");
  await page.waitForTimeout(2500);
  expect(asked).toBe(0);
  await expect(at(page)).toHaveAttribute("data-at", S2);
  await hide(page, false);
  await expect(at(page)).toHaveAttribute("data-at", S7);
  await expect(said(page)).toHaveText("Claude Code opened Shot 07");

  // The daemon goes away and comes back: the page tells it again.
  let down = true;
  await page.route("**/vinci-api/olf/view", (route) => (down ? route.fulfill({ status: 502, body: "gone" }) : route.continue()));
  await page.waitForTimeout(2000);
  down = false;
  await expect.poll(async () => (await view(page, dir)).age ?? 99, { timeout: 10_000 }).toBeLessThan(1.5);
  expect((await view(page, dir, { shot: S1 })).state).toBe("moved");
  await expect(at(page)).toHaveAttribute("data-at", S1);
  await page.unroute("**/vinci-api/olf/view");

  // The list of shows is no director view: nothing moves, and the agent gets the address of the place.
  await showAction(page, "Close show");
  await expect(at(page)).toHaveCount(0);
  const closed = await view(page, dir, { shot: S7 });
  expect(closed.state).toBe("closed");
  await page.goto(`/${closed.url.slice(closed.url.indexOf("#"))}`);
  await expect(at(page)).toHaveAttribute("data-at", S7);
});

test("a host without the route asks nothing (COREPRODUC-887)", async ({ page }) => {
  const show = await lampOil(page);
  await page.route("**/vinci-api/routes", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    delete body.paths["/olf/view"];
    await route.fulfill({ response: res, json: body });
  });
  await page.reload();
  let asked = 0;
  page.on("request", (req) => void (req.url().endsWith("/olf/view") && (asked += 1)));
  await page.goto(`/#shows/${show.slug}/direct/${S1}`);
  await expect(page.getByTestId("player-picture")).toBeVisible();
  await page.getByTestId("direct-next").click();
  await expect(at(page)).toHaveAttribute("data-at", S2);
  await page.waitForTimeout(1500);
  expect(asked).toBe(0);
  await expect(page.getByTestId("view-line")).toHaveCount(0);
  expect(show.errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the line fits a phone, also over the color sheet, in both themes (COREPRODUC-861)", async ({ page }) => {
    test.setTimeout(120_000);
    const show = await lampOil(page);
    const { dir } = show;
    await openAt(page, show, "e01");
    await quiet(page);
    expect((await view(page, dir, { take: `${S2}/v1`, time: 1.5 })).state).toBe("moved");
    await expect(said(page)).toHaveText("Claude Code opened Shot 02 · v1 at 0:01.5");
    const inside = async () => {
      for (const id of ["view-back", "view-go", "view-dismiss"]) {
        const button = page.getByTestId(id);
        if (!(await button.count())) continue;
        const box = (await button.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector(".shows-main")?.scrollWidth || 0))).toBeLessThanOrEqual(390);
    };
    const line = (await page.getByTestId("view-line").boundingBox())!;
    expect(line.y + line.height).toBeLessThanOrEqual((await page.getByTestId("direct-back").boundingBox())!.y); // it covers no button
    await framed(page);
    for (const theme of ["graphite", "paper"]) {
      await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
      await page.waitForTimeout(300);
      await inside();
      await page.screenshot({ path: path.join(shots, `view_phone_${theme}.png`) });
    }
    await page.getByTestId("view-back").tap();
    await expect(at(page)).toHaveAttribute("data-at", "grid");
    await page.locator(`[data-testid="direct-card"][data-shot="${S1}"]`).tap();
    await page.getByTestId("viewer-more").tap();
    await page.getByTestId("grade-open").tap();
    await page.getByTestId("grade-warmth").press("ArrowRight");
    expect((await view(page, dir, { shot: S7 })).state).toBe("offered");
    await inside();
    await page.screenshot({ path: path.join(shots, "view_phone_color.png") });
    await page.getByTestId("view-go").tap(); // not under the sheet
    await expect(at(page)).toHaveAttribute("data-at", S7);
    expect(show.errors).toEqual([]);
  });
});
