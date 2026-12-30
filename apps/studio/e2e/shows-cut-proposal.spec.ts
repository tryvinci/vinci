import { type Locator, type Page, expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, clips, lampOil, shots } from "./lamp-oil";
import { citeFrom, closeViewer } from "./cite";

/**
 * The card of another film that an agent proposes (COREPRODUC-1023): the changes in words, the preview on the page Full
 * cut, Use it and Undo, a new music with its price, and each case where nothing may be saved or paid. The agent is the
 * fake one of e2e/fake-cli, or a call to `/mcp`; the fake provider renders for $0, and `priced` puts a price on it. The
 * old Cut editor is not in the local Studio any more: what it had that no agent does is in **Export film**.
 */

// An open page asks for its show again and again: a route that answers after the end of a test would fail it.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const FIRST = "e01/s01/sh010/v1";
const card = (page: Page) => page.getByTestId("proposal");
const state = (root: Page | Locator) => root.getByTestId("proposal-state");
const button = (root: Page | Locator, name: string) => root.getByTestId(`proposal-${name}`);
const change = (page: Page) => page.getByTestId("proposal-change");
const previewing = (page: Page) => page.getByTestId("film-preview");
/** Wait until the card's button takes a press again (a double click is one press). */
const settle = (page: Page) => page.waitForTimeout(450);
const goTo = (page: Page, slug: string, at = "e01/cut") => page.goto(`/#shows/${slug}/direct/${at}`);
const file = (dir: string) => readFileSync(path.join(dir, "episodes/e01/episode.yaml"), "utf8");
/** The shots of the saved film, in order. */
const order = async (page: Page, dir: string) => (await clips(page, dir)).map((clip) => (clip.take as string).split("/").slice(1, 3).join("/"));
const shoot = async (page: Page, name: string) => void (await page.screenshot({ path: path.join(shots, `cut_${name}.png`) }));

/** Propose a film in a thread as an agent does. */
async function propose(page: Page, dir: string, thread: string, args: Record<string, unknown>, text = "The film is shorter now.") {
  const params = { name: "vinci.olf_cut", arguments: { path: dir, thread, propose: true, agent: "Cursor Agent", text, ...args } };
  const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
  expect(result.isError, result.content[0].text).toBeFalsy();
}
const all = Array.from({ length: 10 }, (_, clip) => ({ clip }) as Record<string, unknown>);
const PIANO = { kind: "music", description: "Slow piano, distant waves", duration: 10, start: 35 };

/** Write a note on the frame that the film shows, to the fake agent. */
async function note(page: Page, text: string) {
  await page.getByTestId("agent-menu").click();
  await page.locator('[data-testid="agent-option"][data-agent="cursor_agent"]').click();
  await citeFrom(page);
  await page.keyboard.type(text);
  await page.getByTestId("composer-send").click();
}

/** Put a price on the fake provider, as in shows-take.spec.ts. `asked`, `paid`: the prices, and the confirms that reached the engine. */
async function priced(page: Page, total: number) {
  const seen = { total, asked: 0, paid: 0, refused: 0 };
  await page.route("**/olf/film", async (route) => {
    const body = route.request().postDataJSON();
    if (body.dry_run) {
      seen.asked += 1;
      const res = await route.fetch();
      const plan = await res.json();
      if (plan.sounds) Object.assign(plan, { total: seen.total, sounds: plan.sounds.map((row: object, i: number) => ({ ...row, price: i ? 0 : seen.total })) });
      return route.fulfill({ response: res, json: plan });
    }
    if (body.max_total === undefined) return route.continue(); // no new sound: Use it, or Undo
    if (body.max_total < seen.total) {
      seen.refused += 1;
      return route.fulfill({ status: 400, json: { detail: `the price changed: these sounds cost $${seen.total}, more than the $${body.max_total} you confirmed. Check the price again` } });
    }
    seen.paid += 1;
    return route.continue();
  });
  return seen;
}

