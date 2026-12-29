import { type Locator, type Page, type Request, expect, test } from "@playwright/test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, clips, lampOil, shots } from "./lamp-oil";
import { approveTake, citeFrom } from "./cite";

/**
 * The card of a new take that an agent proposes (COREPRODUC-911): what changes, the exact price, one render,
 * compare, use in the film and undo, and each case where nothing may run. The agent is a call to `/mcp`, or
 * the fake one of e2e/fake-cli; the fake provider renders for $0, and `priced` puts a price on it.
 */

const SHOT = "e01/s01/sh020"; // clip 2 of the cut: Mira climbs the path
const [V2, V3] = [`${SHOT}/v2`, `${SHOT}/v3`];
const TURN = "Mira stops on the cliff path and looks back at the sea, the oil can in both hands.";

/** Propose a new take in a thread as an agent does; the message's ID. */
async function propose(page: Page, dir: string, thread: string, args: Record<string, unknown> = {}, text = "She looks back first."): Promise<string> {
  const params = { name: "vinci.olf_retake", arguments: { path: dir, thread, propose: true, agent: "Cursor Agent", text, take: V2, changes: { description: TURN }, ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
  return JSON.parse(result.content[0].text).id;
}
const card = (page: Page) => page.getByTestId("proposal");
const state = (root: Page | Locator) => root.getByTestId("proposal-state");
const button = (root: Page | Locator, name: string) => root.getByTestId(`proposal-${name}`);
/** Wait until the card's button takes a press again (a double click is one press). */
const settle = (page: Page) => page.waitForTimeout(450);
const goTo = (page: Page, slug: string, at = SHOT) => page.goto(`/#shows/${slug}/direct/${at}`);
/** The take that clip 2 plays in the saved cut. */
const plays = async (page: Page, dir: string) => (await clips(page, dir)).map((clip) => clip.take)[1];

/**
 * Put a price on the fake provider: the dry run says it, and a confirm below it gets the engine's refusal.
 * `asked` and `paid`: the requests for a price, and the confirms that reached the engine.
 */
async function priced(page: Page, total: number) {
  const seen = { total, asked: 0, paid: 0, refused: 0 };
  await page.route("**/olf/retake", async (route) => {
    const body = route.request().postDataJSON();
    if (body.dry_run) {
      seen.asked += 1;
      const res = await route.fetch();
      const plan = await res.json();
      if (plan.plan) Object.assign(plan, { total: seen.total, plan: plan.plan.map((row: object, i: number) => ({ ...row, amount: i ? 0 : seen.total })) });
      return route.fulfill({ response: res, json: plan });
    }
    if (body.max_total < seen.total) {
      seen.refused += 1;
      return route.fulfill({ status: 400, json: { detail: `the price changed: this render costs $${seen.total}, more than the $${body.max_total} you confirmed. Check the price again` } });
    }
    seen.paid += 1;
    return route.continue();
  });
  return seen;
}

/** Change what the threads say about each proposed take, as a render in another state would. */
async function said(page: Page, fields: () => Record<string, unknown>) {
  await page.route("**/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const thread of body.threads) for (const row of thread.messages) if (row.proposal) Object.assign(row.proposal, fields());
    await route.fulfill({ response: res, json: body });
  });
}

test("from the note to the film: propose, price, render, compare, use, undo (COREPRODUC-911)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const spend = await priced(page, 0.34);
  await goTo(page, slug);
  await page.getByTestId("agent-menu").click();
  await page.locator('[data-testid="agent-option"][data-agent="cursor_agent"]').click();
  await citeFrom(page);
  await page.keyboard.type("Let her look back at the sea first");
  await page.getByTestId("composer-send").click();
  await expect(card(page)).toContainText("New take · Shot 02 · clip 2");
  await expect(card(page)).not.toContainText("Color and light");
  await expect(page.getByTestId("proposal-change")).toContainText("Description … Halfway up she stops and looks back at the sea.");
  await expect(state(page)).toHaveText("Not rendered yet");
  await expect(page.getByTestId("agent-news")).toContainText("Cursor Agent answered in");
  expect(spend.asked).toBe(0); // a price is asked for with a press, never by a poll
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_open.png") });

  await button(page, "price").click();
  await expect(button(page, "render")).toHaveText("Render for $0.34");
  await expect(state(page)).toHaveText("The price is $0.34. Nothing is spent yet.");
  await expect(page.getByTestId("take-price")).toBeFocused(); // not the button that spends
  await expect(page.getByTestId("take-step")).toContainText("Mock MP4");
  await expect(page.getByTestId("take-stale")).toContainText("After it, kf4 and v2 show as stale");
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_price.png") });
  expect(await plays(page, dir)).toBe(V2);

  await settle(page);
  await button(page, "render").click();
  await expect(state(page)).toHaveText("v3 is ready. The film still plays v2.");
  await expect(page.getByTestId("take-approval")).toContainText("approves nothing");
  expect(spend).toMatchObject({ asked: 1, paid: 1 });
  expect(await plays(page, dir)).toBe(V2);
  await expect(page.locator('[data-testid="direct-take"]')).toHaveCount(2); // the show came in again with the new take

  // The two takes at the same second, each in the place of the clip.
  await page.locator('[data-testid="direct-take"]').last().click(); // v2, the old one
  await page.getByTestId("player-picture").focus();
  for (let i = 0; i < 24; i += 1) await page.keyboard.press("ArrowRight");
  const at = () => page.locator(".olf-player-pic video").first().evaluate((el: HTMLVideoElement) => ({ time: Math.round(el.currentTime * 24) / 24, src: el.src }));
  await expect.poll(async () => (await at()).time).toBeCloseTo(1, 1);
  const before = await at();
  await button(page, "compare").click();
  await expect(page.getByTestId("compare")).toContainText("v3 new");
  await expect.poll(async () => (await at()).src).not.toBe(before.src);
  await expect.poll(async () => (await at()).time).toBeCloseTo(1, 1);
  await page.screenshot({ path: path.join(shots, "take_compare.png") });
  await page.getByTestId("compare-other").click();
  await expect(page.getByTestId("compare")).toContainText("v2 old · in the film");
  await expect(page.getByTestId("compare-other")).toBeFocused();
  await expect.poll(async () => (await at()).src).toBe(before.src);
  await expect.poll(async () => (await at()).time).toBeCloseTo(1, 1);

  await button(page, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(button(page, "use")).toBeFocused();
  await expect(page.getByTestId("take-approval")).toContainText("v3 is not approved yet");
  expect(await plays(page, dir)).toBe(V3);
  await expect(page.getByTestId("compare")).toContainText("v3 new · in the film"); // the viewer follows the film
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_in_film.png") });
  await settle(page);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("v3 is ready. The film still plays v2.");
  expect(await plays(page, dir)).toBe(V2);
  // On the full cut the card stays when its clip plays the new take: Undo is there.
  await goTo(page, slug, "e01/cut");
  await button(page, "use").click();
  await expect(button(page, "use")).toHaveText("Undo");
  expect(await plays(page, dir)).toBe(V3);
  // Compare goes to the page of the shot.
  await button(page, "compare").click();
  await expect(page).toHaveURL(new RegExp(`${SHOT}$`));
  await expect(page.getByTestId("compare")).toContainText("v3 new · in the film");
  await page.getByTestId("compare-close").click();
  await expect(page.getByTestId("compare")).toHaveCount(0);
  expect(spend).toMatchObject({ paid: 1, refused: 0 });
  expect(errors).toEqual([]);
});

test("a higher price renders nothing and shows for a new press; a double click and a held Enter spend once", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  const spend = await priced(page, 0.34);
  await goTo(page, slug);
  // A double click on See the price, or Enter held on it, never spends.
  await page.evaluate(() => {
    // A press in the moment after the price came: as soon as the button is there, also on a slow computer.
    const early = new MutationObserver(() => {
      const render = document.querySelector<HTMLElement>('[data-testid="proposal-render"]');
      if (render) early.disconnect(), render.click();
    });
    early.observe(document.body, { childList: true, subtree: true });
  });
  await button(page, "price").dblclick();
  await expect(button(page, "render")).toHaveText("Render for $0.34");
  expect(spend).toMatchObject({ asked: 1, paid: 0 });
  await page.reload();
  await button(page, "price").focus();
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.down("Enter"); // each one after the first is a repeat
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("Enter");
  await expect(button(page, "render")).toHaveText("Render for $0.34");
  expect(spend).toMatchObject({ asked: 2, paid: 0, refused: 0 });

  spend.total = 0.41;
  await settle(page);
  await button(page, "render").click();
  await expect(button(page, "render")).toHaveText("Render for $0.41");
  await expect(page.getByTestId("proposal-error")).toHaveText("The price went up from $0.34 to $0.41. Nothing was rendered.");
  await expect(page.getByTestId("take-price")).toBeFocused();
  expect(spend).toMatchObject({ paid: 0, refused: 1 });
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_price_up.png") });

  // Enter held on the money button is one press.
  await settle(page);
  await button(page, "render").focus();
  for (let i = 0; i < 8; i += 1) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(state(page)).toContainText("v3 is ready");
  expect(spend).toMatchObject({ paid: 1, refused: 1 });
  expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
});

