import { type Locator, type Page, expect, test } from "@playwright/test";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, clips, lampOil, shots } from "./lamp-oil";
import { citeFrom, closeViewer, openViewer } from "./cite";

/**
 * Color and light of one clip (COREPRODUC-905): the live preview in the one viewer, Compare, Use it, Undo,
 * and each case where the color cannot change. Lamp Oil E01 has 12 shots and 10 clips; Scene 2 is not in
 * the cut. A color is a line in episode.yaml: no agent, no model run. A color that an agent proposes has a
 * card in its thread (COREPRODUC-906): the agent is a call to `/mcp`, or the fake one of e2e/fake-cli.
 */

const SHOT = "e01/s01/sh010"; // clip 1 of the cut
const NOIR = { brightness: -5, contrast: 45, saturation: -100 };

/** Change a clip as an agent or another tab does. */
const change = async (page: Page, dir: string, clip: number, fields: Record<string, unknown>) =>
  expect((await page.request.patch(`${API}/cut`, { data: { path: dir, episode: "e01", clip, fields } })).ok()).toBe(true);

/** The color filters of the pictures on screen, as numbers of their matrix; "" is a picture with no filter. */
const filters = (page: Page, root = ".olf-player-pic") =>
  page.locator(`${root} .olf-cut-layer, ${root} img, ${root} video`).evaluateAll((all) =>
    [...new Set(all)].map((el) => {
      const name = /url\(["']?#(.+?)["']?\)/.exec(getComputedStyle(el).filter)?.[1];
      return name ? document.getElementById(name)!.querySelector("feColorMatrix")!.getAttribute("values")! : "";
    }),
  );

/** How far the picture on screen is from gray: the mean distance between its color channels (0 to 255). */
async function chroma(page: Page): Promise<number> {
  await openViewer(page);
  await expect.poll(() => page.locator(".olf-player-pic video").first().evaluate((el: HTMLVideoElement) => el.readyState >= 2 && !el.seeking)).toBe(true);
  const box = (await page.locator(".olf-player-pic").first().boundingBox())!;
  const clip = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.35, width: box.width * 0.4, height: box.height * 0.2 };
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const canvas = Object.assign(document.createElement("canvas"), { width: bitmap.width, height: bitmap.height }).getContext("2d")!;
    canvas.drawImage(bitmap, 0, 0);
    const px = canvas.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2]);
    return sum / (px.length / 4);
  }, (await page.screenshot({ clip })).toString("base64"));
}

/** Open the panel from the viewer's ⋯ menu. */
async function openPanel(page: Page, touch = false) {
  const press = touch ? "tap" : "click";
  await closeViewer(page); // the menu is on the conversation; the color opens the drawer again
  await page.getByTestId("viewer-more")[press]();
  await page.getByTestId("grade-open")[press]();
  await expect(page.getByTestId("grade-panel")).toBeVisible();
}

/** The PATCH requests to the cut, from now. */
function writes(page: Page): () => number {
  let n = 0;
  page.on("request", (req) => void (req.method() === "PATCH" && req.url().endsWith("/olf/cut") && (n += 1)));
  return () => n;
}