test("from the note to the film: a trim, its preview, use, undo (COREPRODUC-1023)", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const before = file(dir);
  await goTo(page, slug);
  await note(page, "Start two seconds later");
  await expect(card(page)).toContainText("Film · E01 · 0:45 → 0:43");
  await expect(change(page)).toHaveText("Shot 01 is 2 s shorter at its start");
  await expect(state(page)).toHaveText("Not in the film yet");
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:45.0");
  await shoot(page, "card");

  // Preview: the proposed film in the one viewer, with a mark at the change. It writes nothing.
  await button(page, "preview").click();
  await expect(previewing(page)).toContainText("Preview of the new film · 0:45 → 0:43. Nothing is saved.");
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:43.0");
  await expect(page.getByTestId("film-change")).toHaveCount(1);
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause"); // it plays
  await expect(page.getByTestId("direct-export")).toHaveCount(0); // an export makes the saved film
  await expect(button(page, "preview")).toHaveText("Stop preview");
  await shoot(page, "preview");
  expect(file(dir)).toBe(before);
  await page.getByTestId("film-back").click();
  await expect(previewing(page)).toHaveCount(0);
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:45.0");
  await expect(page.getByTestId("direct-export")).toBeVisible();

  // Use it, out of the preview: the page goes on with the saved film, and a double click is one press.
  await button(page, "preview").click();
  await expect(previewing(page)).toBeVisible();
  let load = () => {};
  const held = new Promise<void>((done) => (load = done));
  await page.route("**/olf/cut?*", (route) => held.then(() => route.continue()));
  await button(page, "use").dblclick();
  await expect(state(page)).toHaveText("✓ In the film");
  await expect(previewing(page)).toContainText("0:45 → 0:43. It is saved."); // while the page loads the saved film
  load();
  await expect(button(page, "use")).toHaveText("Undo");
  await expect(previewing(page)).toHaveCount(0);
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:43.0");
  await expect(page.getByTestId("direct-export")).toBeVisible();
  expect(file(dir)).toContain(`{ take: ${FIRST}, in: 2s, out: 5s }`);
  await shoot(page, "used");
  await settle(page);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("Not in the film yet");
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:45.0");
  expect(file(dir)).toBe(before);
  expect(errors).toEqual([]);
});

test("another order; the film changes in another place: the card says so, and the preview ends", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  await goTo(page, slug);
  await note(page, "Put Shot 05 before Shot 02");
  await expect(change(page)).toHaveText("Shot 05 plays before Shot 02");
  await expect(card(page)).toContainText("Film · E01 · 0:45");
  await button(page, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  expect((await order(page, dir)).slice(0, 4)).toEqual(["s01/sh010", "s01/sh050", "s01/sh020", "s01/sh030"]);

  // A newer proposal takes the place of the older one, which is quiet; what is in the film stays.
  await page.reload();
  await propose(page, dir, await ask(page, dir, FIRST, "Take out the shot at the gate"), { clips: all.filter((_, n) => n !== 3) }, "It goes on without the gate.");
  const row = page.locator('[data-testid="thread-row"][aria-expanded="false"]').filter({ hasText: "gate" });
  await row.click();
  const next = card(page).filter({ hasText: "goes out of the film" });
  await button(next, "preview").click();
  await expect(previewing(page)).toBeVisible();
  // Another window trims a clip: this card is from a film that is not there any more.
  const res = await page.request.patch(`${API}/cut`, { data: { path: dir, episode: "e01", clip: 0, fields: { out: 4 } } });
  expect(res.ok(), await res.text()).toBe(true);
  await expect(state(next)).toHaveText("The film changed since then");
  await expect(next.locator("button")).toHaveCount(0);
  await expect(previewing(page)).toHaveCount(0);
  await expect(page.locator("span.olf-direct-state")).toHaveText("10 clips · 0:44.0");
  await shoot(page, "stale");
  expect(errors).toEqual([]);
});

