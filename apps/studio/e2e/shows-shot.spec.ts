import { type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, clips, lampOil, showKey, shots } from "./lamp-oil";
import { approveTake, closeViewer, openStage, openViewer, pageMenu } from "./cite";
import { pageErrors } from "./page-errors";

/**
 * The shot page in place of the old shot editor (COREPRODUC-1012): the plan of a shot with no picture, the one next render
 * with its price, a note before the first picture, the next keyframe, video or voice that an agent proposes, a new length
 * and new words, stale takes, Reject, and the 3D stage at its own address. A website keeps the old editor:
 * shows-page.spec.ts and shot-direction.spec.ts have its tests. Each render is a $0 mock take, and the agent is the fake
 * one of e2e/fake-cli, or a call to `/mcp`.
 */

// An open page asks for its show again and again: a route that answers after the end of a test would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const SHOT = "e02/s03/sh014"; // Mira, with one line
const SCENE = "episodes/e02/scenes/s03.yaml";

/** Open the Studio with a fresh Tidewatch: three shots, no take. */
async function tide(page: Page): Promise<{ dir: string; slug: string; errors: string[] }> {
  const errors = pageErrors(page);
  await page.addInitScript(() => {
    for (const key of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(key, "done");
    if (!localStorage.getItem("vinci-shows-activity-open-v2")) localStorage.setItem("vinci-shows-activity-open-v2", "0");
  });
  await page.goto("/");
  await expect(page).toHaveURL(/[?&]project=/); // the boot is done: it writes the URL
  const dir = String((await (await page.request.post(`${API}/sample`)).json()).path);
  rmSync(dir, { recursive: true, force: true });
  cpSync(TIDEWATCH, dir, { recursive: true });
  return { dir, slug: `tidewatch-${showKey(dir)}`, errors };
}
const project = async (page: Page, dir: string) => (await page.request.get(`${API}/project`, { params: { path: dir } })).json();
/** Write to the show as another client does (an agent, a second window). */
async function write(page: Page, method: "post" | "patch", route: string, data: Record<string, unknown>) {
  const res = await page.request[method](`${API}${route}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}
/** A take of the shot, approved and chosen when `approved`. */
async function made(page: Page, dir: string, kind: "keyframe" | "video", name: string, approved = true) {
  await write(page, "post", "/render", { path: dir, shot: SHOT, kind });
  if (!approved) return;
  await write(page, "patch", "/select", { path: dir, shot: SHOT, choices: { [kind]: name } });
  await write(page, "patch", "/take", { path: dir, take: `${SHOT}/${name}`, status: "approved" });
}
const to = async (page: Page, slug: string, rest = SHOT) => {
  await page.goto(`/#shows/${slug}/direct/${rest}`);
  await expect(page.getByTestId("direct-page")).toBeVisible();
};
const place = (page: Page) => page.evaluate(() => decodeURIComponent(location.hash).split("/").slice(2).join("/"));
const take = (page: Page, name: string) => page.locator(`[data-testid="direct-take"][data-take="${SHOT}/${name}"]`);
const step = (page: Page) => page.getByTestId("next-step");
const state = (page: Page) => page.getByTestId("direct-shot-state");
const card = (page: Page) => page.getByTestId("proposal");
const button = (page: Page, name: string) => page.getByTestId(`proposal-${name}`);
/** Wait until a price takes a press (a double click spends nothing). */
const settle = (page: Page) => page.waitForTimeout(450);
/** See the price of a proposed take, and render it for that price. */
async function pay(page: Page, root = card(page)) {
  await root.getByTestId("proposal-price").click();
  await expect(root.getByTestId("proposal-render")).toHaveText("Render for $0");
  await settle(page);
  await root.getByTestId("proposal-render").click();
}
const file = (dir: string) => readFileSync(path.join(dir, SCENE), "utf8");
/**
 * A price for each render, on the page only: the models of the demo are free. As the engine does, it refuses a render that
 * was confirmed at a lower price. Returns what the confirmed renders asked for.
 */
async function priced(page: Page, total: number | (() => number)) {
  const sent: Record<string, unknown>[] = [];
  const price = () => (typeof total === "number" ? total : total());
  await page.route("**/vinci-api/olf/render", async (route) => {
    const body = route.request().postDataJSON();
    if (!body.dry_run && (body.max_total || 0) < price()) {
      return route.fulfill({ status: 400, json: { detail: `the price changed: this render costs $${price()}, more than the $${body.max_total} you confirmed. Check the price again` } });
    }
    if (!body.dry_run) return sent.push(body), route.continue();
    const res = await route.fetch();
    const plan = await res.json();
    await route.fulfill({ response: res, json: { ...plan, total: price(), plan: plan.plan.map((row: object) => ({ ...row, amount: price() })) } });
  });
  return sent;
}
/** Propose a take in a thread as an agent does; `note`: the thread to use, else a new one about the shot. */
async function propose(page: Page, dir: string, args: Record<string, unknown>, text = "Here it is.", note = ""): Promise<string> {
  const thread = note || String((await write(page, "post", "/threads", { path: dir, text: "Go on", shot: args.shot || SHOT, cites: [] })).thread);
  const params = { name: "vinci.olf_retake", arguments: { path: dir, thread, propose: true, agent: "Cursor Agent", text, ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
  return thread;
}

test("a shot with no take shows its plan and draws, approves, renders and approves on one page, by mouse and by keyboard", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await tide(page);
  const sent = await priced(page, 0.04);
  await page.goto(`/#shows/${slug}/shot/${SHOT}`); // the old address of the editor
  await expect.poll(() => place(page)).toBe(`direct/${SHOT}`);
  // The plan, dimmed, with its label and in the font of the page. No timeline, and one next step.
  const plan = page.getByTestId("shot-plan");
  await expect(plan).toContainText("Plan of the shot · no picture yet");
  await expect(plan.getByTestId("pill")).toHaveCount(1);
  expect(await plan.locator("svg text, .olf-plan-tag").first().evaluate((el) => getComputedStyle(el).fontFamily)).not.toMatch(/mono/i);
  await expect(page.getByTestId("cut-track")).toHaveCount(0);
  await expect(state(page)).toHaveText("No takes");
  await expect(page.getByText("Say what you want to see, or draw the first keyframe.")).toBeVisible();
  await expect(page.getByTestId("next-price")).toHaveText("$0.04");
  const draw = page.getByTestId("render-keyframe");
  await expect(draw).toHaveText("Draw keyframe");
  await page.screenshot({ path: path.join(shots, "shot_no_take.png") });

  // A paid step opens its price, in the same place. Cancel and Escape take it back, and the focus stays there.
  const box = page.getByTestId("next-box");
  const spend = button(page, "render");
  await draw.press("Enter");
  await expect(box).toContainText("Keyframe");
  await expect(box.getByTestId("take-price")).toBeFocused(); // never the button that spends
  await expect(spend).toHaveText("Render for $0.04");
  await page.screenshot({ path: path.join(shots, "shot_money_question.png") });
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(draw).toBeFocused();
  expect(await place(page)).toBe(`direct/${SHOT}`);
  await draw.click();
  await page.getByTestId("next-cancel").click();
  await expect(box).toHaveCount(0);
  expect(sent).toEqual([]);
  await draw.press("Enter");
  await settle(page);
  await spend.click();
  await expect(plan).toHaveCount(0, { timeout: 60_000 });
  expect(sent).toMatchObject([{ shot: SHOT, kind: "keyframe" }]);
  await expect(state(page)).toHaveText("Unapproved take");
  await expect(step(page)).toHaveCount(0); // the keyframe waits for the director: nothing else is next

  // Enter on the picture approves it, and the next step is the video.
  await page.getByTestId("player-picture").focus();
  await page.waitForTimeout(700); // an Enter right after the page opened decides nothing
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf1");
  await expect(page.getByTestId("render-video")).toHaveText("Render video");
  await page.getByTestId("render-video").click();
  await settle(page);
  await spend.click();
  await expect(page.locator('.olf-player video[src*="v1.mp4"]').first()).toBeVisible({ timeout: 60_000 }); // the new take is on screen
  await expect(step(page)).toHaveCount(0);
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  await expect(step(page)).toHaveCount(0); // an approved video: the page is as it was before
  const now = await project(page, dir);
  expect(now.shots[SHOT].select).toEqual({ keyframe: "kf1", video: "v1" });
  expect(errors).toEqual([]);
});

test("two presses on a render with a price spend nothing, and a render that does not happen asks again with the reason", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await tide(page);
  let total = 0.04;
  const sent = await priced(page, () => total);
  const [box, spend, cancel, price] = [page.getByTestId("next-box"), button(page, "render"), page.getByTestId("next-cancel"), page.getByTestId("next-price")];
  // Bug fixed before a release (first occurrence, found in a review): Render for $0.04 comes in the place of the button that
  // opens the question, so the second press paid.
  for (const kind of ["keyframe", "video"] as const) {
    if (kind === "video") await made(page, dir, "keyframe", "kf1");
    await to(page, slug);
    await page.reload();
    const start = page.getByTestId(`render-${kind}`);
    await expect(price).toHaveText("$0.04");
    const place = (await start.boundingBox())!;
    const press = () => page.mouse.click(place.x + place.width - 12, place.y + place.height / 2);
    for (const wait of [0, 120, 250]) {
      await press();
      await page.waitForTimeout(wait);
      await press();
      await expect(spend).toHaveText("Render for $0.04");
      await cancel.click();
      await expect(box).toHaveCount(0);
    }
    await start.dblclick();
    await expect(spend).toHaveText("Render for $0.04");
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
  }

  // A higher price renders nothing: the question stays, with the new price.
  total = 0.12;
  await settle(page);
  await spend.click();
  await expect(box).toContainText("The price went up from $0.04 to $0.12. Nothing was rendered.");
  await expect(spend).toHaveText("Render for $0.12");
  expect(sent).toEqual([]);
  await expect(page.locator(".shows-notices")).not.toContainText("price"); // said once
  await page.screenshot({ path: path.join(shots, "shot_price_up.png") });
  // It is there again after a visit to another shot, until the director takes it back.
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e02/s03/sh015");
  await expect(box).toHaveCount(0);
  await page.getByTestId("direct-prev").click();
  await expect(box).toContainText("The price went up from $0.04 to $0.12.");
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  await expect(price).toHaveText("$0.12");
  await page.getByTestId("direct-next").click();
  await page.getByTestId("direct-prev").click();
  await expect(price).toHaveText("$0.12");
  await expect(box).toHaveCount(0);

  // A provider that fails says so in the same place, and the next press pays once.
  await page.route("**/vinci-api/olf/render", (route) => (route.request().postDataJSON().dry_run ? route.fallback() : route.fulfill({ status: 400, json: { detail: "run 1a2b3c is failed: the provider is down" } })));
  await page.getByTestId("render-video").click();
  await settle(page);
  await spend.click();
  await expect(box).toContainText("The render failed: the provider is down");
  await page.screenshot({ path: path.join(shots, "shot_render_failed.png") });
  await page.unroute("**/vinci-api/olf/render");
  await priced(page, 0.12).then((again) => sent.push(...again));
  await settle(page);
  await spend.dblclick();
  await expect(take(page, "v1").or(page.locator('.olf-player video[src*="v1.mp4"]')).first()).toBeVisible({ timeout: 60_000 });
  await expect(box).toHaveCount(0);
  expect((await project(page, dir)).shots[SHOT].takes.filter((one: string) => /\/v/.test(one))).toEqual([`${SHOT}/v1`]);
  expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
});

test("a slow computer gets to the second of two quick presses late: it pays nothing and approves nothing", async ({ page }) => {
  // Bug fixed (first occurrence, found by a run of the tests in WebKit on a busy computer, 0 reports): the guards took the
  // time when the page got to a press, not the time of the press. The second one was then a new press: it approved the take.
  const { dir, slug, errors } = await tide(page);
  const { keyboard, mouse } = page;
  /** Two quick presses, and the page is busy for 0.7 s from the moment when `box` has the focus, after the first one. */
  const twice = async (box: string, press: () => Promise<void>[]) => {
    await page.evaluate((box) => {
      const busy = (event: FocusEvent) => {
        if (!(event.target as Element).closest(box)) return;
        document.removeEventListener("focusin", busy);
        for (const end = performance.now() + 700; performance.now() < end; );
      };
      document.addEventListener("focusin", busy);
    }, box);
    await Promise.all([...press(), ...press()]); // all of them are on their way before the page is busy
    await page.waitForTimeout(300);
  };
  const sent = await priced(page, 0.04);
  await to(page, slug);
  await expect(page.getByTestId("next-price")).toHaveText("$0.04");
  const draw = (await page.getByTestId("render-keyframe").boundingBox())!;
  await mouse.move(draw.x + draw.width - 12, draw.y + draw.height / 2);
  await twice('[data-testid="take-price"]', () => [mouse.down(), mouse.up()]);
  await expect(button(page, "render")).toHaveText("Render for $0.04");
  expect(sent).toEqual([]);

  // Enter twice on the card of a shot opens the shot, and its take waits for a decision.
  await made(page, dir, "keyframe", "kf1", false);
  await to(page, slug, "e02");
  const shot = page.locator(`[data-testid="direct-card"][data-shot="${SHOT}"]`);
  await expect(shot.getByTestId("direct-state")).toHaveText("Unapproved take");
  await shot.focus();
  await twice("[data-viewer]", () => [keyboard.down("Enter"), keyboard.up("Enter")]);
  await expect(state(page)).toHaveText("Unapproved take");
  // The next press is a decision.
  await keyboard.press("Enter");
  await expect(state(page)).toHaveText("Approved");
  expect(errors).toEqual([]);
});

test("the reason of a failed render goes away with the take of another window; when nobody knows, there is no price", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await priced(page, 0.04);
  let answer = { status: 400, json: { detail: "run 1a2b3c is failed: the provider is down" } }; // the engine's words: test_a_render_that_the_provider_ends_says_why
  await page.route("**/vinci-api/olf/render", (route) => (route.request().postDataJSON().dry_run ? route.fallback() : route.fulfill(answer)));
  await to(page, slug);
  const [box, draw] = [page.getByTestId("next-box"), page.getByTestId("render-keyframe")];
  const press = async () => {
    await expect(page.getByTestId("next-price")).toHaveText("$0.04");
    await draw.click();
    await settle(page);
    await button(page, "render").click();
  };
  await press();
  await expect(box).toContainText("The render failed: the provider is down");
  await made(page, dir, "keyframe", "kf1", false); // in another window
  await expect(state(page)).toHaveText("Unapproved take");
  await expect(step(page)).toHaveCount(0);
  await write(page, "patch", "/take", { path: dir, take: `${SHOT}/kf1`, status: "rejected" });
  // Bug fixed before a release (found in a review): the question opened by itself, with the old reason.
  await expect(draw).toHaveText("Draw keyframe");
  await expect(page.getByTestId("next-price")).toHaveText("$0.04");
  await expect(box).toHaveCount(0);

  answer = { status: 502, json: { detail: "run 1a2b3c is failed: wavespeed did not answer. It can still have started this job and charge for it: check your history there before you try again." } };
  await press();
  await expect(page.getByTestId("shows-notice")).toContainText("The render failed: wavespeed did not answer. It can still have started this job");
  await expect(box).toHaveCount(0);
  await page.route("**/vinci-api/olf/render", (route) => (route.request().postDataJSON().dry_run ? route.fallback() : route.abort()));
  await press();
  await expect(page.getByTestId("shows-notice")).toHaveText("Could not reach Vinci. Check your connection, then try again.");
  await expect(box).toHaveCount(0);
  expect(errors.filter((line) => !/status of (400|502)|Failed to load resource/.test(line))).toEqual([]);
});

test("a page says that a render runs, also one of another window, and offers nothing to pay until it is over", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await priced(page, 0.04);
  let running = true; // a render that this page did not start, or forgot with a reload
  let away = 0; // loads of the show that fail
  for (const url of ["project", "threads"]) {
    await page.route(`**/vinci-api/olf/${url}?*`, async (route) => {
      if (url === "project" && away) return void ((away -= 1), await route.fulfill({ status: 503, json: { detail: "Vinci does not answer." } }));
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), renders: running ? [{ shot: SHOT, kind: "keyframe" }] : [] } });
    });
  }
  await to(page, slug);
  const draw = page.getByTestId("render-keyframe");
  await expect(draw).toHaveText("Rendering…");
  await expect(draw).toHaveAttribute("aria-disabled", "true");
  await draw.click({ force: true });
  await expect(page.getByTestId("next-box")).toHaveCount(0);
  await expect(page.getByTestId("next-price")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "shot_renders_after_reload.png") });
  // It failed, and so do the next two loads of the show. Bug fixed before a release (found in a review): the page did not
  // ask again, so it said Rendering… until a reload.
  away = 2;
  running = false;
  await expect(draw).toHaveText("Draw keyframe", { timeout: 20_000 });
  expect(away).toBe(0);
  await expect(page.getByTestId("next-price")).toHaveText("$0.04");
  // Another window starts one: the page that is open says so.
  running = true;
  await expect(draw).toHaveText("Rendering…");
  await expect(page.getByTestId("next-price")).toHaveCount(0);
  await made(page, dir, "keyframe", "kf1", false);
  running = false;
  await expect(state(page)).toHaveText("Unapproved take");
  await expect(step(page)).toHaveCount(0);
  expect(errors.filter((line) => !/status of 503/.test(line))).toEqual([]);
});