test("a shot: slide, compare, use, and undo; a cancel writes nothing (COREPRODUC-905)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const saves = writes(page);
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  const color = await chroma(page);
  expect(await filters(page)).toEqual([""]); // no color, no filter
  await openPanel(page);
  await expect(page.getByTestId("grade-clip")).toHaveText("Shot 01 · clip 1 of 10");
  await expect(page.getByTestId("grade-warmth")).toBeFocused();
  await expect(page.getByTestId("grade-use")).toHaveAttribute("aria-disabled", "true"); // nothing to save yet
  await expect(page.getByTestId("grade-reset")).toHaveAttribute("aria-disabled", "true");

  // A slider shows at once, by the mouse and by the keys; a double click sets it to 0.
  const warmth = page.getByTestId("grade-warmth");
  const box = (await warmth.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 4 });
  const [live] = await filters(page);
  expect(live).not.toBe("");
  await page.mouse.up();
  await warmth.press("ArrowRight");
  expect((await filters(page))[0]).not.toBe(live);
  await expect(warmth).toHaveAttribute("aria-valuetext", /^\+\d+$/);
  await warmth.dblclick({ position: { x: box.width * 0.8, y: box.height / 2 } });
  await expect(warmth).toHaveValue("0");
  await expect.poll(() => filters(page)).toEqual([""]);

  // Compare shows the saved clip while it is held: the pointer, the B key, and Space on the button.
  await page.getByTestId("grade-look").filter({ hasText: "Noir" }).click();
  const [noir] = await filters(page);
  expect(await chroma(page)).toBeLessThan(2); // black and white on screen, not only in the style
  expect(color).toBeGreaterThan(20);
  const compare = page.getByTestId("grade-compare");
  await compare.hover();
  await page.mouse.down();
  await expect.poll(() => filters(page)).toEqual([""]);
  await expect(compare).toHaveAttribute("aria-pressed", "true");
  await page.mouse.up();
  await expect.poll(() => filters(page)).toEqual([noir]);
  await page.getByTestId("player-picture").focus();
  await page.keyboard.down("b");
  await expect.poll(() => filters(page)).toEqual([""]);
  await page.keyboard.up("b");
  await expect.poll(() => filters(page)).toEqual([noir]);
  await compare.focus();
  await page.keyboard.down("Space");
  await expect.poll(() => filters(page)).toEqual([""]);
  await page.keyboard.up("Space");
  await expect.poll(() => filters(page)).toEqual([noir]);

  // Escape closes the panel, not the page, and writes nothing.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("grade-panel")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`direct/${SHOT}$`));
  await expect.poll(() => filters(page)).toEqual([""]);
  expect(saves()).toBe(0);

  // Use it saves one time and says what changed.
  await openPanel(page);
  await page.getByTestId("grade-look").filter({ hasText: "Noir" }).click();
  await page.getByTestId("grade-use").dblclick();
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 now has brightness -5, contrast +45, saturation -100.");
  await expect(page.getByTestId("grade-panel")).toHaveCount(0);
  expect(saves()).toBe(1);
  expect((await clips(page, dir))[0].grade).toEqual(NOIR);
  expect(await filters(page)).toEqual([noir]);

  // A second change: Undo goes back to the color before it, not to none.
  await openPanel(page);
  await page.getByTestId("grade-saturation").fill("-40");
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("grade-said")).toContainText("saturation -40");
  await page.getByTestId("grade-undo").click();
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 is back to brightness -5, contrast +45, saturation -100.");
  await expect(page.getByTestId("grade-undo")).toHaveCount(0);
  await expect(page.getByTestId("player-picture")).toBeFocused(); // never the page body
  expect((await clips(page, dir))[0].grade).toEqual(NOIR);

  // Undo of the first color gives no color at all.
  await openPanel(page);
  await page.getByTestId("grade-reset").click();
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 now has its own color again.");
  expect((await clips(page, dir))[0].grade).toBeNull();
  await expect.poll(() => filters(page)).toEqual([""]);
  // Words that the person types while the Undo is saved stay in the text field (COREPRODUC-973).
  let save = () => undefined as void;
  const free = new Promise<void>((done) => (save = done));
  await page.route("**/vinci-api/olf/cut", async (route) => (await free, route.fallback()));
  await page.getByTestId("grade-undo").click();
  await page.getByTestId("composer-text").click();
  await page.keyboard.type("Too dark, ");
  save();
  await expect.poll(() => filters(page)).toEqual([noir]);
  await page.keyboard.type("or crop it");
  await expect(page.getByTestId("composer-text")).toHaveValue("Too dark, or crop it");
  await page.getByTestId("composer-text").fill("");

  // The line goes when someone else changes that color: its Undo is no longer true.
  await change(page, dir, 0, { grade: { warmth: 50 } });
  await page.reload();
  await expect.poll(() => filters(page)).not.toEqual([noir]);
  await expect(page.getByTestId("grade-said")).toHaveText("");

  // The card in the grid has the color of its clip, and the other cards have none.
  await page.getByTestId("direct-back").click();
  await expect(page.getByTestId("direct-card")).toHaveCount(12);
  await expect.poll(async () => (await filters(page, `[data-testid="direct-card"][data-shot="${SHOT}"]`)).filter(Boolean).length).toBe(1);
  expect((await filters(page, `[data-testid="direct-card"][data-shot="e01/s01/sh020"]`)).filter(Boolean)).toEqual([]);
  expect(errors).toEqual([]);
});