test("a confirm with no whole answer brings no new price, and no word that nothing was spent", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  await priced(page, 0.34);
  let answer = { status: 503, body: JSON.stringify({ detail: "Vinci does not answer." }) };
  const lost = "wavespeed did not answer. It can still have started this job and charge for it: check your history there before you try again.";
  await page.route("**/olf/retake", (route) => (route.request().postDataJSON().dry_run ? route.fallback() : route.fulfill({ contentType: "application/json", ...answer })));
  await goTo(page, slug);
  // Bug fixed (first occurrence, found in a review): the card said "The price is $0.34. Nothing is spent yet.", with the button.
  for (const words of ["Vinci does not answer.", "The answer stopped half way. Reload to see what is there now.", `The render failed: ${lost}`]) {
    await button(page, "price").click();
    await expect(button(page, "render")).toHaveText("Render for $0.34");
    await settle(page);
    await button(page, "render").click();
    await expect(card(page)).toContainText(words);
    await expect(state(page)).toHaveText("Not rendered yet"); // the engine has no render for it
    await expect(button(page, "render")).toHaveCount(0);
    await expect(button(page, "price")).toHaveText("Check the price again");
    answer = answer.status === 503 ? { status: 200, body: '{"proposal": {"st' } : { status: 502, body: JSON.stringify({ detail: `run 1a2b3c is failed: ${lost}` }) };
  }
  expect(errors.filter((line) => !/status of 50[23]/.test(line))).toEqual([]);
});