test("a show that takes longer to load than the pause between two reads still shows the end of a render", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  let running = true; // a render of another window
  let wait = 0;
  let loads = 0;
  for (const url of ["project", "threads"]) {
    await page.route(`**/vinci-api/olf/${url}?*`, async (route) => {
      const res = await route.fetch();
      const json = { ...(await res.json()), renders: running ? [{ shot: SHOT, kind: "keyframe" }] : [] };
      if (url === "project" && wait) (loads += 1), await page.waitForTimeout(wait);
      await route.fulfill({ response: res, json });
    });
  }
  await to(page, slug);
  await expect(page.getByTestId("render-keyframe")).toHaveText("Rendering…");
  wait = 4000; // the page asks every 3 s if something changed
  await made(page, dir, "keyframe", "kf1", false);
  running = false;
  await expect(state(page)).toHaveText("Unapproved take", { timeout: 20_000 });
  await expect(step(page)).toHaveCount(0);
  const done = loads;
  await page.waitForTimeout(3500); // the page is up to date: no more loads
  expect(loads).toBe(done);
  expect(errors).toEqual([]);
});

test("the question about money stays open while an agent changes another shot", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const sent = await priced(page, 0.04);
  await to(page, slug);
  const [box, spend] = [page.getByTestId("next-box"), button(page, "render")];
  await expect(page.getByTestId("next-price")).toHaveText("$0.04");
  await page.getByTestId("render-keyframe").click();
  await expect(spend).toHaveText("Render for $0.04");
  await expect(page.getByTestId("take-price")).toBeFocused();
  const again = page.waitForResponse((res) => new URL(res.url()).pathname === "/vinci-api/olf/render"); // the price is asked for again
  await write(page, "patch", "/shot", { path: dir, shot: "e02/s03/sh015", fields: { description: "The sea hits the rocks." } });
  await again;
  await expect(spend).toHaveText("Render for $0.04");
  await expect(box).toBeVisible();
  await expect(page.getByTestId("take-price")).toBeFocused();
  await settle(page);
  await spend.click();
  await expect(state(page)).toHaveText("Unapproved take", { timeout: 60_000 });
  expect(sent).toHaveLength(1);
  await expect(box).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an agent's proposal in a folded note: the control row has the way to its card", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await propose(page, dir, { shot: SHOT, kind: "keyframe" });
  await write(page, "post", "/threads", { path: dir, text: "And the sea is louder", shot: SHOT, cites: [] }); // with two notes, none is open by itself
  await to(page, slug);
  const offer = page.getByTestId("next-offer");
  await expect(offer).toContainText("An agent proposes the next keyframe.");
  await expect(step(page)).toHaveCount(0); // one price on the page
  await expect(card(page)).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "shot_offer_folded.png") });
  await page.getByTestId("next-card").click();
  await expect(card(page)).toBeInViewport();
  await expect(card(page)).toContainText("New keyframe");
  await pay(page);
  await expect(button(page, "show")).toHaveText("Show kf1", { timeout: 60_000 });
  await expect(offer).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("the control row says why the next render cannot start, and the way out", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await page.route("**/vinci-api/olf/render", (route) => route.fulfill({ status: 400, json: { detail: "no connected model can do keyframe: add a provider key" } }), { times: 1 });
  await to(page, slug);
  await expect(page.getByTestId("plan-error")).toContainText("No connected model");
  await expect(page.getByTestId("render-keyframe")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "shot_no_key.png") });
  await page.getByTestId("next-way").click();
  await expect(page).toHaveURL(/#keys/);

  // A video that follows a reference video, which only the stage records.
  await made(page, dir, "keyframe", "kf1");
  await write(page, "patch", "/shot", { path: dir, shot: SHOT, fields: { render: "reference" } });
  await page.route("**/vinci-api/olf/render", (route) => route.fulfill({ status: 503, json: { detail: "Vinci does not answer." } }), { times: 1 });
  await to(page, slug);
  await expect(page.getByTestId("plan-error")).toHaveText("Vinci does not answer."); // another reason has its own words
  await page.reload();
  await expect(page.getByTestId("plan-error")).toHaveText("Record the camera move of this shot first.");
  await expect(page.getByTestId("next-way")).toHaveText("Stage in 3D");
  await page.screenshot({ path: path.join(shots, "shot_video_waits.png") });
  await page.getByTestId("next-way").click();
  await expect(page.getByTestId("shot-stage")).toBeVisible();
  expect(errors.filter((line) => !/status of (400|503)/.test(line))).toEqual([]);
});