test("a press on an old card saves nothing: the engine refuses it with a sentence", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, FIRST, "Shorter"), { clips: all.slice(1) });
  await page.route("**/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const thread of body.threads) for (const one of thread.messages) if (one.proposal) one.proposal.state = "open"; // this window does not know it yet
    await route.fulfill({ response: res, json: body });
  });
  await goTo(page, slug);
  await expect(button(page, "use")).toBeVisible();
  expect((await page.request.patch(`${API}/cut`, { data: { path: dir, episode: "e01", clip: 0, fields: { out: 4 } } })).ok()).toBe(true);
  const saved = file(dir);
  await button(page, "use").click();
  await expect(page.getByTestId("proposal-error")).toHaveText(/^Not saved: The film changed since then/);
  await settle(page);
  await button(page, "preview").click();
  await expect(page.getByTestId("proposal-error")).toHaveText(/^The film changed since then/);
  await expect(previewing(page)).toHaveCount(0);
  expect(file(dir)).toBe(saved);
  expect(errors.filter((line) => !/status of 409/.test(line))).toEqual([]);
});

test("new music has its price: a higher one waits for a new press, two clicks pay once, and Undo keeps the sound", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const before = file(dir);
  const spend = await priced(page, 0.12);
  await goTo(page, slug);
  await note(page, "Slow piano under the end, quiet while they speak");
  await expect(change(page)).toHaveText("Slow piano, distant waves from 0:35, quieter under the words");
  await expect(button(page, "render")).toHaveText("Add for $0.12");
  await expect(button(page, "use")).toHaveCount(0);
  await expect(state(page)).toHaveText("Not in the film yet. Nothing is spent yet.");
  await shoot(page, "music");
  // The preview has a place for the sound, and says that it is not there yet.
  await button(page, "preview").click();
  await expect(previewing(page)).toBeVisible();
  await expect(page.locator(".olf-sound.is-music")).toHaveCount(1);
  await shoot(page, "music_preview");

  spend.total = 0.2;
  await settle(page);
  await button(page, "render").click();
  await expect(button(page, "render")).toHaveText("Add for $0.20");
  await expect(page.getByTestId("proposal-error")).toHaveText("The price went up from $0.12 to $0.20. Nothing was rendered.");
  expect(spend).toMatchObject({ paid: 0, refused: 1 });
  expect(file(dir)).toBe(before);
  await settle(page);
  await button(page, "render").dblclick();
  await expect(state(page)).toHaveText("✓ In the film", { timeout: 30_000 });
  expect(spend).toMatchObject({ paid: 1, refused: 1 });
  expect(file(dir)).toMatch(/audio:\n +- \{ take: e01\/cue\/\S+, start: 35s, volume: 0.6, duck_under_dialogue: true \}/);
  await expect(page.locator(".olf-sound.is-music")).toHaveCount(1);
  await expect(previewing(page)).toHaveCount(0);
  await shoot(page, "music_used");

  await settle(page);
  await button(page, "use").click();
  await expect(button(page, "use")).toHaveText("Use it"); // the sound is made: it has no price again
  expect(file(dir)).not.toContain("\naudio:"); // the made sound stays under `cues`
  await settle(page);
  await button(page, "use").click();
  await expect(state(page)).toHaveText("✓ In the film");
  expect(spend.paid).toBe(1);
  expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
});