test("a press just as an agent moves the page spends nothing (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  const spend = await priced(page, 0.34);
  await goTo(page, slug);
  await button(page, "price").click();
  await expect(button(page, "render")).toHaveText("Render for $0.34");
  await page.waitForTimeout(2100); // the director rests, so the page moves
  await page.evaluate(() => {
    const moved = new MutationObserver(() => {
      if (!document.querySelector(".olf-view-line[data-moved]")) return;
      moved.disconnect();
      document.querySelector<HTMLElement>('[data-testid="proposal-render"]')!.click();
      document.body.dataset.pressed = "1";
    });
    moved.observe(document.body, { attributes: true, childList: true, subtree: true });
  });
  const params = { name: "vinci.olf_view", arguments: { path: dir, take: V2, time: 1, agent: "Cursor Agent" } };
  await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } });
  await expect(page.locator("body")).toHaveAttribute("data-pressed", "1");
  await page.waitForTimeout(1100);
  expect(spend).toMatchObject({ asked: 1, paid: 0, refused: 0 });
  await button(page, "render").click(); // a press after that is the director's own
  await expect(state(page)).toContainText("v3 is ready");
  expect(spend).toMatchObject({ paid: 1 });
  expect(errors).toEqual([]);
});

test("a render over a spend limit: Cost report, a reload, cancel, then again and approve", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const main = await ask(page, dir, V2, "Check the path");
  const helper = await ask(page, dir, V2, "Look at clip 2");
  appendFileSync(path.join(dir, "threads", `${helper}.yaml`), `started_by: {thread: ${main}, agent: Cursor Agent}\n`);
  await propose(page, dir, helper);
  const limit = (over: number) => page.request.patch("/vinci-api/settings", { data: { require_approval_over: over } });
  const res = await limit(-1);
  expect(res.ok(), await res.text()).toBe(true);
  try {
    await goTo(page, slug);
    await expect(page.getByTestId("helper")).toContainText("New take proposed");
    await page.getByTestId("helper-open").click();
    await button(page, "price").click();
    await expect(button(page, "render")).toHaveText("Render for $0");
    await settle(page);
    await button(page, "render").dblclick();
    await expect(state(page)).toHaveText("It is over a spend limit: approve or cancel it on the Cost page.");
    await expect(page.getByTestId("helper")).toContainText("New take waits for approval");
    await page.reload(); // the state is the engine's: nothing is lost
    await page.getByTestId("helper-open").click();
    await expect(state(page)).toContainText("over a spend limit");
    await card(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "take_approval.png") });
    await button(page, "cost").click();
    await expect(page).toHaveURL(/#cost\/\w+/);
    const run = page.url().split("#cost/")[1];
    await page.request.post(`/vinci-api/runs/${run}/cancel`);
    await goTo(page, slug);
    await page.getByTestId("helper-open").click();
    await expect(state(page)).toHaveText("No new take: You cancelled the render.");
    await expect(page.getByTestId("helper")).toContainText("New take failed");
    await card(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "take_failed.png") });
    // Again: a new run, approved while the card is on screen.
    await button(page, "price").click();
    await expect(button(page, "render")).toBeVisible();
    await settle(page);
    await button(page, "render").click();
    await expect(button(page, "cost")).toBeVisible();
    const { runs } = await (await page.request.get("/vinci-api/runs")).json();
    const waits = runs.filter((row: { state: string; id: string }) => row.state === "awaiting_approval");
    expect(waits.length).toBe(1);
    expect(waits[0].id).not.toBe(run);
    await page.request.post(`/vinci-api/runs/${waits[0].id}/approve`);
    await expect(state(page)).toContainText("v3 is ready");
    await expect(page.getByTestId("helper")).toContainText("New take ready");
    await expect(button(page, "use")).toBeVisible(); // the show came in again with it
    await button(page, "use").click();
    await expect(state(page)).toHaveText("✓ In the film");
    await expect(page.getByTestId("helper-open")).not.toContainText("New take");
  } finally {
    await limit(1e6); // null changes nothing
  }
  expect(errors).toEqual([]);
});