test("a save that fails keeps the values: a changed cut (409), then a full disk", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await openPanel(page);
  await page.getByTestId("grade-warmth").fill("30");
  await change(page, dir, 1, { out: 3 }); // another tab
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("grade-error")).toContainText("The cut changed after you opened it");
  await expect(page.getByTestId("grade-warmth")).toHaveValue("30");
  expect((await clips(page, dir))[0].grade).toBeNull();
  await page.route("**/olf/cut", (route) => route.fulfill({ status: 500, json: { detail: "disk full" } }), { times: 1 });
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("grade-error")).toContainText("disk full");
  await expect(page.getByTestId("grade-warmth")).toHaveValue("30");
  await page.getByTestId("grade-use").click(); // the new cut is on screen: now it saves
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 now has warmth +30.");
  const saved = await clips(page, dir);
  expect([saved[0].grade.warmth, saved[1].out]).toEqual([30, 3]);
  // An undo that fails says so and can be pressed again.
  await page.route("**/olf/cut", (route) => route.fulfill({ status: 500, json: { detail: "disk full" } }), { times: 1 });
  await page.getByTestId("grade-undo").click();
  await expect(page.locator(".olf-grade-line [role=alert]")).toContainText("disk full");
  await page.getByTestId("grade-undo").click();
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 is back to its own color.");
  // An unsaved preview does not go to the next shot.
  await openPanel(page);
  await page.getByTestId("grade-warmth").fill("80");
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("grade-panel")).toHaveCount(0);
  await expect.poll(() => filters(page)).toEqual([""]);
  expect(errors.filter((line) => !/status of (409|500)/.test(line))).toEqual([]);
});

test("where the color cannot change: a shot not in the cut, another take, no file, a sample, an older host", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const saves = writes(page);
  const off = async (why: string) => {
    await page.getByTestId("viewer-more").click();
    await expect(page.getByTestId("grade-open")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("grade-open")).toContainText(why);
    await page.getByTestId("grade-open").click({ force: true }); // aria-disabled: the reason can still be read
    await expect(page.getByTestId("grade-panel")).toHaveCount(0);
    await page.keyboard.press("Escape");
  };
  await page.goto(`/#shows/${slug}/direct/e01/s02/sh010`);
  await off("This shot is not in the cut");
  await page.request.post(`${API}/render`, { data: { path: dir, shot: SHOT, kind: "video" } }); // a $0 mock take
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await page.locator('[data-testid="direct-take"]').filter({ hasText: "v2" }).click();
  await off("The cut plays v1 of this shot");
  const [first] = await clips(page, dir);
  rmSync(path.join(dir, first.file));
  await page.reload();
  await page.locator('[data-testid="direct-take"]').filter({ hasText: "v1" }).click();
  await off("This clip has no file");

  // A read-only sample: the preview works, and a copy is offered in place of Use it.
  await page.route("**/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await page.goto(`/#shows/${slug}/direct/e01/s01/sh020`);
  await page.reload();
  await openPanel(page);
  await page.getByTestId("grade-look").first().click();
  expect((await filters(page))[0]).not.toBe("");
  await expect(page.getByTestId("grade-copy")).toHaveText("Make a copy to use it");
  await expect(page.getByTestId("grade-use")).toHaveCount(0);

  // An older host gives no `grade` on its clips: no action, no filter.
  await page.route("**/olf/cut?*", async (route) => {
    const res = await route.fetch();
    const cut = await res.json();
    for (const clip of cut.clips) delete clip.grade, delete clip.matrix;
    await route.fulfill({ response: res, json: cut });
  });
  await page.reload();
  await expect(page.getByTestId("cut-play")).toBeVisible();
  await chroma(page);
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-editor")).toBeVisible();
  await expect(page.getByTestId("grade-open")).toHaveCount(0);
  await page.keyboard.press("Escape");
  expect(await filters(page)).toEqual([""]);
  await page.unrouteAll({ behavior: "ignoreErrors" }); // a poll of the cut can be on its way
  expect(saves()).toBe(0);
  expect(errors.filter((line) => !/status of 404/.test(line))).toEqual([]);
});