test("a note before the first picture belongs to its shot: the agent answers, and Activity opens the shot", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await to(page, slug);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("agent-option").filter({ hasText: "Cursor" }).click();
  await page.getByTestId("composer-text").fill("Make the lamp room colder than the sea");
  await page.getByTestId("composer-send").click();
  const thread = page.getByTestId("thread");
  await expect(thread).toHaveCount(1);
  await expect(thread.getByTestId("thread-message")).toHaveCount(2, { timeout: 30_000 }); // the note and the answer
  await page.screenshot({ path: path.join(shots, "shot_first_note.png") });
  const { threads } = await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json();
  expect(threads[0]).toMatchObject({ shot: SHOT, messages: [{ cites: [] }, {}] });
  // The note is not on another shot, and the row in Activity names the shot and opens it.
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e02/s03/sh015");
  await expect(thread).toHaveCount(0);
  await page.getByTestId("direct-back").click();
  await page.getByTestId("activity-button").click();
  const row = page.getByTestId("activity-row").filter({ hasText: "colder than the sea" });
  await expect(row).toContainText("Shot 01");
  await row.click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", SHOT);
  await expect(page.locator('[data-testid="threads"][data-thread]')).toContainText("Make the lamp room colder than the sea"); // its talk, beside the shot
  await page.screenshot({ path: path.join(shots, "shot_first_note_activity.png") });
  expect(errors).toEqual([]);
});