test("while it renders, and in another tab: the state comes with the poll; a failure can be tried again", async ({ page, context }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  let fields: Record<string, unknown> = { state: "rendering", why: "" };
  await said(page, () => fields);
  await goTo(page, slug);
  await expect(state(page)).toHaveText("Rendering… The film still plays v2. You can leave this page.");
  await expect(card(page).locator("button")).toHaveCount(0);
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_rendering.png") });
  await page.reload();
  await expect(state(page)).toContainText("Rendering…");
  fields = { state: "failed", why: "Vinci stopped during the render. The provider can still charge for it." };
  await expect(state(page)).toHaveText("No new take: Vinci stopped during the render. The provider can still charge for it.");
  await page.unroute("**/olf/threads?*");
  // The other tab confirms it: this one shows the new take with no press.
  const other = await context.newPage();
  await other.goto("/");
  await expect(other).toHaveURL(/[?&]project=/);
  await goTo(other, slug);
  await button(other, "price").click();
  await expect(button(other, "render")).toBeVisible();
  await settle(other);
  await button(other, "render").click();
  await expect(state(other)).toContainText("v3 is ready");
  await expect(state(page)).toContainText("v3 is ready");
  await button(other, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(button(page, "use")).toHaveText("Undo");
  await button(page, "use").click();
  await expect(state(other)).toContainText("The film still plays v2.");
  expect(errors).toEqual([]);
});

test("replaced and stale proposals are quiet; a new composition draws a new picture", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const thread = await ask(page, dir, V2, "She must look back");
  await propose(page, dir, thread);
  await propose(page, dir, thread, { changes: { framing: "medium", lens: "50mm", props: [] } }, "Closer is better.");
  await goTo(page, slug);
  await expect(state(card(page).first())).toHaveText("A newer proposal is in this thread");
  await expect(card(page).first().locator("button")).toHaveCount(0);
  const last = card(page).last();
  await expect(last.getByTestId("proposal-change")).toContainText("Framing Wide → Medium");
  await expect(last.getByTestId("proposal-change")).toContainText("Props Oil can → None");
  await expect(last.getByTestId("proposal-keyframe")).toHaveText("It draws a new first picture too.");
  await button(last, "price").click();
  await expect(last.getByTestId("take-step")).toHaveCount(2);
  await last.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_replaced.png") });
  // The director changes the shot: the proposal does not fit any more, and a price on screen goes.
  const edit = await page.request.patch(`${API}/shot`, { data: { path: dir, shot: SHOT, fields: { framing: "close_up" } } });
  expect(edit.ok(), await edit.text()).toBe(true);
  await expect(state(last)).toHaveText("The clip or its directions changed after this proposal");
  await expect(last.locator("button")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "take_stale.png") });
  expect(errors).toEqual([]);
});

