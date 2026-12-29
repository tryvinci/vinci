import { type Locator, type Page, expect, test } from "@playwright/test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, lampOil, shots } from "./lamp-oil";
import { citeFrom } from "./cite";

/**
 * The card of a changed bible entry that an agent proposes (COREPRODUC-912): each shot that uses it, in two
 * episodes, the exact price, the renders, the new takes in the film and out again, and each case where nothing
 * may run. The agent is a call to `/mcp`, or the fake one of e2e/fake-cli; the fake provider renders for $0,
 * and `priced` puts a price on it.
 */

const SHOT = "e01/s01/sh020"; // Mira climbs the path
const DAY = "e02/s01/sh010"; // the shot of the second episode
const V2 = `${SHOT}/v2`;
const COAT = "Young lighthouse keeper, about 17. Short dark-brown hair, amber eyes, a long red scarf, a bright yellow raincoat, brown lace-up boots.";
const SCENE = `id: e02/s01
heading: EXT. CLIFF PATH - DUSK
location: loc/cliff-path
variant: dusk
characters: [char/mira]
shots:
  - id: ${DAY}
    duration: 2s
    description: Mira walks down the path with the empty can.
    camera: { framing: medium }
    control: { first_frame: keyframe }
`;

/** Lamp Oil with a second episode, and the takes of its one shot. */
async function twoEpisodes(page: Page) {
  const show = await lampOil(page);
  mkdirSync(path.join(show.dir, "episodes/e02/scenes"), { recursive: true });
  writeFileSync(path.join(show.dir, "episodes/e02/scenes/s01.yaml"), SCENE);
  writeFileSync(path.join(show.dir, "episodes/e02/episode.yaml"), `id: e02\ntitle: The way home\nscenes: [e02/s01]\ncut:\n  - { take: ${DAY}/v1 }\n`);
  const res = await page.request.post(`${API}/render`, { data: { path: show.dir, shot: DAY, kind: "video" } });
  expect(res.ok(), await res.text()).toBe(true);
  return show;
}

/** Propose a yellow coat for Mira as an agent does; the message's ID. */
async function propose(page: Page, dir: string, thread: string, args: Record<string, unknown> = {}, text = "Mira now wears a yellow raincoat."): Promise<string> {
  const params = { name: "vinci.olf_recast", arguments: { path: dir, thread, propose: true, agent: "Cursor Agent", text, entry: "char/mira", changes: { description: COAT }, ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
  return JSON.parse(result.content[0].text).id;
}
const card = (page: Page) => page.getByTestId("proposal");
const state = (root: Page | Locator) => root.getByTestId("proposal-state");
const button = (root: Page | Locator, name: string) => root.getByTestId(`proposal-${name}`);
const row = (page: Page, shot: string) => page.locator(`[data-testid="recast-row"][data-shot="${shot}"]`);
/** Wait until the card's button takes a press again: 0.4 s after the last save ended (a double click is one press). */
const settle = async (page: Page) => {
  await expect(card(page).locator('button[aria-disabled="true"]')).toHaveCount(0);
  await page.waitForTimeout(450);
};
const goTo = (page: Page, slug: string, at = SHOT) => page.goto(`/#shows/${slug}/direct/${at}`);

/** The take of each clip that plays one of the shots, in the saved cut of an episode. */
const plays = (dir: string, episode: string, ...ids: string[]) => {
  const text = readFileSync(path.join(dir, `episodes/${episode}/episode.yaml`), "utf8");
  return [...text.matchAll(/take: ([^,\s}]+)/g)].map((one) => one[1]).filter((take) => ids.some((id) => take.startsWith(`${id}/`)));
};
const bible = (dir: string, entry = "characters/mira/mira") => readFileSync(path.join(dir, `bible/${entry}.yaml`), "utf8");
/** Open the list of shots. */
const list = async (page: Page) => {
  const shots = page.getByTestId("recast-shots");
  if (!(await shots.evaluate((el: HTMLDetailsElement) => el.open))) await shots.locator("summary").click();
};
/** A picture of the card, with the pictures of its list. */
const shoot = async (page: Page, name: string, at: Locator = button(page, "use")) => {
  for (const one of await page.locator(".olf-recast img").all()) await one.evaluate((el: HTMLImageElement) => ((el.loading = "eager"), el.decode().catch(() => undefined)));
  if (await at.count()) await at.scrollIntoViewIfNeeded();
  else await card(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, `recast_${name}.png`) });
};
const limit = async (page: Page, over: number) => expect((await page.request.patch("/vinci-api/settings", { data: { require_approval_over: over } })).ok()).toBe(true);