test("the full cut and the Cut editor: each clip has its own color, also in a fade", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await change(page, dir, 0, { grade: { warmth: 60 } });
  await change(page, dir, 1, { transition: "fade", grade: { saturation: -100 } });
  await page.goto(`/#shows/${slug}/direct/e01/cut`);
  await expect(page.getByTestId("cut-clip")).toHaveCount(10);
  expect(await filters(page)).toHaveLength(1);
  const start = (await clips(page, dir))[1].start;
  await page.getByTestId("player-picture").focus();
  const lane = (await page.locator(".olf-lane-video").boundingBox())!;
  const total = (await clips(page, dir)).at(-1)!;
  await page.mouse.click(lane.x + (lane.width * (start + 0.2)) / (total.start + total.length), lane.y + lane.height / 2);
  await expect.poll(async () => new Set((await filters(page)).filter(Boolean)).size).toBe(2); // two pictures, two colors

  // The panel is for the clip under the playhead; a change stays on its clip when the film goes on.
  await page.getByTestId("cut-clip").nth(3).click();
  await openPanel(page);
  await expect(page.getByTestId("grade-clip")).toContainText("clip 4 of 10");
  await page.getByTestId("cut-clip").nth(4).click();
  await expect(page.getByTestId("grade-clip")).toContainText("clip 5 of 10"); // no change yet: it follows
  await page.getByTestId("grade-warmth").fill("-50");
  await page.getByTestId("cut-clip").nth(6).click();
  await expect(page.getByTestId("grade-clip")).toContainText("clip 5 of 10");
  await page.getByTestId("grade-show").click();
  await expect.poll(async () => (await filters(page))[0]).not.toBe("");
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("grade-said")).toContainText("now has warmth -50.");
  expect((await clips(page, dir)).map((clip) => Boolean(clip.grade))).toEqual([true, true, false, false, true, false, false, false, false, false]);

  // The Cut editor: the color is with the other settings of the selected clip.
  await page.goto(`/#shows/${slug}/cut/e01`);
  await page.getByTestId("cut-clip").nth(2).click();
  await expect(page.getByTestId("cut-grade")).toHaveText("None");
  await page.getByTestId("cut-grade").click();
  await page.getByTestId("grade-look").filter({ hasText: "Cold dusk" }).click();
  await expect.poll(async () => (await filters(page, ".olf-cut")).filter(Boolean).length).toBeGreaterThan(0);
  await page.getByTestId("grade-use").click();
  await expect(page.getByTestId("cut-grade")).toContainText("warmth -45");
  await page.getByTestId("grade-undo").click();
  await expect(page.getByTestId("cut-grade")).toHaveText("None");
  expect((await clips(page, dir))[2].grade).toBeNull();
  expect(errors).toEqual([]);
});