test("a new take with a new picture: the drawer, the card of the shot and the next note use that picture (COREPRODUC-953)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const thread = await ask(page, dir, V2, "She must walk on the path, not on the wall");
  const message = await propose(page, dir, thread, { changes: { framing: "medium" } }, "A new first picture.");
  const made = await page.request.post(`${API}/retake`, { data: { path: dir, thread, message, max_total: 0 } });
  expect((await made.json()).proposal.new_take).toBe(V3);
  const still = async (at: Locator, name: string) => expect(at.locator("img")).toHaveAttribute("src", new RegExp(`sh020%2F${name}\\.`));
  // Before the decision: the row of v3 shows its own picture, and so does the card, because one press on the page approves what its cards show.
  await goTo(page, slug, `thread/${thread}`);
  await page.getByTestId("takes-count").click();
  await still(page.locator(`[data-testid="takes-row"][data-take="${V3}"]`), "kf5");
  const shot = page.locator(`[data-testid="direct-card"][data-shot="${SHOT}"]`);
  await goTo(page, slug, "e01");
  await still(shot, "kf5");
  await expect(shot).toContainText("Unapproved take");
  await goTo(page, slug);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  await approveTake(page);
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  await goTo(page, slug, "e01");
  await still(shot, "kf5");
  await page.screenshot({ path: path.join(shots, "take_new_picture.png") });
  // The picked keyframe of the shot is the same. The next note on v3 starts from the picture of v3.
  const { shots: now } = await (await page.request.get(`${API}/project`, { params: { path: dir } })).json();
  expect(now[SHOT].select.keyframe).toBe("kf4");
  const look = { name: "vinci.olf_retake", arguments: { path: dir, take: V3 } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: look } })).json();
  expect(JSON.parse(result.content[0].text).starts_from).toBe("kf5");
  expect(errors).toEqual([]);
});

test("a trim that does not fit the new take, and a refused save", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  await goTo(page, slug);
  await button(page, "price").click();
  await expect(button(page, "render")).toBeVisible();
  await settle(page);
  await button(page, "render").click();
  await expect(button(page, "use")).toBeVisible();
  let answer: Record<string, unknown> | null = { status: 400, json: { detail: `clip 2 keeps ${V2}: its trim (1 s to 4.5 s) does not fit v3 (4 s long). Change the trim (in, out) too` } };
  await page.route("**/olf/cut", (route) => (answer && route.request().method() === "PATCH" ? route.fulfill(answer) : route.continue()));
  await button(page, "use").click();
  await expect(page.getByTestId("proposal-error")).toHaveText("Its trim (1 s to 4.5 s) does not fit v3 (4 s long). Ask here for a trim that fits.");
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_trim.png") });
  answer = { status: 409, json: { detail: "the cut changed since you read it: load it again" } };
  await settle(page);
  await button(page, "use").click();
  await expect(page.getByTestId("proposal-error")).toContainText("Not saved: the cut changed");
  expect(await plays(page, dir)).toBe(V2);
  answer = null;
  await settle(page);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  expect(errors.filter((line) => !/status of 4/.test(line))).toEqual([]);
});

test("no price: a model to pick, a model with no flat price, no provider", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, V2, "She must look back"));
  const rows = [
    { id: "wavespeed:seedance-ref", name: "Seedance 2.5 reference", provider: "wavespeed", amount: 0.52, currency: "USD", unpriced: false },
    { id: "wavespeed:open", name: "Open meter", provider: "wavespeed", amount: 0, currency: "USD", unpriced: true },
  ];
  let video: Record<string, unknown> = { error: "no routed model renders a reference video", pick: true, choices: rows };
  await page.route("**/olf/shot?*", (route) => route.fulfill({ json: { plans: { video } } }));
  const sent: Request[] = [];
  let refusal = "no routed model renders a reference video: pick one in the video model menu (Seedance 2.5 reference)";
  await page.route("**/olf/retake", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(route.request());
    if (body.model !== rows[0].id) return route.fulfill(refusal ? { status: 400, json: { detail: refusal } } : { json: { proposal: {}, plan: [{ node: "video", model: rows[1].id, amount: 0 }], total: 0, unpriced: [rows[1].id], stale: [] } });
    return route.fulfill({ json: { proposal: {}, plan: [{ node: "video", model: rows[0].id, amount: 0.52 }], total: 0.52, unpriced: [], notes: ["the reference video is 4 s"], stale: [V2] } });
  });
  await goTo(page, slug);
  await button(page, "price").click();
  const menu = page.getByTestId("take-model-video");
  await expect(menu.locator("option")).toHaveText(["Pick a model", "Seedance 2.5 reference · $0.52"]); // only what can be confirmed
  await expect(button(page, "render")).toHaveCount(0);
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_pick.png") });
  await menu.selectOption(rows[0].id);
  await expect(button(page, "render")).toHaveText("Render for $0.52");
  await expect(page.getByTestId("take-note")).toHaveText("The reference video is 4 s.");
  expect(sent.at(-1)!.postDataJSON()).toMatchObject({ dry_run: true, model: rows[0].id });

  refusal = "";
  await page.reload();
  await button(page, "price").click();
  await expect(page.getByTestId("proposal-error")).toHaveText("wavespeed:open has no flat price, so there is no price to confirm. Pick another model.");
  await expect(button(page, "render")).toHaveCount(0);

  refusal = "no connected model can render this video (image_to_video): run `vinci init --demo` or add a provider key";
  video = { error: refusal };
  await page.reload();
  await button(page, "price").click();
  await expect(page.getByTestId("proposal-error")).toContainText("Add a key or sign in on Connect");
  await card(page).scrollIntoViewIfNeeded();
  await settle(page); // the buttons change color
  await page.screenshot({ path: path.join(shots, "take_connect.png") });
  await button(page, "connect").click();
  await expect(page).toHaveURL(/#(keys|settings)/);
  expect(sent.every((one) => one.postDataJSON().dry_run)).toBe(true);
  expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
});