/**
 * Put a price on the fake provider: $0.04 for a picture and $0.30 for a video, `rise` times as much. A confirm
 * below the price of its shots gets the engine's refusal. `paid`: the shots of each confirm that reached the engine,
 * or `picture` for the first step. `asked`: how many times the card asked for a price.
 */
async function priced(page: Page) {
  const seen = { rise: 1, asked: 0, refused: 0, paid: [] as string[][] };
  let plan: any;
  let was = 1; // the rise that the card has seen
  await page.route("**/olf/recast", async (route) => {
    const body = route.request().postDataJSON();
    if (body.dry_run) {
      if (!body.pictures) seen.asked += 1; // the first step asks for both prices at once
      was = seen.rise;
      const res = await route.fetch();
      plan = await res.json();
      for (const one of plan.pictures || []) one.amount = one.made ? 0 : 0.04 * seen.rise;
      for (const one of plan.shots || []) {
        for (const step of one.plan) step.amount = step.made ? 0 : (step.node === "video" ? 0.3 : 0.04) * seen.rise;
        one.total = one.plan.reduce((sum: number, step: any) => sum + step.amount, 0);
      }
      return route.fulfill({ response: res, json: plan });
    }
    const steps = body.pictures ? [] : plan.shots.filter((one: any) => body.shots.includes(one.shot)).map((one: any) => one.total);
    const total = [...plan.pictures.map((one: any) => one.amount), ...steps].reduce((a, b) => a + b, 0) * (seen.rise / was);
    if (body.max_total < total - 1e-9) {
      seen.refused += 1;
      return route.fulfill({ status: 400, json: { detail: `the price changed: these renders cost $${total.toFixed(2)}, more than the $${body.max_total.toFixed(2)} you confirmed. Check the price again` } });
    }
    seen.paid.push(body.pictures ? ["picture"] : body.shots);
    return route.continue();
  });
  return seen;
}