test("from no picture to a video: a proposed keyframe waits for its press, a video that costs nothing starts by itself, and the director approves both", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await tide(page);
  await to(page, slug);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("agent-option").filter({ hasText: "Cursor" }).click();
  const say = async (words: string) => {
    await page.getByTestId("composer-text").fill(words);
    await page.getByTestId("composer-send").click();
  };
  // Proposed over MCP, with no turn of an agent of this Studio: nobody starts it, also at $0.
  const thread = await propose(page, dir, { shot: SHOT, kind: "keyframe" });
  await expect(card(page)).toContainText("New keyframe", { timeout: 30_000 });
  await expect(card(page)).toContainText("The shot as it is written.");
  await expect(card(page)).toContainText("Not rendered yet");
  expect(Object.keys((await project(page, dir)).takes)).toEqual([]); // no tool renders
  // One price on the page: the card has it, so the shot's own button is away. A settled thread offers nothing.
  await expect(step(page)).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "shot_proposed.png") });
  await write(page, "patch", "/threads", { path: dir, thread, settled: true });
  await expect(page.getByTestId("render-keyframe")).toBeVisible();
  await write(page, "patch", "/threads", { path: dir, thread, settled: false });
  await expect(step(page)).toHaveCount(0);
  await pay(page);
  await expect(button(page, "show")).toHaveText("Show kf1", { timeout: 60_000 });
  await button(page, "show").click();
  await expect(page.getByTestId("shot-plan")).toHaveCount(0);
  await expect(state(page)).toHaveText("Unapproved take");
  await expect(page.getByTestId("player-picture")).toBeFocused(); // Enter approves it, but not a second press of Show
  await page.keyboard.press("Enter");
  await page.waitForTimeout(700);
  await expect(state(page)).toHaveText("Unapproved take");
  await page.keyboard.press("Enter");
  await expect(card(page)).toContainText("✓ kf1 is approved");
  await page.screenshot({ path: path.join(shots, "shot_proposed_approved.png") });
  // It stays on the page of its shot. Bug fixed before a release (first occurrence, found by hand): each shot that the
  // director opened next showed this picture too, and Approve was about it.
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("shot-plan")).toBeVisible();
  await expect(state(page)).toHaveText("No takes");
  await page.getByTestId("direct-prev").click();
  await expect(state(page)).toHaveText("Approved");

  // The next note cites the picture on screen, in a thread of its own. The card of the keyframe stays as it is. The take of
  // the agent costs nothing here, so it starts with no press (COREPRODUC-1069).
  await say("Animate it");
  await expect(card(page)).toHaveCount(2, { timeout: 30_000 });
  const video = card(page).first(); // the newest thread is the first one
  await expect(video).toContainText("New video");
  await video.getByTestId("proposal-show").click({ timeout: 60_000 });
  await expect(page.locator('.olf-player video[src*="v1.mp4"]').first()).toBeVisible();
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  await expect(step(page)).toHaveCount(0);
  expect((await project(page, dir)).shots[SHOT].select).toEqual({ keyframe: "kf1", video: "v1" });
  // After the 3D stage the page shows the approved video again, not the still that a card put there.
  await card(page).nth(1).getByTestId("proposal-show").click();
  await expect(take(page, "kf1")).toHaveAttribute("aria-selected", "true");
  await pageMenu(page, "direct-stage");
  await expect(page.getByTestId("shot-stage")).toBeVisible();
  await page.goBack();
  await expect(page.locator('.olf-player video[src*="v1.mp4"]').first()).toBeVisible();
  await expect(take(page, "kf1")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a voice that an agent proposes: hear it, reject it, approve the next one, and render it again when its words change", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await tide(page);
  await made(page, dir, "keyframe", "kf1");
  await made(page, dir, "video", "v1");
  await to(page, slug);
  await expect(step(page)).toHaveCount(0); // the engine has no step for a first voice: only an agent proposes one
  const thread = await propose(page, dir, { shot: SHOT, kind: "voice" });
  await expect(card(page)).toContainText("New voice");
  await pay(page);
  const line = page.getByTestId("voice-line");
  await expect(line).toContainText("New voice a1", { timeout: 60_000 });
  await expect(line).toContainText("You kept the key?");
  // One sound at a time: the voice below the picture, the same one in its card, and the film. (A mock voice is short, so
  // each one plays at a tenth of its speed.)
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this instanceof HTMLAudioElement) this.playbackRate = 0.1;
      return play.call(this);
    };
  });
  const [below, inCard, viewer] = [line.getByTestId("voice-play"), card(page).first().getByTestId("voice-play"), page.getByTestId("cut-play")];
  await expect(inCard).toHaveText("Play a1");
  await expect(button(page, "go")).toHaveCount(0); // it is the page where the director decides
  await below.click();
  await expect(below).toHaveAccessibleName("Pause a1");
  await page.screenshot({ path: path.join(shots, "shot_voice.png") });
  await inCard.click();
  await expect(inCard).toHaveText("Pause a1");
  await expect(below).toHaveAccessibleName("Play a1");
  await viewer.click();
  await expect(viewer).toHaveAccessibleName("Pause");
  await expect(inCard).toHaveText("Play a1");
  await below.click();
  await expect(below).toHaveAccessibleName("Pause a1");
  await expect(viewer).toHaveAccessibleName("Play");
  await line.getByTestId("voice-reject").click();
  await expect(line).toHaveCount(0);
  await expect(card(page)).toContainText("a1 is rejected");
  await inCard.click(); // it can be heard after the decision too
  await expect(inCard).toHaveText("Pause a1");
  // A rejection that was a mistake.
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-voice-back")).toHaveText("Take back the rejection of a1");
  await page.getByTestId("direct-voice-back").click();
  await expect(line).toContainText("New voice a1");
  await expect(card(page)).toContainText("a1 is ready");
  await below.click();
  await expect(below).toHaveAccessibleName("Pause a1");

  // Other words, and their voice: approved, the film hears it.
  await propose(page, dir, { shot: SHOT, kind: "voice", changes: { dialogue: [{ speaker: "char/mira", line: "You kept it?" }] } }, "Shorter.", thread);
  await expect(card(page)).toHaveCount(2);
  await expect(card(page).last()).toContainText("You kept it?");
  expect(file(dir)).toContain("line: \"You kept the key?\""); // the show has the old words until the take is there
  await pay(page, card(page).last());
  await expect(line).toContainText("“You kept it?”", { timeout: 60_000 });
  // Bug fixed before a release (first occurrence, found in a review): the new voice in the place of one that played said Pause.
  await expect(below).toHaveAccessibleName("Play a2");
  await line.getByTestId("voice-approve").click();
  await expect(line).toHaveCount(0);
  const now = await project(page, dir);
  expect([now.takes[`${SHOT}/a1`].status, now.takes[`${SHOT}/a2`].status, now.shots[SHOT].select.audio]).toEqual(["draft", "approved", "a2"]);
  // On the page of the note, the card plays it too.
  await expect(card(page).last()).toContainText("✓ a2 is approved");
  expect(file(dir)).toContain("You kept it?");
  await expect(step(page)).toHaveCount(0); // the picture is the same: no Render again for the video (COREPRODUC-1052)

  // The words change again: the video and the voice are stale. The director keeps the video, and the next step is the voice.
  await write(page, "patch", "/shot/direction", { path: dir, shot: SHOT, dialogue: [{ speaker: "char/mira", line: "You kept this?" }] });
  await page.reload();
  await expect(page.getByTestId("render-video")).toHaveText("Render again");
  await page.getByTestId("keep-take").click();
  await expect(page.getByTestId("render-audio")).toHaveText("Render voice");
  await page.screenshot({ path: path.join(shots, "shot_voice_again.png") });
  await page.getByTestId("render-audio").click();
  await expect(line).toContainText("“You kept this?”", { timeout: 60_000 });
  expect(errors).toEqual([]);
});