test("another episode: the card goes there first; a read-only sample offers a copy", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  mkdirSync(path.join(dir, "episodes/e02"), { recursive: true });
  writeFileSync(path.join(dir, "episodes/e02/episode.yaml"), `id: e02\ntitle: Later\nscenes: []\ncut:\n  - { take: ${V2} }\n`);
  const thread = await ask(page, dir, V2, "She must look back");
  await propose(page, dir, thread);
  await goTo(page, slug, "e02/cut");
  await expect(card(page)).toContainText("E01 · Shot 02 · clip 2");
  await expect(button(page, "price")).toHaveCount(0);
  await button(page, "go").click();
  await expect(page).toHaveURL(new RegExp(`${SHOT}/${thread}$`));
  await expect(button(page, "price")).toBeVisible();

  let asked = 0;
  page.on("request", (req) => void (req.url().endsWith("/olf/retake") && (asked += 1)));
  await page.route("**/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await page.reload();
  await expect(button(page, "copy")).toHaveText("Make a copy to render it");
  await expect(button(page, "price")).toHaveCount(0);
  await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "take_read_only.png") });
  expect(asked).toBe(0);
  expect(readFileSync(path.join(dir, "episodes/e01/scenes/s01.yaml"), "utf8")).not.toContain(TURN);
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("44 px targets, no sideways scroll, dark and light, and Compare brings the picture back", async ({ page }) => {
    test.setTimeout(180_000);
    const { dir, slug, errors } = await lampOil(page);
    await propose(page, dir, await ask(page, dir, V2, "She must look back"), { changes: { description: `${TURN} ${TURN} ${TURN} ${TURN}`, framing: "medium" } });
    await priced(page, 0.34);
    await goTo(page, slug);
    const fits = async () => {
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const control of await card(page).locator("button, summary, select").all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    };
    await button(page, "price").tap();
    await expect(button(page, "render")).toBeVisible();
    await fits();
    for (const theme of ["paper", "graphite"]) {
      await page.evaluate((name) => (name === "graphite" ? (document.documentElement.dataset.theme = name) : delete document.documentElement.dataset.theme), theme);
      await page.waitForTimeout(400); // the buttons fade to the new theme
      await button(page, "render").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, `take_phone_${theme}.png`) });
    }
    await button(page, "render").tap();
    await expect(button(page, "compare")).toBeVisible();
    await fits();
    await button(page, "compare").tap();
    await expect(page.getByTestId("player-picture")).toBeInViewport();
    await expect(page.getByTestId("compare")).toBeInViewport();
    expect(Math.round((await page.getByTestId("compare-other").boundingBox())!.height)).toBeGreaterThanOrEqual(44); // 43.99994 on a scrolled page
    await expect.poll(() => page.locator(".olf-player-pic video").first().evaluate((el: HTMLVideoElement) => el.readyState >= 2 && !el.seeking)).toBe(true);
    await page.screenshot({ path: path.join(shots, "take_phone_compare.png") });
    expect(errors).toEqual([]);
  });
});
