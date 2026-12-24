import { type Page, expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, lampOil, shots } from "./lamp-oil";
import { citeFrom, openViewer } from "./cite";

/**
 * The sounds of a cut in the viewer of the director view (COREPRODUC-867, 868): each spoken line at its
 * real time with its loudness, a press that cites it, only that sound, a sent note that plays it again,
 * a line with no voice, music and effects, keys, a screen reader and a phone (COREPRODUC-881). The
 * daemon is in demo mode: no paid model and no agent runs.
 */

const [TEN, NINETY] = ["e01/s03/sh010", "e01/s03/sh090"];
const sound = (page: Page, name: RegExp) => page.getByRole("button", { name });
const tomas = (page: Page) => sound(page, /^Tomas, Then you light it again/);
const playhead = async (page: Page) => Number(await page.getByTestId("cut-time").getAttribute("data-time"));
const chips = (page: Page) => page.getByTestId("composer-cite");
const scrolled = (page: Page) => page.getByTestId("cut-timeline").evaluate((el) => Math.round(el.scrollLeft));

/** Open a page of the director view and wait until its sounds have their loudness (the engine answered). */
async function open(page: Page, slug: string, at: string) {
  await page.goto(`/#shows/${slug}/direct/${at}`);
  await openViewer(page);
  await expect(page.locator(".olf-sound svg").first()).toBeVisible();
}
/** Press a sound at a part of its width (0 to 1). */
async function press(page: Page, name: RegExp, part: number, button: "left" | "right" = "left") {
  const block = sound(page, name);
  const box = (await block.boundingBox())!;
  await block.click({ button, position: { x: box.width * part, y: 8 } });
}
/** The threads as an agent reads them (`vinci.olf_threads`). */
async function agentThreads(page: Page, dir: string): Promise<Record<string, any>> {
  const params = { name: "vinci.olf_threads", arguments: { path: dir } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  return JSON.parse(result.content[0].text);
}

test("the full cut shows each line at its time; a press cites it, and a sent note plays it again", async ({ page }) => {
  test.setTimeout(150_000);
  const { dir, slug, errors } = await lampOil(page);
  await open(page, slug, "e01/cut");
  const blocks = page.getByTestId("sound");
  expect(await blocks.evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")))).toEqual([
    "Tomas, You brought the oil., 0:13 to 0:14",
    "Mira, Every drop., 0:15 to 0:16",
    "Tomas, Then tonight, you light the lamp., 0:17 to 0:19",
    "Mira, What if it goes out?, 0:23 to 0:24",
    "Tomas, Then you light it again. That is the whole job., 0:25 to 0:28",
    "Clip sound, 0:29 to 0:37",
    "Mira, It's lit., no voice yet, 0:37 to 0:45",
  ]);
  await expect(page.getByTestId("sound-lane")).toHaveCount(1); // no music and no effect in this cut
  // Its place and its length are those of the voice.
  const [lane, block] = [(await page.getByTestId("sound-lane").boundingBox())!, (await tomas(page).boundingBox())!];
  expect(((block.x - lane.x) / lane.width) * 45).toBeCloseTo(24.72, 1);
  expect((block.width / lane.width) * 45).toBeCloseTo(2.78, 1);

  // A press while the film plays stops it, goes to that moment and cites the sound there.
  await page.getByTestId("cut-play").click();
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
  await press(page, /^Tomas, Then you light it again/, 0.21);
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
  await expect.poll(() => playhead(page)).toBeCloseTo(25.3, 1);
  await expect(chips(page)).toHaveText(/^1Tomas · 0:25\.3/);
  await expect(page.getByTestId("composer-text")).toHaveValue("[1] ");
  await expect(page.getByTestId("composer-text")).toBeFocused();
  await expect(page.getByTestId("sound-n")).toHaveText("1");
  const [mark, head] = [(await page.getByTestId("sound-n").boundingBox())!, (await page.locator(".olf-playhead").boundingBox())!];
  expect(Math.abs(mark.x + mark.width / 2 - head.x - 1)).toBeLessThan(2); // the number is at the playhead
  await expect(page.locator(".olf-cue").first()).toHaveText("Then you light it again. That is the whole job."); // the subtitle follows the voice
  await expect(page.getByTestId("sound-line")).toContainText("Tomas Then you light it again.");
  await expect(page.getByTestId("agent-marks")).toHaveCount(0); // it points at no picture

  // One numbering for sounds and frames, and the note is sent as the director sees it.
  await press(page, /^Clip sound/, 0.5);
  await page.keyboard.press("Escape");
  await citeFrom(page);
  await expect(chips(page)).toHaveCount(3);
  await expect(chips(page).nth(1)).toHaveText(/^2Clip sound · 0:33\.0/);
  await expect(chips(page).nth(2)).toContainText("Shot 11");
  await expect(page.getByTestId("sound-n")).toHaveText(["1", "2"]);
  await page.getByTestId("composer-remove").nth(2).click();
  await page.getByTestId("composer-text").fill("[1] Say it softer. [2] The sea is too loud.");
  await page.screenshot({ path: path.join(shots, "sounds_cited_1440.png") });
  await page.getByTestId("composer-send").click();
  await expect(chips(page)).toHaveCount(0);
  const cites = page.getByTestId("cite");
  await expect(cites).toHaveText(["1Tomas · 0:25.3", "2Clip sound · 0:33.0"]);
  await expect(page.getByTestId("sound-n")).toHaveText(["1", "2"]);

  // The agent gets who speaks and the words; no take changes.
  const read = JSON.stringify(await agentThreads(page, dir));
  expect(read).toContain("Then you light it again. That is the whole job.");
  expect(read).toContain('"name":"Tomas"');

  // A press on the chip goes to the line and plays it, then stops at its end.
  await page.getByTestId("player-picture").press("Home");
  await cites.first().click();
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
  expect(await playhead(page)).toBeGreaterThan(24.6);
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play", { timeout: 20_000 });
  expect(await playhead(page)).toBeCloseTo(27.5, 1);
  await expect(cites.first()).toHaveAttribute("aria-pressed", "true");

  // Another page opens the note's sound too: the shot page plays the same line at its own time.
  await open(page, slug, TEN);
  await expect(page.getByTestId("sound")).toHaveCount(2);
  await expect(cites.first()).toHaveText("1Tomas · 0:02.3");
  await expect(cites.nth(1)).toHaveText("2Clip sound"); // of another shot: it goes nowhere here
  await expect(cites.nth(1)).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("sound-n")).toHaveText("1");
  await cites.first().click();
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
  await expect.poll(() => playhead(page), { timeout: 20_000 }).toBeCloseTo(4.5, 1);
  expect(errors).toEqual([]);
});