/** Propose a color in a thread as an agent does. */
async function propose(page: Page, dir: string, thread: string, args: Record<string, unknown>, text = "Warmer, as late sun.") {
  const params = { name: "vinci.olf_grade", arguments: { path: dir, thread, propose: true, agent: "Cursor Agent", text, ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
}
const card = (page: Page) => page.getByTestId("proposal");
const use = (root: Page | Locator) => root.getByTestId("proposal-use");
const state = (root: Page | Locator) => root.getByTestId("proposal-state");
const WARM = { warmth: 40, contrast: 10 };
const V1 = `${SHOT}/v1`;
/** Wait until the card's button takes a press again (a double click is one press). */
const settle = (page: Page) => page.waitForTimeout(450);

test("a proposed color: preview, use, undo, another tab, stale, replaced (COREPRODUC-906)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await change(page, dir, 0, { grade: { warmth: 5 } });
  const thread = await ask(page, dir, V1);
  await propose(page, dir, thread, { take: V1, grade: WARM });
  const saves = writes(page);
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await chroma(page);
  await expect.poll(async () => (await filters(page))[0]).toBeTruthy(); // the picture can come before the cut and its color
  const [saved] = await filters(page);
  await expect(card(page)).toContainText("Color and light · Shot 01 · clip 1");
  await expect(page.getByTestId("proposal-change")).toHaveText("warmth +40, contrast +10 · before: warmth +5");
  await expect(state(page)).toHaveText("Not in the film yet");
  await page.screenshot({ path: path.join(shots, "proposal_open.png") });

  // Preview: the panel has the proposed values, Compare works, and nothing is saved. Cancel gives the focus back.
  await page.getByTestId("proposal-preview").click();
  await expect(page.getByTestId("grade-warmth")).toHaveValue("40");
  await expect(page.getByTestId("grade-warmth")).toBeFocused();
  const [warm] = await filters(page);
  expect(warm).not.toBe(saved);
  await page.keyboard.down("b");
  await expect.poll(() => filters(page)).toEqual([saved]);
  await page.keyboard.up("b");
  await expect(use(page)).not.toHaveClass(/\brun\b/); // the panel has the one primary button
  await page.screenshot({ path: path.join(shots, "proposal_preview.png") });
  await page.getByTestId("grade-cancel").click();
  await expect(page.getByTestId("proposal-preview")).toBeFocused();
  await expect(use(page)).toHaveClass(/\brun\b/);
  expect(saves()).toBe(0);

  // Use it: a double click is one save and no undo. The focus stays on the button.
  await use(page).dblclick();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(use(page)).toHaveText("Undo");
  await expect(use(page)).toBeFocused();
  await expect(page.getByTestId("proposal-preview")).toHaveCount(0);
  await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 now has warmth +40, contrast +10.");
  expect(saves()).toBe(1);
  expect((await clips(page, dir))[0].grade).toEqual(WARM);
  await expect.poll(() => filters(page)).toEqual([warm]);
  await page.screenshot({ path: path.join(shots, "proposal_in_film.png") });

  // Undo brings back the color from before, not none.
  await settle(page);
  await page.keyboard.press("Enter");
  await expect(state(page)).toHaveText("Not in the film yet");
  await expect(use(page)).toBeFocused();
  expect((await clips(page, dir))[0].grade).toEqual({ warmth: 5 });
  expect(saves()).toBe(2);

  // From the preview, the panel's Use it is the same save, and the line's Undo takes it back on the card too.
  await page.getByTestId("proposal-preview").click();
  await page.getByTestId("grade-use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  await page.getByTestId("grade-undo").click();
  await expect(state(page)).toHaveText("Not in the film yet");

  // Another tab uses it: the state and the picture follow with the next read of the threads.
  await change(page, dir, 0, { grade: WARM });
  await expect(state(page)).toHaveText("✓ In the film");
  await expect.poll(() => filters(page)).toEqual([warm]);

  // A third color: the proposal is over, but it can still be seen on the clip. The focus is not lost.
  await use(page).focus();
  await change(page, dir, 0, { grade: { saturation: -100 } });
  await expect(state(page)).toHaveText("The clip changed after this proposal");
  await expect(use(page)).toHaveCount(0);
  await expect(page.getByTestId("proposal-preview")).toBeFocused();
  await page.screenshot({ path: path.join(shots, "proposal_stale.png") });
  await page.getByTestId("proposal-preview").click();
  await expect.poll(() => filters(page)).toEqual([warm]);
  await page.getByTestId("grade-cancel").click();

  // A newer proposal for this clip: the old card is quiet, with no button.
  await propose(page, dir, thread, { take: V1, grade: { warmth: 20 } }, "Less, then.");
  await expect(card(page)).toHaveCount(2);
  await expect(state(card(page).first())).toHaveText("A newer proposal is in this thread");
  await expect(card(page).first().locator("button")).toHaveCount(0);
  await expect(use(card(page).last())).toHaveText("Use it");
  await page.screenshot({ path: path.join(shots, "proposal_replaced.png") });

  // The clip plays another take: nothing to preview and nothing to use.
  await page.request.post(`${API}/render`, { data: { path: dir, shot: SHOT, kind: "video" } }); // a $0 mock take
  await change(page, dir, 0, { take: `${SHOT}/v2` });
  await expect(state(card(page).last())).toHaveText("The clip changed after this proposal");
  await expect(card(page).last().locator("button")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a proposed color that is refused: a changed cut (409), then no connection; the proposal stays", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V1), { take: V1, grade: {}, episode: "e01", clip: 0 }).then(
    () => Promise.reject(new Error("a grade equal to the clip's own was proposed")),
    () => undefined, // the engine refuses it, so no card for it
  );
  await propose(page, dir, (await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json()).threads[0].id, { take: V1, grade: WARM });
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await expect(use(page)).toHaveAttribute("aria-disabled", "false");
  // The page does not hear of the other tab's change before the press.
  const old = await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json();
  await page.route("**/olf/threads?*", (route) => route.fulfill({ json: old }));
  await change(page, dir, 1, { out: 3 });
  await use(page).click();
  const error = page.getByTestId("proposal-error");
  await expect(error).toContainText("Not saved: The cut changed after you opened it");
  await expect(use(page)).toBeFocused();
  await expect(state(page)).toHaveText("Not in the film yet");
  await page.screenshot({ path: path.join(shots, "proposal_refused.png") });
  expect((await clips(page, dir))[0].grade).toBeNull();
  await page.unroute("**/olf/threads?*");
  await page.route("**/olf/cut", (route) => route.abort(), { times: 1 });
  await settle(page);
  await use(page).click();
  await expect(error).toHaveText("Not saved: Could not reach Vinci. Check your connection, then try again.");
  await settle(page);
  await use(page).click(); // the new cut is on screen: now it saves
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(error).toHaveText("");
  const now = await clips(page, dir);
  expect([now[0].grade, now[1].out]).toEqual([WARM, 3]);
  expect(errors.filter((line) => !/status of 409|ERR_FAILED/.test(line))).toEqual([]);
});

test("a proposed color for a clip that is not on screen: another shot, a helper's thread, the full cut", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const main = await ask(page, dir, V1, "Check the colors");
  const helper = await ask(page, dir, V1, "Look at clip 4");
  appendFileSync(path.join(dir, "threads", `${helper}.yaml`), `started_by: {thread: ${main}, agent: Cursor Agent}\n`);
  await propose(page, dir, helper, { episode: "e01", clip: 3, grade: { warmth: -30 } }, "Cooler, as the shot before it.");
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  // The closed row of the helper says that a color waits.
  await expect(page.getByTestId("helper")).toContainText("Color proposed");
  await page.getByTestId("helper-open").click();
  await expect(card(page)).toContainText("Shot 04 · clip 4");
  await page.screenshot({ path: path.join(shots, "proposal_helper.png") });
  // One press, with the clip not on screen.
  await use(page).click();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(page.getByTestId("helper")).not.toContainText("Color proposed");
  expect((await clips(page, dir))[3].grade).toEqual({ warmth: -30 });
  await settle(page);
  await use(page).click();
  await expect(state(page)).toHaveText("Not in the film yet");
  expect((await clips(page, dir))[3].grade).toBeNull();
  // Preview goes to that clip in the full cut, with the panel open and the focus in it.
  await page.getByTestId("proposal-preview").click();
  await expect(page).toHaveURL(/direct\/e01\/cut$/);
  await expect(page.getByTestId("grade-clip")).toHaveText("Shot 04 · clip 4 of 10");
  await expect(page.getByTestId("grade-warmth")).toHaveValue("-30");
  await expect(page.getByTestId("grade-warmth")).toBeFocused();
  await expect(page.getByTestId("grade-show")).toHaveCount(0); // the picture shows this clip
  await expect.poll(async () => (await filters(page))[0]).not.toBe("");
  // On the full cut the same card is there; Use it closes the preview of its clip.
  await page.getByTestId("helper-open").click();
  await page.getByTestId("cut-clip").nth(6).click();
  await page.getByTestId("proposal-preview").click();
  await expect(page.getByTestId("grade-show")).toHaveCount(0);
  await use(page).click();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(page.getByTestId("grade-panel")).toHaveCount(0);
  await expect(page.getByTestId("grade-said")).toContainText("Shot 04 now has warmth -30.");
  await page.screenshot({ path: path.join(shots, "proposal_full_cut.png") });
  expect(errors).toEqual([]);
});

test("a proposed color in another episode, and one for the second play of a take: Preview goes to that clip", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const file = path.join(dir, "episodes/e01/episode.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("  - { take: e01/s01/sh030/v2 }", `  - { take: ${V1}, in: 1, out: 3 }`));
  const thread = await ask(page, dir, V1);
  await propose(page, dir, thread, { episode: "e01", clip: 2, grade: WARM });
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await expect(card(page)).toContainText("Shot 01 · clip 3");
  await page.getByTestId("proposal-preview").click();
  await expect(page).toHaveURL(/direct\/e01\/cut$/);
  await expect(page.getByTestId("grade-clip")).toHaveText("Shot 01 · clip 3 of 10");
  await expect(page.getByTestId("grade-show")).toHaveCount(0);
  await use(page).click();
  await expect(state(page)).toHaveText("✓ In the film");
  expect((await clips(page, dir)).map((clip) => clip.grade).slice(0, 3)).toEqual([null, null, WARM]);

  // Episode 2 plays the same take: the card names the episode, and only Preview is there.
  mkdirSync(path.join(dir, "episodes/e02"), { recursive: true });
  writeFileSync(path.join(dir, "episodes/e02/episode.yaml"), `id: e02\ntitle: Later\nscenes: []\ncut:\n  - { take: ${V1} }\n`);
  await propose(page, dir, thread, { episode: "e02", clip: 0, grade: { warmth: 70 } }, "And in the next episode.");
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await page.reload();
  const other = card(page).last();
  await expect(other).toContainText("E02");
  await expect(use(other)).toHaveCount(0);
  await other.getByTestId("proposal-preview").click();
  await expect(page).toHaveURL(/direct\/e02\/cut$/);
  await expect(page.getByTestId("grade-warmth")).toHaveValue("70");
  await expect(page.getByTestId("grade-warmth")).toBeFocused();

  // That cut can load late: words typed in the search of Activity stay there when the panel comes (COREPRODUC-973).
  let load = () => {};
  const late = new Promise<void>((done) => (load = done));
  await page.route(/\/olf\/cut\?.*episode=e02/, async (route) => (await late, route.continue()));
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await page.reload();
  await page.getByTestId("activity-button").click();
  await other.getByTestId("proposal-preview").click();
  await expect(page).toHaveURL(/direct\/e02\/cut$/);
  await page.getByTestId("activity-find").click();
  await page.keyboard.type("lamp br");
  load();
  await expect(page.getByTestId("grade-warmth")).toHaveValue("70");
  await page.keyboard.type("ight, not dark", { delay: 30 });
  await expect(page.getByTestId("activity-search")).toHaveValue("lamp bright, not dark");
  expect(errors).toEqual([]);
});

test("a proposed color in a read-only sample: preview only, and a copy is offered", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V1), { take: V1, grade: WARM });
  const saves = writes(page);
  await page.route("**/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await expect(page.getByTestId("proposal-copy")).toHaveText("Make a copy to use it");
  await expect(use(page)).toHaveCount(0);
  await page.getByTestId("proposal-preview").click();
  await expect(page.getByTestId("grade-copy")).toBeVisible();
  await expect.poll(async () => (await filters(page))[0]).not.toBe("");
  await page.screenshot({ path: path.join(shots, "proposal_read_only.png") });
  expect(saves()).toBe(0);
  expect(errors).toEqual([]);
});