test("a longer shot that is in the film: the film changes only when the director puts the new take in it, and Undo takes it out", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const shot = "e01/s01/sh020"; // clip 2 of the cut
  const film = async () => (await clips(page, dir)).map((clip) => [clip.take, clip.length]);
  const was = await film();
  const thread = String((await write(page, "post", "/threads", { path: dir, text: "Make it longer", cites: [{ take: `${shot}/v2`, time: 1, until: 1.04 }] })).thread);
  await propose(page, dir, { take: `${shot}/v2`, changes: { duration: 7 } }, "Two more seconds at the cliff.", thread);
  await to(page, slug, shot);
  await expect(card(page)).toContainText("New take · Shot 02 · clip 2");
  await expect(page.getByTestId("proposal-change")).toContainText(/Length.*→\s*7 s/);
  await page.screenshot({ path: path.join(shots, "shot_longer.png") });
  await pay(page);
  await expect(button(page, "use")).toHaveText("Use in film", { timeout: 60_000 });
  expect(await film()).toEqual(was); // the shot has 7 s now, and the film has the old take with its old length
  await settle(page);
  await button(page, "use").click();
  await expect(button(page, "use")).toHaveText("Undo");
  expect((await film())[1]).toEqual([`${shot}/v3`, 7]);
  await page.screenshot({ path: path.join(shots, "shot_longer_in_film.png") });
  await settle(page);
  await button(page, "use").click();
  await expect(button(page, "use")).toHaveText("Use in film");
  expect(await film()).toEqual(was);
  expect(errors).toEqual([]);
});