test("only this sound: right-click, ⋯, Stop, Escape; the film is silent and then takes over", async ({ page }) => {
  test.setTimeout(120_000);
  const { slug, errors } = await lampOil(page);
  await open(page, slug, "e01/cut");
  const alone = page.getByTestId("sound-alone");
  const now = () => alone.evaluate((el: HTMLAudioElement) => el.currentTime);
  await page.getByTestId("cut-play").click();
  await press(page, /^Tomas, Then you light it again/, 0.5, "right");
  const menu = page.getByRole("menu", { name: /^Tomas, Then you light/ });
  await expect(menu.getByRole("menuitem")).toHaveText(["Cite this sound", "Play this sound"]);
  await expect(page.getByTestId("sound-cite")).toBeFocused();
  await page.screenshot({ path: path.join(shots, "sounds_menu_1440.png") });
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  // The file plays from the line's start in it (1.72 s), the film is stopped, and it ends with the line (4.5 s).
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
  await expect(alone).toHaveAttribute("src", /a\d\.wav|a\d\.mp3/);
  expect(await now()).toBeGreaterThan(1.7);
  await expect(page.getByTestId("sound-line")).toContainText("only this sound");
  await expect(tomas(page)).toBeFocused(); // the menu gives the focus back
  await expect(alone).toHaveCount(0, { timeout: 6000 });
  await expect(chips(page)).toHaveCount(0); // to hear a sound cites nothing

  // ⋯ has the same menu for the line at the playhead; Stop and Escape end it, and the page stays.
  await page.getByTestId("cut-clip").nth(7).press("Enter");
  await expect(page.getByTestId("sound-more")).toHaveAttribute("aria-disabled", "true"); // before the first word
  await page.getByTestId("player-picture").press("Shift+ArrowRight");
  await page.getByTestId("sound-more").click();
  await page.getByTestId("sound-play").click();
  await expect(alone).toHaveCount(1);
  await page.getByTestId("sound-more").click();
  await page.getByTestId("sound-stop").click();
  await expect(alone).toHaveCount(0);
  await page.getByTestId("sound-more").click();
  await page.getByTestId("sound-play").click();
  await expect(alone).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(alone).toHaveCount(0);
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
  // The film takes over; the menu closes with Escape and with a press outside.
  await press(page, /^Clip sound/, 0.2, "right");
  await page.getByTestId("sound-play").click();
  await expect(alone).toHaveAttribute("src", /\.mp4/);
  await page.getByTestId("cut-play").click();
  await expect(alone).toHaveCount(0);
  await page.getByTestId("cut-play").click();
  await press(page, /^Clip sound/, 0.2, "right");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("sound-menu")).toHaveCount(0);
  await press(page, /^Clip sound/, 0.2, "right");
  await page.getByTestId("direct-page").locator("h1").click();
  await expect(page.getByTestId("sound-menu")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a line with no voice, music and an effect, and a shot with no sound", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await lampOil(page);
  for (const [kind, description, start] of [["music", "Slow strings", 2], ["sfx", "A door closes", 6]] as const) {
    const made = await page.request.post(`${API}/cue`, { data: { path: dir, episode: "e01", kind, description, duration: 4, start, yes: true } }); // $0: demo mode
    expect(made.ok(), await made.text()).toBe(true);
  }
  await open(page, slug, "e01/cut");
  expect(await page.getByTestId("sound-lane").evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")))).toEqual(["Sounds", "Music", "Effects"]);
  await press(page, /^Music, Slow strings/, 0.5);
  await press(page, /^Effect, A door closes/, 0.5);
  // A line with no voice is cited too; there is nothing to play.
  await press(page, /^Mira, It's lit\./, 0.5);
  await expect(chips(page)).toHaveText([/^1Music · 0:0\d/, /^2Effect · 0:0\d/, /^3Mira · 0:41\.\d/]);
  await expect(page.getByTestId("sound-line")).toContainText("no voice yet");
  await press(page, /^Mira, It's lit\./, 0.5, "right");
  await expect(page.getByTestId("sound-play")).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("sound-play")).toContainText("No voice yet");
  await page.getByTestId("sound-play").click({ force: true });
  await expect(page.getByTestId("sound-alone")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: path.join(shots, "sounds_lanes_1440.png") });
  await page.getByTestId("composer-text").fill("[1] [2] [3] Record this one");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("cite")).toHaveText([/^1Music/, /^2Effect/, /^3Mira · 0:41\.\d/]);
  await expect(page.getByTestId("composer-error")).toHaveText("");
  expect(JSON.stringify(await agentThreads(page, dir))).toContain('"kind":"missing"');
  // The shot page has its line, and no music; the first shot has no sound at all.
  await page.goto(`/#shows/${slug}/direct/${NINETY}`);
  await expect(page.getByTestId("sound")).toHaveAttribute("aria-label", /^Mira, It's lit\., no voice yet/);
  await expect(page.getByTestId("cite").first()).toHaveText(/^1Music/);
  await page.goto(`/#shows/${slug}/direct/e01/s01/sh010`);
  await expect(page.getByTestId("sound-lane")).toHaveText("No sound in this shot");
  await expect(page.getByTestId("sound-line")).toHaveText(/^Shot 01/);
  expect(errors).toEqual([]);
});

test("the keyboard reaches each sound and cites it; a read-only sample only plays", async ({ page }) => {
  test.setTimeout(120_000);
  const { slug, errors } = await lampOil(page);
  await open(page, slug, "e01/cut");
  await page.getByTestId("cut-clip").last().focus();
  await page.keyboard.press("Tab");
  await expect(sound(page, /^Tomas, You brought the oil/)).toBeFocused(); // one Tab stop, then the arrows
  await page.keyboard.press("ArrowRight");
  await expect(sound(page, /^Mira, Every drop/)).toBeFocused();
  expect(await playhead(page)).toBe(0); // the arrows of the viewer do not run too
  await page.keyboard.press("End");
  await expect(sound(page, /^Mira, It's lit/)).toBeFocused();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowLeft");
  await expect(sound(page, /^Tomas, You brought the oil/)).toBeFocused();
  await page.keyboard.press("Enter"); // from its first word
  await expect(chips(page)).toHaveText(/^1Tomas · 0:13\.1/);
  expect(await playhead(page)).toBeCloseTo(13.08, 2);
  await expect(page.getByTestId("composer-text")).toBeFocused();
  await expect(sound(page, /^Tomas, You brought the oil.*citation 1$/)).toHaveCount(1);
  await page.getByTestId("composer-remove").click();
  // The menu key opens the menu below the block.
  await sound(page, /^Mira, Every drop/).focus();
  await sound(page, /^Mira, Every drop/).dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
  await page.getByTestId("sound-cite").press("Enter");
  await expect(chips(page)).toHaveText(/^1Mira · 0:15\.0/);
  await page.getByTestId("composer-remove").click();

  await page.route("**/vinci-api/olf/project?**", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await page.reload();
  await expect(page.locator(".olf-sound svg").first()).toBeVisible();
  await expect(page.getByTestId("composer")).toHaveCount(0);
  await press(page, /^Tomas, Then you light it again/, 0.5);
  await expect.poll(() => playhead(page)).toBeCloseTo(26.1, 0);
  await press(page, /^Tomas, Then you light it again/, 0.5, "right");
  await expect(page.getByRole("menuitem")).toHaveText(["Play this sound"]);
  expect(errors).toEqual([]);
});

test("an engine with no sounds: the lines of a clip are one block, and the subtitles share its time as before", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  await page.route("**/vinci-api/olf/sounds?**", (route) => route.fulfill({ status: 404, contentType: "application/json", body: '{"detail":"Not Found"}' }));
  await page.goto(`/#shows/${slug}/direct/e01/cut`);
  await expect(page.getByTestId("sound")).toHaveCount(4);
  await expect(page.getByTestId("sound").last()).toHaveAttribute("aria-label", /^Dialogue, What if it goes out\? Then you light it again\./);
  await page.getByTestId("cut-clip").nth(7).press("Enter");
  await expect(page.locator(".olf-cue").first()).toHaveText("What if it goes out?");
  await page.getByTestId("sound").last().press("Enter");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("cite")).toHaveText("1Dialogue · 0:23.0");
  // Then the take gets another file: the note says so and goes nowhere.
  const take = path.join(dir, "takes", TEN, "a2.yaml");
  writeFileSync(take, readFileSync(take, "utf8").replace(/^output: .*$/m, "output: asset/0000000000000000000000000000000000000000000000000000000000000000"));
  await page.reload();
  await expect(page.getByTestId("cite")).toHaveText("1a2 changed");
  await expect(page.getByTestId("cite")).toHaveAttribute("aria-disabled", "true");
});

test.describe("touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a phone: a finger picks each clip and sound, the timeline moves to the side and follows the film (COREPRODUC-881)", async ({ page }) => {
    test.setTimeout(150_000);
    const { slug, errors } = await lampOil(page);
    await open(page, slug, "e01/cut");
    const wide = (id: string) => page.getByTestId(id).evaluateAll((all) => Math.min(...all.map((el) => el.getBoundingClientRect().width)));
    const tall = (id: string) => page.getByTestId(id).evaluateAll((all) => Math.min(...all.map((el) => el.getBoundingClientRect().height)));
    expect(await wide("cut-clip")).toBeGreaterThanOrEqual(44);
    expect(await tall("cut-clip")).toBeGreaterThanOrEqual(44);
    expect(await wide("sound")).toBeGreaterThanOrEqual(28);
    expect(await tall("sound")).toBeGreaterThanOrEqual(44);
    expect((await page.getByTestId("cut-ruler").boundingBox())!.height).toBeGreaterThanOrEqual(24);
    expect((await page.getByTestId("cut-ruler").boundingBox())!.width).toBeGreaterThanOrEqual(45 * 32);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector(".shows-main")!.scrollWidth))).toBeLessThanOrEqual(width);
    }
    await page.getByTestId("cut-timeline").scrollIntoViewIfNeeded();
    const cdp = await page.context().newCDPSession(page);
    const lane = (await page.getByTestId("sound-lane").boundingBox())!;
    const pan = async (dx: number) => {
      await cdp.send("Input.synthesizeScrollGesture", { x: 200, y: lane.y + lane.height / 2, xDistance: dx, yDistance: 0, gestureSourceType: "touch", speed: 1200, preventFling: true });
    };
    // A swipe on the sounds moves the timeline: it cites nothing and does not move the playhead.
    await pan(-300);
    await expect.poll(() => scrolled(page)).toBeGreaterThan(200);
    expect(await playhead(page)).toBe(0);
    await expect(chips(page)).toHaveCount(0);
    // A drag on the ruler scrubs and does not move the timeline.
    const [ruler, at] = [(await page.getByTestId("cut-ruler").boundingBox())!, await scrolled(page)];
    const y = ruler.y + ruler.height - 2; // a finger is wide: at the lower edge it covers the clip too, and still scrubs
    const finger = (x: number) => [{ x, y, radiusX: 14, radiusY: 14, force: 1 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: finger(100) });
    for (const x of [130, 160, 200]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: finger(x) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    expect(await playhead(page)).toBeCloseTo(((200 - ruler.x) / ruler.width) * 45, 0);
    expect(await scrolled(page)).toBe(at);

    // A tap picks a clip at that moment, and a sound; no keyboard opens.
    await page.getByTestId("cut-clip").nth(4).tap();
    expect(await playhead(page)).toBeCloseTo(16, 0);
    await sound(page, /^Tomas, Then tonight/).tap();
    await expect(chips(page)).toHaveText(/^1Tomas · 0:17\.\d/);
    await expect(page.getByTestId("composer-text")).not.toBeFocused();
    await page.screenshot({ path: path.join(shots, "sounds_phone_390.png") });

    // A hold opens the menu, and its end cites nothing.
    const hold = (await sound(page, /^Tomas, Then tonight/).boundingBox())!;
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: hold.x + 20, y: hold.y + 20 }] });
    await expect(page.getByTestId("sound-menu")).toBeVisible();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(200);
    await expect(page.getByTestId("sound-menu")).toBeVisible();
    await expect(chips(page)).toHaveCount(1);
    expect((await page.getByTestId("sound-play").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: path.join(shots, "sounds_phone_menu_390.png") });
    await page.getByTestId("sound-play").tap();
    await expect(page.getByTestId("sound-alone")).toHaveCount(1);
    await expect(page.getByTestId("sound-alone")).toHaveCount(0, { timeout: 6000 });

    // The film plays: the timeline follows the playhead, and waits while the person moves it.
    const seen = () => page.evaluate(() => {
      const [head, box] = [".olf-playhead", ".olf-timeline"].map((one) => document.querySelector(one)!.getBoundingClientRect());
      return head.left >= box.left && head.left <= box.right;
    });
    await page.getByTestId("cut-play").tap();
    const start = await scrolled(page);
    await expect.poll(() => scrolled(page), { timeout: 8000 }).toBeGreaterThan(start + 40);
    expect(await seen()).toBe(true);
    await pan(300);
    const moved = await scrolled(page);
    await page.waitForTimeout(700);
    expect(Math.abs((await scrolled(page)) - moved)).toBeLessThanOrEqual(1);
    await expect.poll(() => scrolled(page), { timeout: 8000 }).toBeGreaterThan(moved + 100); // then it follows again
    await page.waitForTimeout(600);
    expect(await seen()).toBe(true);
    await page.getByTestId("cut-play").tap();
    // With reduced motion it turns a page at a time.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByTestId("cut-clip").nth(7).press("Enter");
    await page.getByTestId("cut-play").tap();
    const places = new Set<number>();
    for (let i = 0; i < 12; i += 1) (places.add(await scrolled(page)), await page.waitForTimeout(100));
    expect(places.size).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  });
});