test("from the note to the film: the person's agent looks, proposes, and the director uses it", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await page.goto(`/#shows/${slug}/direct/${SHOT}`);
  await chroma(page);
  await page.getByTestId("agent-menu").click();
  await page.locator('[data-testid="agent-option"][data-agent="cursor_agent"]').click();
  await citeFrom(page);
  await page.keyboard.type("Make this feel like a warm evening");
  await page.getByTestId("composer-send").click();
  await expect(card(page)).toContainText("Shot 01 · clip 1");
  await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent answered in");
  await use(page).click();
  await expect(state(page)).toHaveText("✓ In the film");
  expect((await clips(page, dir))[0].grade).toEqual({ warmth: 45, brightness: -12, contrast: 10 });
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a sheet under the picture, with touch targets of 44 px", async ({ page, browserName }) => {
    test.setTimeout(180_000);
    const { dir, slug, errors } = await lampOil(page);
    await page.goto(`/#shows/${slug}/direct/${SHOT}`);
    await chroma(page);
    await openPanel(page, true);
    await page.getByTestId("grade-look").filter({ hasText: "Golden hour" }).tap();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      const sheet = (await page.getByTestId("grade-panel").boundingBox())!;
      expect(sheet.x >= 0 && sheet.x + sheet.width <= width && sheet.y + sheet.height <= 844).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      for (const control of await page.getByTestId("grade-panel").locator("button, input").all()) {
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    // The picture is over the sheet, so a change is seen.
    const [pic, sheet] = [(await page.getByTestId("player-picture").boundingBox())!, (await page.getByTestId("grade-panel").boundingBox())!];
    expect(pic.y + pic.height).toBeLessThanOrEqual(sheet.y);
    // A held finger compares.
    const [warm] = await filters(page);
    if (browserName === "chromium") { // CDP: the one way to hold a finger in Playwright
      const hold = (await page.getByTestId("grade-compare").boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: hold.x + hold.width / 2, y: hold.y + hold.height / 2 }] });
      await expect.poll(() => filters(page)).toEqual([""]);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect.poll(() => filters(page)).toEqual([warm]);
    }
    await page.getByTestId("grade-use").tap();
    await expect(page.getByTestId("grade-said")).toContainText("Shot 01 now has warmth +45");
    const undo = (await page.getByTestId("grade-undo").boundingBox())!;
    expect(undo.height).toBeGreaterThanOrEqual(44);
    await page.getByTestId("grade-undo").tap();
    await expect(page.getByTestId("grade-said")).toHaveText("Shot 01 is back to its own color.");
    expect((await clips(page, dir))[0].grade).toBeNull();
    expect(errors).toEqual([]);
  });

  test("a proposed color: 44 px targets, the picture over the sheet, no sideways scroll, dark and light (COREPRODUC-906)", async ({ page }) => {
    test.setTimeout(180_000);
    const { dir, slug, errors } = await lampOil(page);
    await propose(page, dir, await ask(page, dir, V1), { take: V1, grade: WARM });
    await page.goto(`/#shows/${slug}/direct/${SHOT}`);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const control of await card(page).locator("button").all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ["paper", "graphite"]) {
      await page.evaluate((name) => (name === "graphite" ? (document.documentElement.dataset.theme = name) : delete document.documentElement.dataset.theme), theme);
      await page.waitForTimeout(400); // the buttons fade to the new theme
      await card(page).scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, `proposal_phone_${theme}.png`) });
    }
    await page.getByTestId("proposal-preview").tap();
    await expect(page.getByTestId("grade-panel")).toBeInViewport();
    const [pic, sheet] = [(await page.getByTestId("player-picture").boundingBox())!, (await page.getByTestId("grade-panel").boundingBox())!];
    expect(pic.y >= 0 && pic.y + pic.height <= sheet.y).toBe(true);
    await page.screenshot({ path: path.join(shots, "proposal_phone_preview.png") });
    await page.getByTestId("grade-cancel").tap();
    await closeViewer(page);
    await use(page).tap();
    await expect(state(page)).toHaveText("✓ In the film");
    expect((await clips(page, dir))[0].grade).toEqual(WARM);
    expect(errors).toEqual([]);
  });
});