test("a stale take says so in one line: render again, or see the change and keep it", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await made(page, dir, "keyframe", "kf1");
  await made(page, dir, "video", "v1");
  // A new length: the video alone is stale, and the next step is the video again.
  await write(page, "patch", "/shot", { path: dir, shot: SHOT, fields: { duration: 3 } });
  await to(page, slug);
  const line = page.getByTestId("stale-banner");
  await expect(line).toContainText("changed after v1 was rendered");
  await expect(page.getByTestId("render-video")).toHaveText("Render again");
  await page.screenshot({ path: path.join(shots, "shot_stale.png") });
  await page.getByTestId("render-video").click();
  await expect(take(page, "v2")).toHaveAttribute("aria-selected", "true", { timeout: 60_000 });
  await expect(line).toHaveCount(0);
  await expect(step(page)).toHaveCount(0);
  await approveTake(page);

  // New words: the keyframe is stale too, and comes first.
  writeFileSync(path.join(dir, SCENE), file(dir).replace("toward the door.", "toward the open door."));
  await page.reload();
  await expect(line).toContainText("description changed after v2 was rendered");
  await expect(page.getByTestId("render-keyframe")).toHaveText("Draw keyframe");
  await page.getByTestId("see-change").click();
  await expect(page.getByTestId("stale-diff")).toContainText("open door");
  await page.screenshot({ path: path.join(shots, "shot_stale_change.png") });
  await expect(page.getByTestId("keep-take")).toHaveText("Keep v2");
  await page.getByTestId("keep-take").click();
  await expect(line).toHaveCount(0);
  await expect(step(page)).toHaveCount(0);
  expect((await project(page, dir)).takes[`${SHOT}/v2`].stale).toBeFalsy();
  expect(errors).toEqual([]);
});