test("from the note to the film: nine shots in two episodes, one left out, render, compare, use all, undo (COREPRODUC-912)", async ({ page }) => {
  test.setTimeout(330_000);
  const { dir, slug, errors } = await twoEpisodes(page);
  const before = { bible: bible(dir), e01: readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8"), e02: readFileSync(path.join(dir, "episodes/e02/episode.yaml"), "utf8") };
  const spend = await priced(page);
  await goTo(page, slug);
  await page.getByTestId("agent-menu").click();
  await page.locator('[data-testid="agent-option"][data-agent="cursor_agent"]').click();
  await citeFrom(page);
  await page.keyboard.type("Mira needs a yellow coat");
  await page.getByTestId("composer-send").click();
  await expect(card(page)).toContainText("New look · Mira · character");
  await expect(page.getByTestId("proposal-change")).toContainText("a bright yellow raincoat");
  // Two steps (COREPRODUC-1024): the new picture alone first, with the price of the shots beside it.
  await expect(state(page)).toHaveText("Then 9 new takes for $2.16.");
  await expect(button(page, "render")).toHaveText("Draw the new picture for $0.04");
  await expect(page.getByTestId("recast-shots").locator("summary")).toHaveText("9 shots in 2 episodes");
  expect(spend.asked).toBe(1);
  await shoot(page, "open", card(page));
  await settle(page);
  await button(page, "render").dblclick();
  await expect(state(page)).toHaveText("Nothing is in the film yet.", { timeout: 60_000 });
  await expect(page.getByTestId("proposal-picture")).toBeVisible();
  await expect(button(page, "render")).toHaveText("Render 9 shots for $2.16"); // 9 first pictures and 6 videos
  expect([spend.paid, bible(dir)]).toEqual([[["picture"]], before.bible]); // one picture, and nothing changed in the show
  await shoot(page, "drawn", card(page));
  await list(page);
  await expect(page.getByTestId("recast-row")).toHaveCount(9);
  await expect(row(page, "e01/s02/sh010")).toContainText("Not in the film");
  await expect(row(page, DAY)).toContainText("Shot 01 In the film");
  const last = row(page, "e01/s03/sh090");
  await last.getByTestId("recast-pick").uncheck();
  await expect(button(page, "render")).toHaveText("Render 8 shots for $1.82");
  await expect(page.getByTestId("recast-left")).toHaveText("E01 Shot 12 keeps the old look, and shows as stale after this.");
  expect(spend.asked).toBe(2); // one for each step: the check boxes ask for nothing
  await expect(page.getByTestId("recast-pick").first()).toBeVisible();
  await shoot(page, "price", button(page, "render"));
  expect(bible(dir)).toBe(before.bible);

  await settle(page);
  await button(page, "render").click();
  await expect(state(page)).toContainText(/Rendering… \d of 8 ready\. The film still plays the old takes\. You can leave this page\./);
  await page.reload(); // leave, and come back in the middle
  await expect(state(page)).toHaveText("8 of 8 ready. The film still plays the old takes.", { timeout: 60_000 });
  expect(spend.paid.map((one) => one.length)).toEqual([1, 8]);
  expect(bible(dir)).toContain("a bright yellow raincoat");
  expect([readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8"), readFileSync(path.join(dir, "episodes/e02/episode.yaml"), "utf8")]).toEqual([before.e01, before.e02]);
  await expect(page.getByTestId("take-approval")).toHaveText("The new takes are drafts: ask here to approve them all, or approve each one on its shot page.");
  await expect(button(page, "price")).toHaveText("Price the shot left out");
  await list(page);
  await expect(row(page, SHOT)).toContainText("v3 ready");
  await expect(row(page, "e01/s01/sh030")).toContainText("ready · approve it, then render its video"); // it follows a reference video
  await expect(row(page, "e01/s02/sh010")).toContainText("ready · not in the film");
  await shoot(page, "ready", card(page));

  // The thread's own page has a row for each new take that its shot page shows, also for the two shots with only a new
  // first picture beside their old video (COREPRODUC-981), and Compare goes from there to the shot (COREPRODUC-874).
  const id = await page.locator("[data-thread]").first().getAttribute("data-thread");
  await page.goto(`/#shows/${slug}/direct/thread/${id}`);
  await page.getByTestId("takes-count").click();
  await expect(page.getByTestId("takes-row")).toHaveCount(8);
  await shoot(page, "thread_page", card(page));
  await list(page);
  await row(page, SHOT).getByTestId("recast-compare").click();
  await expect(page).toHaveURL(new RegExp(`${SHOT}(/|$)`));
  await expect(page.getByTestId("compare")).toContainText("v3 new");
  await page.getByTestId("compare-close").click();
  await list(page);

  // Compare: on this page, and on the page of a shot in the other episode, with the thread there.
  await row(page, SHOT).getByTestId("recast-compare").click();
  await expect(page.getByTestId("compare")).toContainText("v3 new");
  await page.getByTestId("compare-close").click();
  await row(page, DAY).getByTestId("recast-compare").click();
  await expect(page).toHaveURL(new RegExp(`${DAY}/${id}$`)); // the talk came along
  await expect(page.getByTestId("compare")).toContainText("v2 new");
  await page.getByTestId("compare-other").click();
  await expect(page.getByTestId("compare")).toContainText("v1 old · in the film");
  await expect(card(page)).toBeVisible();
  await shoot(page, "compare", card(page));

  await expect(button(page, "use")).toHaveText("Use all in film");
  await button(page, "use").dblclick();
  await expect(state(page)).toHaveText(/^\d in the film\. .+ have only a new first picture: approve it, then render the video\.$/);
  await expect(button(page, "use")).toHaveText("Undo all");
  await expect(button(page, "use")).toBeFocused();
  expect(plays(dir, "e02", DAY)).toEqual([`${DAY}/v2`]);
  // Only the take of each clip changes: place, trim, sound and all other bytes stay.
  const old = new Map((before.e01 + before.e02).match(/take: [^,\s}]+/g)!.map((take) => [take.slice(0, take.lastIndexOf("/")), take]));
  for (const episode of ["e01", "e02"] as const) expect(readFileSync(path.join(dir, `episodes/${episode}/episode.yaml`), "utf8").replace(/take: [^,\s}]+/g, (take) => old.get(take.slice(0, take.lastIndexOf("/")))!)).toBe(before[episode]);
  expect(plays(dir, "e01", SHOT, "e01/s03/sh090")).toEqual([`${SHOT}/v3`, "e01/s03/sh090/v5"]);
  await list(page);
  await shoot(page, "in_film", card(page));
  await settle(page);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("8 of 8 ready. The film still plays the old takes.");
  expect(readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8")).toBe(before.e01);
  expect(readFileSync(path.join(dir, "episodes/e02/episode.yaml"), "utf8")).toBe(before.e02);

  // One shot, and the same one back.
  await settle(page);
  await row(page, DAY).getByTestId("recast-use").click();
  await expect(state(page)).toHaveText("8 of 8 ready, 1 in the film. The film still plays the old takes.");
  await expect(row(page, DAY).getByTestId("recast-use")).toHaveText("Undo");
  expect([plays(dir, "e02", DAY), plays(dir, "e01", SHOT)]).toEqual([[`${DAY}/v2`], [V2]]);
  await settle(page);
  await row(page, DAY).getByTestId("recast-use").click();
  await expect(state(page)).toHaveText("8 of 8 ready. The film still plays the old takes.");
  expect(plays(dir, "e02", DAY)).toEqual([`${DAY}/v1`]);

  // The shot that was left out has its own price, and nothing else is paid again.
  await settle(page);
  await button(page, "price").click();
  await expect(button(page, "render")).toHaveText("Render 1 shot for $0.34");
  await settle(page);
  await button(page, "render").click();
  // The engine draws the camera move of this shot picture by picture: 60 s and more on a busy computer.
  await expect(state(page)).toHaveText("9 of 9 ready. The film still plays the old takes.", { timeout: 200_000 });
  expect(spend.paid[2]).toEqual(["e01/s03/sh090"]);
  expect(errors).toEqual([]);
});

const ROOM = { entry: "loc/lamp-room", changes: { description: "A round glass room at the top of the tower. The great lamp stands at the centre, on a red floor. The sea on all sides." } };
const [WIDE, WICK, BEAM] = ["e01/s03/sh010", "e01/s03/sh050", "e01/s03/sh090"]; // the three shots in the lamp room; the last one renders on this computer, so it is slow
/** Lamp Oil with the slow shot at half its length: a job that runs on would block the next test's show. */
async function lampRoom(page: Page) {
  const show = await lampOil(page);
  const file = path.join(show.dir, "episodes/e01/scenes/s03.yaml");
  const [before, after] = readFileSync(file, "utf8").split(`- id: ${BEAM}`);
  writeFileSync(file, `${before}- id: ${BEAM}${after.replace("duration: 8+00", "duration: 4+00")}`);
  return show;
}
/** The threads' state of the one proposal, from the engine. */
const engine = async (page: Page, dir: string) => (await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json()).threads.flatMap((one: any) => one.messages).map((one: any) => one.proposal).filter(Boolean).at(-1);

test("a look gets a field that its file did not have: the card has the new words alone, and the file takes them (COREPRODUC-1024)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await lampOil(page);
  const before = bible(dir, "style");
  await propose(page, dir, await ask(page, dir, V2, "Less contrast in the whole film"), { entry: "style", changes: { "look.contrast": "low, as in an old print" }, keep_pictures: true }, "Low contrast in each shot.");
  await goTo(page, slug);
  await expect(page.getByTestId("proposal-change")).toHaveText("Contrast low, as in an old print"); // no arrow from nothing
  await expect(button(page, "render")).toContainText("Render ");
  await list(page);
  for (const pick of await page.locator(`[data-testid="recast-row"]:not([data-shot="${SHOT}"])`).getByTestId("recast-pick").all()) await pick.uncheck();
  await settle(page);
  expect(bible(dir, "style")).toBe(before);
  await button(page, "render").click();
  await expect(row(page, SHOT)).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
  const added = '  contrast: "low, as in an old print"';
  expect(bible(dir, "style").split("\n").filter((line) => line !== added).join("\n")).toBe(before);
  expect(bible(dir, "style")).toContain(`\n${added}\n`);
  expect(errors).toEqual([]);
});

test("a higher price renders nothing; a double click and a held Enter spend once; a lost connection loses nothing", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampRoom(page);
  await propose(page, dir, await ask(page, dir, "e01/s03/sh050/v3", "Give it a red floor"), ROOM, "A red floor.");
  const spend = await priced(page);
  await goTo(page, slug, WICK);
  await expect(card(page)).toContainText("New look · Lamp room · location");
  await page.getByTestId("activity-button").click();
  await expect(page.getByTestId("activity-you").getByTestId("activity-row").filter({ hasText: "Give it a red floor" }).first()).toBeVisible();
  await page.getByTestId("activity-button").click();
  // A key that is held from before the price: each press after the first is a repeat, and it draws one picture.
  await button(page, "render").focus();
  await settle(page);
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.down("Enter");
    await page.waitForTimeout(40);
  }
  await page.keyboard.up("Enter");
  await expect(button(page, "render")).toHaveText("Render 3 shots for $0.72", { timeout: 60_000 });
  expect(spend).toMatchObject({ asked: 2, paid: [["picture"]], refused: 0 });
  spend.paid.length = 0;
  await page.reload();
  await expect(button(page, "render")).toHaveText("Render 3 shots for $0.72");

  // Nothing chosen: nothing to press.
  await list(page);
  for (const shot of [WIDE, WICK, BEAM]) await row(page, shot).getByTestId("recast-pick").uncheck();
  await expect(state(page)).toHaveText("Choose at least one shot.");
  await expect(button(page, "render")).toHaveAttribute("aria-disabled", "true");
  await button(page, "render").click({ force: true });
  for (const shot of [WICK, BEAM]) await row(page, shot).getByTestId("recast-pick").check();
  await expect(button(page, "render")).toHaveText("Render 2 shots for $0.68");

  spend.rise = 2;
  await settle(page);
  // The engine says the new price when the render is confirmed at the old one.
  await button(page, "render").click();
  await expect(button(page, "render")).toHaveText("Render 2 shots for $1.36");
  await expect(page.getByTestId("proposal-error")).toHaveText("The price went up from $0.68 to $1.36. Nothing was rendered.");
  await expect(page.getByTestId("take-price")).toBeFocused(); // in the open list: not the button that spends
  expect(spend).toMatchObject({ paid: [], refused: 1 });
  await shoot(page, "price_up", button(page, "render"));

  // The connection goes in the middle of the job, as with a proxy that waits no longer: the job goes on.
  let lost = 0;
  await page.route("**/olf/recast", async (route) => {
    if (route.request().postDataJSON().dry_run) return route.fallback();
    lost += 1;
    void page.request.post(route.request().url(), { data: route.request().postDataJSON(), timeout: 0 });
    await new Promise((done) => setTimeout(done, 600));
    await route.fulfill({ status: 503, json: { detail: "Vinci does not answer. Check that it runs, then try again." } });
  });
  await settle(page);
  await button(page, "render").focus();
  for (let i = 0; i < 8; i += 1) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(state(page)).toContainText("Rendering…");
  await expect(state(page)).toHaveText("2 of 2 ready. The film still plays the old takes.", { timeout: 60_000 });
  await expect(page.getByTestId("proposal-error")).toHaveText("");
  expect(lost).toBe(1);
  expect((await engine(page, dir)).renders.map((one: any) => one.new_take)).toEqual([`${WICK}/v4`, `${BEAM}/v6`]);
  expect(errors.filter((line) => !/status of (400|503)/.test(line))).toEqual([]);
});