test("the button of a new card is in view, also when its price comes after it (COREPRODUC-1073)", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await priced(page, 0.12);
  const thread = await ask(page, dir, FIRST, Array.from({ length: 40 }, (_, n) => `Line ${n + 1} of a long note.`).join("\n"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await goTo(page, slug, `thread/${thread}`);
  const talk = page.getByTestId("talk");
  const below = () => talk.evaluate((el) => (el.scrollHeight > el.clientHeight ? Math.round(el.scrollHeight - el.scrollTop - el.clientHeight) : -1));
  await expect.poll(below).toBe(0); // the talk is longer than its place, and it is at its end
  await propose(page, dir, thread, { audio: [PIANO] }, "A slow piano comes in.");
  await expect(button(page, "render")).toHaveText("Add for $0.12");
  await expect(button(page, "render")).toBeInViewport({ ratio: 1 });
  expect(await below()).toBe(0);
  // A person who reads higher up stays there.
  await talk.evaluate((el) => { el.scrollTop = 0; });
  await propose(page, dir, thread, { audio: [{ ...PIANO, start: 30 }] }, "It comes in earlier.");
  await expect(card(page)).toHaveCount(2);
  expect(await talk.evaluate((el) => el.scrollTop)).toBe(0);
  expect(errors).toEqual([]);
});

test("a sound that was not made: the reason, the film as it was, and one more try", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const before = file(dir);
  await propose(page, dir, await ask(page, dir, FIRST, "Slow piano"), { audio: [PIANO] }, "A slow piano for the end.");
  const limit = (over: number) => page.request.patch("/vinci-api/settings", { data: { require_approval_over: over } });
  expect((await limit(-1)).ok()).toBe(true);
  try {
    await goTo(page, slug);
    await expect(button(page, "render")).toHaveText("Add for $0");
    await settle(page);
    await button(page, "render").click();
    await expect(state(page)).toContainText("over a spend limit");
    await button(page, "cost").click();
    await expect(page).toHaveURL(/#cost\/\w+/);
    await page.request.post(`/vinci-api/runs/${page.url().split("#cost/")[1]}/cancel`);
    await goTo(page, slug);
    await expect(state(page)).toHaveText("The sound was not made: You cancelled the render. The film is as it was.");
    await expect(button(page, "render")).toHaveText("Add for $0");
    await shoot(page, "failed");
    expect(file(dir)).toBe(before);
  } finally {
    await limit(1e6); // null changes nothing
  }
  await settle(page);
  await button(page, "render").click();
  await expect(state(page)).toHaveText("✓ In the film", { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test("an answer that stops half way brings no word that nothing was spent", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, FIRST, "Slow piano"), { audio: [PIANO] }, "A slow piano for the end.");
  await priced(page, 0.12);
  let answer = { status: 503, body: JSON.stringify({ detail: "Vinci does not answer." }) };
  await page.route("**/olf/film", (route) => (route.request().postDataJSON().dry_run ? route.fallback() : route.fulfill({ contentType: "application/json", ...answer })));
  await goTo(page, slug);
  for (const words of ["Vinci does not answer.", "The answer stopped half way. Reload to see what is there now."]) {
    await expect(button(page, "render")).toHaveText("Add for $0.12");
    await settle(page);
    await button(page, "render").click();
    await expect(card(page)).toContainText(words);
    await expect(state(page)).toHaveText("Not in the film yet");
    await expect(button(page, "render")).toHaveCount(0);
    answer = { status: 200, body: '{"proposal": {"st' };
    await button(page, "price").click();
  }
  await expect(button(page, "render")).toHaveText("Add for $0.12"); // the last price is here before the page closes
  expect(errors.filter((line) => !/status of 503/.test(line))).toEqual([]);
});

test("a note on a shot or about the whole show: Preview opens the page Full cut, and to leave it ends the preview", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const thread = await ask(page, dir, FIRST, "The start is slow");
  await propose(page, dir, thread, { clips: [{ clip: 0, in: 2, out: 5 }, ...all.slice(1)] });
  await goTo(page, slug, "e01/s01/sh010");
  await button(page, "preview").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
  await expect(previewing(page)).toBeVisible();
  await expect(card(page)).toBeVisible(); // the conversation came along
  await page.getByTestId("direct-back").click();
  await page.getByTestId("plan-play").click();
  await expect(page.getByTestId("cut-clip")).toHaveCount(10);
  await expect(previewing(page)).toHaveCount(0);

  await goTo(page, slug, `thread/${thread}`);
  await button(page, "preview").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
  await expect(previewing(page)).toBeVisible();
  await expect(card(page)).toBeVisible();
  expect(errors).toEqual([]);
});

test("an ad campaign and a movie: the card has their words, and no code of an episode (COREPRODUC-1013)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await lampOil(page);
  await propose(page, dir, await ask(page, dir, FIRST, "The start is slow"), { clips: [{ clip: 0, in: 2, out: 5 }, ...all.slice(1)] });
  const show = path.join(dir, "bible/show.yaml");
  const plain = readFileSync(show, "utf8");
  const names = "levels: { season: { one: Campaign, many: Campaigns }, episode: { one: Film, many: Films } }";
  for (const [template, title] of [[`template: ad@1, ${names}`, "Film · Lamp Oil · 0:45 → 0:43"], ["template: movie@1", "Film · 0:45 → 0:43"]]) {
    writeFileSync(show, `${plain.trimEnd()}\nextensions: { vinci: { ${template} } }\n`);
    await goTo(page, slug);
    await expect(page.getByTestId("cut-clip")).toHaveCount(10); // WebKit reports a script that a reload stops
    await page.reload();
    await expect(card(page)).toContainText(title);
    await button(page, "preview").click();
    await expect(previewing(page)).toContainText("0:45 → 0:43");
    await expect(page.locator(".olf-review")).not.toContainText(/E01|episode/i);
    await shoot(page, `words_${template.slice(10, 12)}`);
  }
  expect(errors).toEqual([]);
});