test("another keyframe for a shot with a good video: after its approval the next step is the video from it", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await made(page, dir, "keyframe", "kf1");
  await made(page, dir, "video", "v1");
  await to(page, slug);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  await expect(step(page)).toHaveCount(0);
  await propose(page, dir, { shot: SHOT, kind: "keyframe" });
  await pay(page);
  await button(page, "show").click({ timeout: 60_000 });
  await approveTake(page);
  await expect(page.getByTestId("render-video")).toHaveText("Render video");
  await page.screenshot({ path: path.join(shots, "shot_new_keyframe.png") });
  await page.getByTestId("render-video").click();
  await expect(take(page, "v2")).toHaveAttribute("aria-selected", "true", { timeout: 60_000 });
  await expect(step(page)).toHaveCount(0);
  expect((await project(page, dir)).takes[`${SHOT}/v2`].inputs.first_frame).toBe(`${SHOT}/kf2`);
  expect(errors).toEqual([]);
});

test("Reject is in ⋯, and a rejection can be taken back while the page is open", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await made(page, dir, "keyframe", "kf1", false);
  await made(page, dir, "keyframe", "kf2");
  const status = async () => (await project(page, dir)).takes[`${SHOT}/kf1`].status;
  await to(page, slug);
  await take(page, "kf1").click();
  await pageMenu(page, "direct-reject");
  await expect(take(page, "kf1")).toContainText("Rejected"); // it stays in the strip
  expect(await status()).toBe("rejected");
  await page.screenshot({ path: path.join(shots, "shot_rejected.png") });
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-reject")).toHaveText("Take back the rejection");
  await page.getByTestId("direct-reject").click();
  await expect(take(page, "kf1")).toContainText("Unapproved");
  expect(await status()).toBe("draft");
  // An approved take has no Reject.
  await take(page, "kf2").click();
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-stage")).toBeVisible();
  await expect(page.getByTestId("direct-reject")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // The only take, rejected: the shot has its plan again after a reload, with the next keyframe.
  await write(page, "patch", "/take", { path: dir, take: `${SHOT}/kf2`, status: "rejected" });
  await write(page, "patch", "/take", { path: dir, take: `${SHOT}/kf1`, status: "rejected" });
  await page.reload();
  await expect(page.getByTestId("shot-plan")).toBeVisible();
  await expect(page.getByTestId("render-keyframe")).toBeVisible();
  expect(errors).toEqual([]);
});