test("some shots fail: what is made stays, and Try again pays for the rest only", async ({ page }) => {
  test.setTimeout(330_000);
  const { dir, slug, errors } = await lampRoom(page);
  const main = await ask(page, dir, V2, "Check the lamp room");
  const helper = await ask(page, dir, V2, "Make the floor red");
  appendFileSync(path.join(dir, "threads", `${helper}.yaml`), `started_by: {thread: ${main}, agent: Cursor Agent}\n`);
  await propose(page, dir, helper, ROOM, "A red floor.");
  const spend = await priced(page);
  try {
    await goTo(page, slug);
    await expect(page.getByTestId("helper")).toContainText("New look proposed");
    await page.getByTestId("helper-open").click();
    // A limit stops the first step, the new picture, for the Cost page: nothing after it starts.
    await limit(page, -1);
    await expect(button(page, "render")).toHaveText("Draw the new picture for $0.04");
    await settle(page);
    await button(page, "render").dblclick();
    await expect(state(page)).toHaveText("It is over a spend limit: approve or cancel it on the Cost page.");
    await expect(page.getByTestId("helper")).toContainText("New look waits for approval");
    await page.reload();
    await page.getByTestId("helper-open").click();
    await expect(state(page)).toContainText("over a spend limit");
    await shoot(page, "approval", button(page, "cost"));
    await button(page, "cost").click();
    await expect(page).toHaveURL(/#cost\/\w+/);
    await page.request.post(`/vinci-api/runs/${page.url().split("#cost/")[1]}/approve`);
    await limit(page, 1e6);

    await goTo(page, slug);
    await page.getByTestId("helper-open").click();
    await expect(state(page)).toHaveText("Nothing is in the film yet.");
    await expect(button(page, "render")).toHaveText("Render 3 shots for $0.72"); // the picture is made: it is not paid again
    // Now a limit stops the renders of the shots: none is made, and none is lost.
    await settle(page);
    await limit(page, -1);
    await button(page, "render").click();
    await expect(state(page)).toHaveText("It is over a spend limit: approve or cancel it on the Cost page.");
    await page.request.post(`/vinci-api/runs/${(await engine(page, dir)).run}/cancel`);
    await limit(page, 1e6);
    await expect(state(page)).toContainText("3 of 3 failed: ");
    await expect(page.getByTestId("helper")).toContainText("New look failed");
    await expect(button(page, "price")).toHaveText("Try 3 again");
    await button(page, "price").click();
    await expect(button(page, "render")).toHaveText("Render 3 shots for $0.72");
    await list(page);
    await row(page, BEAM).getByTestId("recast-pick").uncheck();
    await expect(button(page, "render")).toHaveText("Render 2 shots for $0.38");
    await settle(page);
    await button(page, "render").click();
    await expect(state(page)).toContainText("1 of 3 failed: ");
    await expect(state(page)).toContainText("2 of 3 ready. The film still plays the old take of 1 shot.");
    const kept = bible(dir, "locations/lamp-room/lamp-room");
    expect(kept).toContain("on a red floor");
    await expect(button(page, "price")).toHaveText("Try 1 again");
    await list(page);
    await expect(row(page, BEAM)).toContainText("Failed");
    await shoot(page, "part_failed", button(page, "price"));

    await button(page, "price").click();
    await expect(page.getByTestId("recast-pick")).toHaveCount(1); // the ones that are made are not asked again
    await expect(button(page, "render")).toHaveText("Render 1 shot for $0.34");
    await settle(page);
    await button(page, "render").click();
    await expect(state(page)).toContainText("Rendering…");
    await expect(state(page)).toHaveText("3 of 3 ready. The film still plays the old takes.", { timeout: 200_000 }); // one is a drawn camera move: more than a minute on a busy computer
    expect(spend.paid).toEqual([["picture"], [WIDE, WICK, BEAM], [WIDE, WICK], [BEAM]]);
    expect((await engine(page, dir)).renders.map((one: any) => one.new_take)).toEqual([`${WIDE}/kf4`, `${WICK}/v4`, `${BEAM}/v6`]); // one new take each
    expect(bible(dir, "locations/lamp-room/lamp-room")).toBe(kept);
    await expect(page.getByTestId("helper")).toContainText("New look ready");
    // On the full cut too: its clips can change here.
    await goTo(page, slug, "e01/cut");
    await page.getByTestId("helper-open").click();
    await button(page, "use").click();
    // The wide shot got a new first picture only: the film plays its old video, and the card says so.
    await expect(state(page)).toHaveText("2 in the film. Shot 10 has only a new first picture: approve it, then render the video.");
    await expect(button(page, "use")).toHaveText("Undo all");
    expect(plays(dir, "e01", WIDE, WICK, BEAM)).toEqual([`${WIDE}/v5`, `${WICK}/v4`, `${BEAM}/v6`]);
    const approval = await page.request.patch("/vinci-api/olf/take", { data: { path: dir, take: `${WIDE}/kf4`, status: "approved" } });
    expect(approval.ok(), await approval.text()).toBe(true);
    await expect(state(page)).toHaveText("2 in the film. Shot 10 has only a new first picture: render its video.");
  } finally {
    await limit(page, 1e6); // null changes nothing
  }
  expect(errors).toEqual([]);
});

test("replaced, stale and read-only proposals; a new take that does not fit is named; the cut of another tab", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampRoom(page);
  const thread = await ask(page, dir, `${WICK}/v3`, "Give it a red floor");
  await propose(page, dir, thread, { ...ROOM, changes: { description: "A blue room." } }, "Blue.");
  await propose(page, dir, thread, ROOM, "Red is better.");
  let readOnly = true;
  let asked = 0;
  page.on("request", (req) => void (/\/olf\/recast/.test(req.url()) && (asked += 1)));
  await page.route("**/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: readOnly } });
  });
  await goTo(page, slug, WICK);
  await expect(state(card(page).first())).toHaveText("A newer proposal is in this thread");
  await expect(card(page).first().locator("button")).toHaveCount(0);
  const last = card(page).last();
  await expect(button(last, "copy")).toHaveText("Make a copy to render it");
  await expect(button(last, "price")).toHaveCount(0);
  await last.getByTestId("recast-shots").locator("summary").click();
  await expect(last.getByTestId("recast-row")).toHaveCount(3);
  await shoot(page, "read_only", button(last, "copy"));
  expect(asked).toBe(0);

  readOnly = false;
  await page.reload();
  await expect(button(last, "render")).toHaveText("Draw the new picture for $0");
  await settle(page);
  await button(last, "render").click();
  await expect(button(last, "render")).toHaveText("Render 3 shots for $0", { timeout: 60_000 });
  await settle(page);
  await button(last, "render").click();
  await expect(button(last, "use")).toBeVisible({ timeout: 60_000 });
  // One shot stays, with the reason; the other one is in the film.
  let answer: Record<string, unknown> | null = null;
  await page.route("**/olf/recast/use", async (route) => {
    if (answer) return route.fulfill(answer);
    const res = await route.fetch({ postData: { ...route.request().postDataJSON(), shots: [WICK] } });
    return route.fulfill({ response: res, json: { ...(await res.json()), left: [{ shot: BEAM, why: "its trim (1 s to 9 s) does not fit v6 (8 s long)" }] } });
  });
  answer = { status: 409, json: { detail: "The cut changed after you opened it. Look at the new cut, then try again" } };
  await button(last, "use").click();
  await expect(last.getByTestId("proposal-error")).toHaveText("Not saved: The cut changed after you opened it. Look at the new cut, then try again");
  expect(plays(dir, "e01", WICK, BEAM)).toEqual([`${WICK}/v3`, `${BEAM}/v5`]);
  answer = null;
  await settle(page);
  await button(last, "use").click();
  await expect(last.getByTestId("proposal-error")).toHaveText("Shot 12 keeps its take: its trim (1 s to 9 s) does not fit v6 (8 s long). Ask here for a trim that fits.");
  await expect(state(last)).toHaveText("3 of 3 ready, 1 in the film. The film still plays the old take of 1 shot.");
  await shoot(page, "left", state(last));
  // The director writes other words in the bible: the proposal is over, and its takes stay.
  const file = path.join(dir, "bible/locations/lamp-room/lamp-room.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("red floor", "green floor"));
  await expect(state(last)).toHaveText("Lamp room changed after this proposal. The new takes stay as drafts.");
  await expect(button(last, "price")).toHaveCount(0);
  await shoot(page, "stale", state(last));
  await page.unrouteAll({ behavior: "ignoreErrors" }); // the page still reads the show
  expect(errors.filter((line) => !/status of 409/.test(line))).toEqual([]);
  await page.unrouteAll({ behavior: "ignoreErrors" }); // the page still loads the show for the new words of the bible
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("44 px targets, no sideways scroll, dark and light", async ({ page }) => {
    test.setTimeout(180_000);
    const { dir, slug, errors } = await lampRoom(page);
    await propose(page, dir, await ask(page, dir, `${WICK}/v3`, "Give it a red floor"), ROOM, "A red floor.");
    await priced(page);
    await goTo(page, slug, WICK);
    const fits = async () => {
      await list(page); // the folded rows have no size
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const control of await card(page).locator("button, summary, select, label").all()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    };
    const themes = async (name: string, at: string) => {
      for (const theme of ["paper", "graphite"]) {
        await page.evaluate((next) => (next === "graphite" ? (document.documentElement.dataset.theme = next) : delete document.documentElement.dataset.theme), theme);
        await page.waitForTimeout(400); // the buttons fade to the new theme
        await shoot(page, `phone_${name}_${theme}`, button(page, at));
      }
    };
    await expect(button(page, "render")).toHaveText("Draw the new picture for $0.04");
    await settle(page);
    await fits();
    await themes("picture", "render");
    await button(page, "render").tap();
    await expect(button(page, "render")).toHaveText("Render 3 shots for $0.72", { timeout: 60_000 });
    await list(page);
    await row(page, BEAM).locator("label").tap(); // the whole row is the target
    await expect(button(page, "render")).toHaveText("Render 2 shots for $0.38");
    await fits();
    await themes("price", "render");
    await settle(page);
    await button(page, "render").tap();
    await expect(button(page, "use")).toBeVisible({ timeout: 60_000 });
    await expect(button(page, "price")).toHaveText("Price the shot left out"); // the press is over: no button changes now
    await fits();
    await themes("ready", "use");
    await row(page, WICK).getByTestId("recast-compare").tap();
    await expect(page.getByTestId("compare")).toContainText("v4 new");
    await expect(page.getByTestId("player-picture")).toBeInViewport();
    expect(errors).toEqual([]);
  });
});