test("the Cut editor is gone: its address opens the full cut, and Export film has the preview files", async ({ page }) => {
  test.setTimeout(180_000);
  const { slug, errors } = await lampOil(page);
  await page.goto(`/#shows/${slug}/cut/e01`);
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "cut");
  await expect(page).toHaveURL(new RegExp(`${slug}/direct/e01/cut$`));
  await page.getByTestId("show-more").click();
  await expect(page.getByRole("menuitem", { name: /cut editor/i })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("viewer-more").click();
  await expect(page.getByRole("menuitem", { name: /editor/i })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.getByTestId("direct-export").click();
  const dialog = page.getByTestId("export-dialog");
  await expect(dialog.getByTestId("previs-sheet")).toBeHidden();
  await dialog.getByText("More", { exact: true }).click();
  await dialog.getByTestId("previs-sheet").click();
  const link = dialog.getByTestId("previs-open-sheet");
  await expect(link).toBeVisible({ timeout: 60_000 });
  expect((await page.request.get(String(await link.getAttribute("href")))).headers()["content-type"]).toBe("application/pdf");
  await dialog.getByTestId("previs-sheet").scrollIntoViewIfNeeded();
  await shoot(page, "previews");
  await page.route("**/olf/previs", (route) => route.fulfill({ status: 400, json: { detail: "no shots to draw" } }), { times: 1 });
  await dialog.getByTestId("previs-animatic").click();
  await expect(dialog.getByTestId("previs-error")).toHaveText("no shots to draw");
  await expect(link).toBeVisible(); // the file of before is still there
  expect(errors.filter((line) => !/status of 4/.test(line))).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("44 px targets, no sideways scroll, and Preview brings the picture", async ({ page }) => {
    test.setTimeout(180_000);
    const { dir, slug, errors } = await lampOil(page);
    await priced(page, 0.12);
    await propose(page, dir, await ask(page, dir, FIRST, "Shorter, with a piano"), { clips: [{ clip: 0, in: 2, out: 5 }, ...all.slice(1, 9), { clip: 9, transition: "fade" }], audio: [PIANO] });
    await goTo(page, slug);
    await closeViewer(page);
    await expect(button(page, "render")).toHaveText("Use it for $0.12");
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const control of await card(page).locator("button").all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await button(page, "render").scrollIntoViewIfNeeded();
    await shoot(page, "phone_card");
    await button(page, "preview").tap(); // it opens the drawer: a press on the bar here would close it again
    await expect(previewing(page)).toBeInViewport();
    await expect(page.getByTestId("player-picture")).toBeInViewport();
    expect(Math.round((await page.getByTestId("film-back").boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await shoot(page, "phone_preview");
    await page.getByTestId("film-back").tap();
    await expect(previewing(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