test("the 3D stage has its own address: Back, a reload, and Use goes back to the shot with its layout", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await tide(page);
  const slot = String((await project(page, dir)).shots[SHOT].pills.start[0].slot);
  await to(page, slug, "e02");
  await page.locator(`[data-testid="direct-card"][data-shot="${SHOT}"]`).click();
  await openStage(page);
  expect(await place(page)).toBe(`direct/${SHOT}/stage`);
  await expect(page.getByRole("heading", { name: "Stage in 3D" })).toBeVisible();
  await expect(page.getByTestId("activity")).toHaveCount(0); // full width
  await page.goBack();
  await expect(page.getByTestId("shot-plan")).toBeVisible();
  await page.goForward();
  await expect(page.getByTestId("shot-stage")).toBeVisible();
  await page.reload();
  const stage = page.getByTestId("shot-stage");
  await expect(stage).toHaveAttribute("data-shot", SHOT);
  await page.screenshot({ path: path.join(shots, "shot_stage.png") });
  await page.keyboard.press("Escape"); // Escape is Back too
  await expect(page.getByTestId("shot-plan")).toBeVisible();
  await openStage(page);

  const answer = { set: [{ name: "table", shape: "box", size: [1.2, 0.75, 0.8], at: [1.5, 0, -1], turn: 30 }], camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] }, cast: [{ slot, at: [0, 0, 0] }] };
  await stage.getByTestId("scene-lab-file").setInputFiles({ name: "try.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(answer)) });
  await expect(stage.getByTestId("scene-lab-try")).toHaveCount(1);
  await stage.getByTestId("scene-lab-use-try").click();
  await stage.getByRole("alertdialog").getByRole("button", { name: "Confirm" }).click({ timeout: 3_000 }).catch(() => undefined); // it asks when the shot has pills of its own
  await expect(page.getByTestId("shot-preview-layout")).toBeVisible({ timeout: 30_000 });
  expect(await place(page)).toBe(`direct/${SHOT}`);
  await page.screenshot({ path: path.join(shots, "shot_staged.png") });
  expect(errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the next step and a new voice are under the words of the shot, with room for a thumb", async ({ page }) => {
    const { dir, slug, errors } = await tide(page);
    await priced(page, 0.04);
    await to(page, slug);
    const draw = page.getByTestId("render-keyframe");
    await expect(draw).toBeInViewport();
    await page.screenshot({ path: path.join(shots, "shot_phone.png") });
    await draw.tap();
    await expect(button(page, "render")).toHaveText("Render for $0.04");
    const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    const tall = async () => {
      for (const field of await page.locator(".olf-next-bar button, .olf-next-bar select").all()) expect((await field.boundingBox())!.height, await field.innerText()).toBeGreaterThanOrEqual(44);
      expect(await wide()).toBe(0);
    };
    await tall();
    await page.screenshot({ path: path.join(shots, "shot_phone_price.png") });
    await settle(page);
    await button(page, "render").tap();
    await expect(state(page)).toHaveText("Unapproved take", { timeout: 60_000 });
    await openViewer(page);
    await approveTake(page);
    await write(page, "post", "/render", { path: dir, shot: SHOT, kind: "audio" });
    await page.reload();
    await expect(page.getByTestId("voice-line")).toBeInViewport();
    await tall();
    await page.screenshot({ path: path.join(shots, "shot_phone_voice.png") });
    expect(errors).toEqual([]);
  });

  test("each press on Show in a card opens the picture, not only the first one", async ({ page }) => {
    const { dir, slug, errors } = await tide(page);
    await propose(page, dir, { shot: SHOT, kind: "keyframe" });
    await to(page, slug);
    await pay(page);
    await expect(button(page, "show")).toHaveText("Show kf1", { timeout: 60_000 });
    for (const press of ["first", "second"]) {
      await button(page, "show").tap();
      await expect(page.getByTestId("player-picture"), press).toBeVisible();
      await closeViewer(page);
      await expect(page.getByTestId("player-picture"), press).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
});
