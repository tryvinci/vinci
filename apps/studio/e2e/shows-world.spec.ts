import { type Page, expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, lampOil, shots, showKey } from "./lamp-oil";

/**
 * World (COREPRODUC-1024): the characters, places, things and the look of a show as cards, the page of each one, and
 * the talk about it. The fake agent of e2e/fake-cli answers; the fake provider draws for $0, and `priced` puts a price on it.
 */

const at = (slug: string, place = "") => `/#shows/${slug}/world${place ? `/${place}` : ""}`;
const wcard = (page: Page, id: string) => page.locator(`.w-card[data-id="${id}"]`);
const proposal = (page: Page) => page.getByTestId("proposal");
/** A button that pays takes no press in its first moment. */
const settle = (page: Page) => page.waitForTimeout(450);
const picture = (page: Page, name: string) => page.screenshot({ path: path.join(shots, `world_${name}.png`) });

/** Choose the fake agent, or none. */
async function choose(page: Page, agent = "claude_code") {
  await page.getByTestId("agent-menu").click();
  await page.locator(`[data-testid="agent-option"][data-agent="${agent}"]`).click();
}
async function say(page: Page, words: string) {
  await page.getByTestId("composer-text").fill(words);
  await page.getByTestId("composer-send").click();
}

/** Put $0.04 on each picture of `POST /olf/cast`; `paid`: the entries of each confirm; `hold`: how long a drawing takes. */
async function priced(page: Page, hold = 0) {
  const seen = { paid: [] as string[][] };
  await page.route("**/olf/cast", async (route) => {
    const body = route.request().postDataJSON();
    if (!body.dry_run) {
      seen.paid.push(body.entries);
      if (hold) await new Promise((done) => setTimeout(done, hold));
      return route.continue();
    }
    const res = await route.fetch();
    const plan = await res.json();
    for (const row of plan.characters) row.amount = 0.04;
    return route.fulfill({ response: res, json: { ...plan, total: 0.04 * plan.characters.length } });
  });
  return seen;
}
/** Take the pictures of an entry away, as when a person moves them. */
function lose(dir: string, entry: string): string[] {
  const home = path.join(dir, "bible", entry);
  return readdirSync(home).filter((name) => /\.(png|jpe?g|webp)$/.test(name)).map((name) => (rmSync(path.join(home, name)), name));
}
/** A show with this many entries, from the characters of Lamp Oil. */
function many(dir: string, count: number) {
  for (let i = 0; i < count; i += 1) {
    const home = path.join(dir, `bible/characters/person-${i}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, `person-${i}.yaml`), `id: char/person-${i}\nname: Person ${i}\ndescription: Someone with a hat of colour ${i}.\n`);
  }
}

test("the door, the cards, an entry, its shot, and Back to each of them", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await page.goto(`/#shows/${slug}/direct/e01`);
  await page.getByTestId("world-door").click();
  await expect(page).toHaveURL(/\/world$/);
  await expect(page.getByTestId("world-card")).toHaveCount(9); // 2 characters, 3 places, 3 things and the look
  await expect(wcard(page, "char/mira")).toContainText("Character · 8 shots");
  await expect(wcard(page, "prop/oil-can").locator(".olf-gcard-ph")).toContainText("oil can");
  await picture(page, "grid");
  await wcard(page, "char/mira").getByTestId("world-card").click();
  const entry = page.getByTestId("world-entry");
  await expect(entry.getByRole("heading", { name: "Mira" })).toBeFocused();
  await expect(page.getByTestId("world-shot")).toHaveCount(8);
  await expect(page.getByTestId("world-voice")).toContainText("“");
  await picture(page, "entry");

  // A side of the picture, some words and the voice go in the note, and the thread keeps them.
  await page.getByTestId("world-side").nth(2).click();
  await page.getByTestId("world-word").filter({ hasText: "coat" }).click();
  await page.getByTestId("world-voice").getByTestId("world-word").click();
  await expect(page.locator(".olf-composer .olf-cite-row li")).toHaveText([/Mira, from the side/, /coat/, /Mira's voice/]);
  await say(page, "Is this all right?");
  await expect(page.locator(".olf-message").first()).toContainText("Mira, from the side");

  await page.getByTestId("world-shot").nth(1).click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", /e01\//);
  const shot = page.url();
  await page.getByTestId("direct-back").first().click(); // the shot was opened from Mira
  await expect(entry.getByRole("heading", { name: "Mira" })).toBeVisible();
  await page.goto(shot);
  await page.getByTestId("shot-name").filter({ hasText: "Tomas" }).click();
  await expect(entry.getByRole("heading", { name: "Tomas" })).toBeVisible();
  await page.getByTestId("direct-back").first().click();
  await expect(page).toHaveURL(shot);

  // The addresses of the old pages.
  for (const [old, now] of [["bible/char/mira", "world/char/mira"], ["bible/voice/tomas", "world/char/tomas"], ["issues", "world"]]) {
    await page.goto(`/#shows/${slug}/${old}`);
    await expect(page).toHaveURL(new RegExp(`/${now}$`));
  }
  expect(errors).toEqual([]);
});

test("only the keyboard: the cards, an entry, its words and Back", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await page.goto(at(slug));
  await wcard(page, "char/mira").locator(".olf-gcard").focus();
  await page.keyboard.press("ArrowRight");
  await expect(wcard(page, "char/tomas").locator(".olf-gcard")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(wcard(page, "char/tomas").locator(".olf-gcard")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("world-entry").getByRole("heading", { name: "Tomas" })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("world-entry").getByRole("heading", { name: "Mira" })).toBeVisible();
  await page.getByTestId("world-word").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("composer-text")).toBeFocused();
  await expect(page.locator(".olf-composer .olf-cite-row li")).toHaveCount(1);
  await page.getByTestId("direct-back").first().press("Enter");
  await expect(wcard(page, "char/mira").locator(".olf-gcard")).toBeFocused();
  expect(errors).toEqual([]);
});

test("Draw pays once for the entries that a shot uses, and a second window says that it draws", async ({ page, context }) => {
  const { dir, slug, errors } = await lampOil(page);
  const spend = await priced(page, 3000);
  await page.goto(at(slug));
  const draw = page.getByTestId("world-draw");
  await expect(draw).toHaveText("Draw 2 pictures$0.08");
  await picture(page, "draw");
  await settle(page);
  await draw.dblclick();
  await expect(page.getByTestId("world-drawing")).toBeVisible();
  await expect(wcard(page, "prop/matches")).toContainText("Drawing");
  await wcard(page, "prop/oil-can").getByTestId("world-card").click();
  await expect(page.getByTestId("world-entry").getByTestId("world-drawing")).toBeVisible(); // the work goes on over a change of the page
  await expect(page.getByTestId("world-entry").locator(".w-frame img")).toBeVisible({ timeout: 30_000 });
  expect(spend.paid).toEqual([["prop/matches", "prop/oil-can"]]);
  await page.goto(at(slug));
  await expect(draw).toHaveCount(0); // nothing is left to draw
  const second = await context.newPage();
  await second.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
  await second.goto(at(slug, "prop/matches"));
  await expect(second.locator(".w-frame img")).toBeVisible();
  expect(readdirSync(path.join(dir, "bible/props/matches")).some((name) => /^main.*\.png$/.test(name))).toBe(true);
  await second.close();
  expect(errors).toEqual([]);
});

test("a new look in two steps: the words, one picture, the shots", async ({ page }) => {
  test.setTimeout(180_000);
  const { dir, slug, errors } = await lampOil(page);
  const lamp = path.join(dir, "episodes/e01/scenes/s03.yaml"); // its last shot renders on this computer, for a minute and more: not here
  writeFileSync(lamp, readFileSync(lamp, "utf8").replace(", render: engine", ""));
  await page.goto(at(slug, "char/mira"));
  await choose(page);
  await say(page, "Give her a yellow coat");
  await expect(proposal(page)).toContainText("New look", { timeout: 30_000 });
  await expect(page.getByTestId("proposal-change").locator("s")).toContainText("navy duffle coat");
  await expect(page.getByTestId("proposal-change").locator("b")).toContainText("yellow raincoat");
  await expect(page.getByTestId("world-look")).toHaveCount(0); // one picture: no choice
  const press = page.getByTestId("proposal-render");
  await expect(press).toContainText("Draw the new picture");
  await settle(page);
  await press.click();
  await expect(page.getByTestId("proposal-state")).toHaveText("Nothing is in the film yet.", { timeout: 30_000 });
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNew$/i, /Navy duffle coatNow$/]);
  await expect(page.getByTestId("world-look").first()).toHaveAttribute("aria-pressed", "true"); // the new one is on screen at once
  await picture(page, "look_drawn");
  await page.getByTestId("world-look").nth(1).click();
  await expect(page.getByTestId("world-look").nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(press).toContainText("Render 8 shots");
  await settle(page);
  await press.click();
  await expect(page.getByTestId("proposal-use")).toHaveText("Use all in film", { timeout: 90_000 });
  await page.getByTestId("proposal-use").click();
  await expect(page.getByTestId("proposal-use")).toHaveText("Undo all", { timeout: 30_000 }); // the looks change before it: it still says "Saving…"
  await expect(page.getByTestId("world-look").first()).toHaveText(/Now$/);
  await expect(page.getByTestId("world-look").nth(1)).toHaveText(/Before$/);
  await expect(page.locator(".w-word", { hasText: "navy duffle coat" })).toBeVisible(); // the old picture is still on screen, with its own words
  await page.getByTestId("world-look").first().click();
  await expect(page.locator(".w-word.is-new")).toContainText("yellow raincoat");
  await picture(page, "look_film");

  // Undo all gives the film its old takes. The entry keeps the new look, and the page says so; one press puts the old one back.
  const mira = path.join(dir, "bible/characters/mira/mira.yaml");
  await settle(page);
  await page.getByTestId("proposal-use").click();
  await expect(page.getByTestId("proposal-use")).toHaveText("Use all in film");
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNow$/i, /Navy duffle coatBefore$/]);
  expect(readFileSync(mira, "utf8")).toContain("raincoat");
  await expect(proposal(page).getByTestId("look-back")).toContainText("New shots get the bright yellow raincoat now.");
  await picture(page, "look_undone");
  await page.getByTestId("world-look").nth(1).click(); // the page of the entry says it beside the old picture too
  const back = page.getByTestId("world-entry").getByTestId("look-back-put");
  await expect(back).toHaveText("Put the navy duffle coat back");
  await settle(page);
  await back.click();
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNew$/i, /Navy duffle coatNow$/]);
  await expect(page.getByTestId("world-look").nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("look-back")).toHaveCount(0);
  await expect(page.locator(".w-word", { hasText: "navy duffle coat" })).toBeVisible();
  expect(readFileSync(mira, "utf8")).toContain("navy duffle coat");
  // The link saves the picture on screen.
  for (const [n, file] of [[1, "sheet.png"], [0, "/file"]] as const) {
    await page.getByTestId("world-look").nth(n).click();
    await page.getByTestId("world-more").click();
    await expect(page.getByTestId("world-save")).toHaveAttribute("href", new RegExp(file.replace(".", "\\.")));
    await expect(page.getByTestId("world-save")).toHaveAttribute("download", "Mira.png");
    await page.keyboard.press("Escape");
  }
  // The old look while the film plays the new takes: the card says it, and one press brings the new one again.
  await settle(page);
  await proposal(page).getByTestId("proposal-use").click();
  await expect(proposal(page).getByTestId("proposal-use")).toHaveText("Undo all");
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNow$/i, /Navy duffle coatBefore$/]);
  await page.getByTestId("world-look").nth(1).click();
  await settle(page);
  await back.click();
  await expect(proposal(page).getByTestId("look-back")).toContainText("New shots get the navy duffle coat now.");
  await settle(page);
  await proposal(page).getByRole("button", { name: "Put the bright yellow raincoat back" }).click();
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNow$/i, /Navy duffle coatBefore$/]);
  await settle(page);
  await proposal(page).getByTestId("proposal-use").click(); // Undo all
  await expect(proposal(page).getByTestId("proposal-use")).toHaveText("Use all in film");
  await settle(page);
  await proposal(page).getByRole("button", { name: "Put the navy duffle coat back" }).click();
  await expect(page.getByTestId("world-look")).toHaveText([/yellow raincoatNew$/i, /Navy duffle coatNow$/]);
  await page.goto(`/#shows/${slug}/direct/e01`);
  await expect(page.getByTestId("direct-card").first()).toBeVisible();
  // Each shot is as before, also the one that has drafts only: it waits with the draft of this look. The last one changed at the start of this test.
  await expect(page.getByTestId("direct-card").filter({ hasText: "Stale" })).toHaveText([/First light/]);
  await expect(page.getByTestId("direct-card").filter({ hasText: "Up the iron stair" })).toContainText("Unapproved take");
  expect(errors).toEqual([]);
});

test("a drawing says first which shots it makes out of date, and the grid then marks as many", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  const stale = page.getByTestId("direct-card").filter({ hasText: "Stale" });
  await page.goto(`/#shows/${slug}/direct/e01`);
  await expect(page.getByTestId("direct-card").first()).toBeVisible();
  await expect(stale).toHaveCount(0);
  await page.goto(at(slug, "prop/oil-can"));
  await expect(page.getByTestId("world-aged")).toHaveText(/^7 shots show it\. Your film stays as it is/);
  await page.goto(at(slug));
  const aged = page.getByTestId("world-stage").getByTestId("world-aged");
  await expect(aged).toHaveText("7 shots show them. Your film stays as it is, and these shots are marked as out of date.");
  await picture(page, "aged");
  await expect(page.getByTestId("world-draw")).toHaveAttribute("aria-disabled", "false");
  await settle(page);
  await page.getByTestId("world-draw").click();
  await expect(page.getByTestId("world-draw")).toHaveCount(0, { timeout: 30_000 });
  await expect(aged).toHaveCount(0);
  await page.goto(`/#shows/${slug}/direct/e01`);
  await expect(stale).toHaveCount(7);
  expect(errors).toEqual([]);
});

test("no agent on this computer: each message field says so, with a prompt for the person's own agent", async ({ page }) => {
  await page.route("**/vinci-api/olf/agents", (route) => route.fulfill({ json: { agents: [] } }));
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (words: string) => void ((window as unknown as { copied: string }).copied = words) } }));
  const { dir, slug, errors } = await lampOil(page);
  const none = page.getByTestId("composer-no-agent");
  for (const [place, about] of [["direct/e01/cut", "the full cut"], ["direct/thread/new", ""], ["world/char/mira", "Mira"]]) {
    await page.goto(`/#shows/${slug}/${place}`);
    await expect(none).toContainText("Install Claude Code, Codex, Cursor Agent or OpenCode");
    await page.getByTestId("composer-text").fill("Make it warmer");
    await page.getByTestId("composer-copy-prompt").click();
    await expect(page.getByTestId("composer-copy-prompt")).toHaveText("Copied");
    const words = await page.evaluate(() => (window as unknown as { copied: string }).copied);
    expect(words).toContain(dir);
    expect(words).toContain("What I want: Make it warmer");
    if (about) expect(words).toContain(`I look at ${about}.`);
    await page.getByTestId("composer-text").fill("");
  }
  // One is there and not set up: the line names it, and the menu has it.
  await page.unroute("**/vinci-api/olf/agents");
  await page.route("**/vinci-api/olf/agents", (route) => route.fulfill({ json: { agents: [{ id: "codex", name: "Codex", ready: false, package: "x@1.0.0" }] } }));
  await page.reload();
  await expect(none).toContainText("Codex is on this computer, but it is not set up.");
  expect(errors).toEqual([]);
});

test("someone new comes in with words only, gets a picture, and goes again", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await page.goto(at(slug));
  await choose(page);
  await say(page, "Add a grumpy cat that follows Mira");
  await expect(proposal(page)).toContainText("New character · Soot", { timeout: 30_000 });
  await expect(page.getByTestId("proposal-state")).toHaveText("In no shot yet.");
  await expect(wcard(page, "char/soot")).toContainText("New character · no picture yet");
  await expect(page.getByTestId("world-stage").getByTestId("world-draw")).toHaveCount(0); // one question at a time
  await picture(page, "cat");
  await settle(page);
  await proposal(page).getByTestId("world-draw").click();
  await expect(wcard(page, "char/soot").locator("img")).toBeVisible({ timeout: 30_000 });
  await expect(wcard(page, "char/soot")).toContainText("in no shot yet");
  await page.getByTestId("thread-reply").click();
  await say(page, "Take him out");
  await expect(page.getByTestId("step-card")).toContainText("Delete Soot?", { timeout: 30_000 }); // only the press deletes
  await expect(wcard(page, "char/soot")).toBeVisible();
  await picture(page, "delete");
  await settle(page);
  await page.getByTestId("step-yes").click();
  await expect(wcard(page, "char/soot")).toHaveCount(0, { timeout: 30_000 });
  expect(existsSync(path.join(dir, "bible/characters/soot/soot.yaml"))).toBe(false);
  await expect(page.getByTestId("proposal-state")).toHaveText("Not in the show any more.");
  expect(errors).toEqual([]);
});

test("with no agent: a picture of the person, and a recording with its one question", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const file = path.join(dir, "bible/characters/tomas/tomas.yaml");
  const before = readFileSync(file, "utf8");
  const png = readFileSync(path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch/bible/characters/mira/sheet.png"));
  const asked: string[] = [];
  page.on("request", (req) => void (/voice\/clone/.test(req.url()) && asked.push(req.url())));
  await page.goto(at(slug, "char/tomas"));
  await choose(page, "");
  await page.getByTestId("composer-files").setInputFiles({ name: "him.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".olf-composer").getByTestId("file-remove")).toBeVisible();
  await page.getByTestId("composer-send").click();
  const use = page.getByTestId("world-use-picture");
  await expect(use).toHaveText("Use it as Tomas");
  await expect(page.getByTestId("proposal-state")).toHaveText(/^\d shots show it\. Your film stays as it is, and these shots are marked as out of date\.$/);
  const told = Number((await page.getByTestId("proposal-state").innerText()).match(/^\d+/)?.[0]);
  expect(readFileSync(file, "utf8")).toBe(before);
  await use.dblclick();
  await expect(use).toHaveText("Undo"); // the second press of a double click is no Undo
  await expect(page.getByTestId("proposal-state")).toHaveText("This is Tomas now. New takes follow it.");
  expect(told).toBeGreaterThan(0);
  await picture(page, "given");
  await settle(page);
  await use.click();
  await expect(use).toHaveText("Use it as Tomas");
  expect(readFileSync(file, "utf8")).toBe(before);

  await page.getByTestId("composer-files").setInputFiles({ name: "me.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF") });
  const question = page.getByTestId("voice-question");
  await expect(question).toContainText("Whose voice is this?");
  await page.getByTestId("voice-copy").click({ force: true }); // no answer yet
  await page.getByTestId("voice-whose").nth(2).click();
  await expect(question).toContainText("Vinci does not copy this voice.");
  await expect(page.getByTestId("voice-copy")).toHaveCount(0);
  await picture(page, "voice_no");
  expect(asked).toEqual([]);
  await page.getByTestId("voice-whose").nth(0).click();
  await page.getByTestId("voice-copy").click();
  await expect(page.getByTestId("voice-error")).toContainText("ElevenLabs");
  await expect(page.getByTestId("voice-connect")).toBeVisible();
  expect(asked).toHaveLength(1);
  await page.getByTestId("voice-away").click();
  await expect(question).toHaveCount(0);
  await page.goto(at(slug));
  await page.getByTestId("composer-files").setInputFiles({ name: "me.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF") });
  await expect(page.getByTestId("world-refused")).toHaveText("Open a character first, then add the recording.");
  expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
});

test("a lost picture and a file that does not read: the dots, the words, and the way out", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const file = path.join(dir, "bible/locations/lamp-room/lamp-room.yaml");
  const good = readFileSync(file, "utf8");
  // Its bytes are new, so no copy of it is on this computer (a render of another test keeps one).
  const [photo, lock] = [path.join(dir, "bible/locations/cliff-path/background.png"), path.join(dir, "assets/lock.yaml")];
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const [old, now] = [readFileSync(photo), Buffer.concat([readFileSync(photo), Buffer.from(dir)])];
  writeFileSync(photo, now);
  writeFileSync(lock, readFileSync(lock, "utf8").replaceAll(sha(old), sha(now)));
  const [name] = lose(dir, "locations/cliff-path");
  writeFileSync(file, `${good}broken: [\n`);
  await page.goto(`/#shows/${slug}/direct/e01`);
  await expect(page.getByRole("button", { name: "World, something is wrong" })).toBeVisible();
  await expect(page.getByTestId("shows-health")).toHaveCount(0); // each fault has its place: no red pill
  await page.getByTestId("world-door").click();
  await expect(wcard(page, "loc/cliff-path")).toContainText("Picture is gone");
  await expect(wcard(page, "loc/lamp-room")).toContainText("Vinci cannot read it");
  await expect(page.getByTestId("world-loose")).toHaveCount(0);
  await picture(page, "faults");
  await wcard(page, "loc/lamp-room").getByTestId("world-card").click();
  await expect(page.getByTestId("world-frame")).toContainText("Vinci cannot read Lamp room");
  await expect(page.getByTestId("world-give")).toHaveCount(0);
  await expect(page.getByTestId("world-repair")).toHaveText("Ask Claude Code to repair it"); // none is chosen: the first one
  // With no agent on the computer, the person's own agent gets what is wrong.
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void ((window as { copied?: string }).copied = text) } }));
  await page.route("**/vinci-api/olf/agents*", (route) => route.fulfill({ json: { agents: [] } }));
  await page.reload();
  await page.getByTestId("world-copy-repair").click();
  await expect(page.getByTestId("world-copy-repair")).toHaveText("Copied");
  await expect(page.getByTestId("world-repair")).toHaveCount(0);
  expect(await page.evaluate(() => (window as { copied?: string }).copied)).toMatch(/ has errors\. Repair its files.*\n- bible\/locations\/lamp-room\/lamp-room\.yaml: cannot read/);
  await page.unroute("**/vinci-api/olf/agents*");
  await page.reload();
  await choose(page);
  await page.getByTestId("world-repair").click();
  await expect(page.locator(".w-frame img")).toBeVisible({ timeout: 30_000 });
  expect(readFileSync(file, "utf8")).toBe(good);
  // The words that went are in the talk, one time: the text of the repair is the agent's answer.
  await expect(page.getByTestId("thread")).toContainText("I took out a line that was not finished.");
  await expect(page.getByTestId("thread")).toContainText("Words that go: broken.");
  await expect(page.getByTestId("thread")).not.toContainText("The file is right again.");

  // The picture: the agent finds no copy, and the person gives one.
  await page.goto(at(slug, "loc/cliff-path"));
  await expect(page.getByTestId("world-frame")).toContainText("The picture of Cliff path is gone");
  await picture(page, "gone");
  await page.getByTestId("world-repair").dblclick();
  await expect(page.getByText("I found no copy on this computer. Do you have the picture?")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("thread")).toHaveCount(1);
  await page.getByTestId("world-file").setInputFiles({ name: "path.png", mimeType: "image/png", buffer: readFileSync(path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch/bible/characters/mira/sheet.png")) });
  await page.getByTestId("world-use-picture").click();
  await expect(page.locator(".w-frame img")).toBeVisible();
  await expect(page.getByTestId("world-door")).toHaveCount(0);
  expect(name).toBeTruthy();

  // An error with no card: World names it, with a prompt for an agent that can write files.
  const scene = path.join(dir, "episodes/e01/scenes/s02.yaml");
  const kept = `${scene}.kept`;
  renameSync(scene, kept);
  writeFileSync(scene, "id: e01/s02\nshots: [\n");
  await page.goto(at(slug));
  await expect(page.getByTestId("world-loose")).toContainText("No take can render");
  await picture(page, "loose");
  renameSync(kept, scene);
  await expect(page.getByTestId("world-loose")).toHaveCount(0, { timeout: 15_000 });
  expect(errors).toEqual([]);
});

test("sixty entries come in groups with a search; a show with one entry has one card", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  many(dir, 52);
  await page.goto(at(slug));
  await expect(page.getByTestId("world-group")).toHaveCount(4);
  await expect(page.getByTestId("world-card")).toHaveCount(8 + 3 + 3 + 1);
  await expect(wcard(page, "char/mira")).toBeVisible(); // the most used first
  await expect(page.getByTestId("world-draw")).toContainText("Draw 2 pictures"); // not the 52 that no shot uses
  await picture(page, "many");
  await page.getByTestId("world-all").first().click();
  await expect(page.getByTestId("world-card")).toHaveCount(54 + 3 + 3 + 1);
  await page.getByTestId("world-find").click();
  await page.getByTestId("world-find-field").fill("colour 41");
  await expect(page.getByTestId("world-card")).toHaveCount(1);
  await page.getByTestId("world-card").click();
  await page.getByTestId("direct-back").first().click();
  await expect(page.getByTestId("world-find-field")).toHaveValue("colour 41"); // Back keeps the search
  await page.getByTestId("world-find-field").fill("nobody");
  await expect(page.getByTestId("world-none")).toHaveText("Nothing has this name.");
  await page.getByTestId("world-find-field").press("Escape");
  await expect(page.getByTestId("world-find")).toBeFocused();

  const made = await page.request.post(`${API}/new`, { data: { title: "One Person", character: { name: "Ada", description: "A tall woman in a grey coat." }, script: "INT. ROOM - DAY\n\nAda opens the door." } });
  expect(made.ok(), await made.text()).toBe(true);
  const one = String((await made.json()).path);
  await page.goto(at(`${path.basename(one)}-${showKey(one)}`));
  await expect(wcard(page, "char/ada")).toContainText("A tall woman in a grey coat.");
  await expect(page.getByTestId("world-all")).toHaveCount(0);
  await expect(page.getByTestId("world-find")).toHaveCount(0);
  await picture(page, "one");
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("the pictures are the page, a hold puts a card in the note, and one bar opens the talk", async ({ page }) => {
    const { slug, errors } = await lampOil(page);
    await page.goto(at(slug));
    const card = wcard(page, "char/tomas");
    const box = (await card.boundingBox())!;
    const cdp = await page.context().newCDPSession(page).catch(() => null); // Chromium only
    if (cdp) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 60, y: box.y + 40 }] });
      await page.waitForTimeout(700);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(page.getByTestId("world-say")).toContainText("1 thing to talk about");
      await expect(page).toHaveURL(/\/world$/); // the end of a hold opens nothing
    }
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await picture(page, `phone_${width}`);
    }
    await card.getByTestId("world-card").tap();
    await expect(page.getByTestId("world-entry").getByRole("heading", { name: "Tomas" })).toBeVisible();
    await picture(page, "phone_entry");
    for (const control of await page.locator(".w-stage > header button, .w-foot button").all()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
    await page.getByTestId("world-say").tap();
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await picture(page, "phone_talk");
    await page.goBack();
    await expect(page.getByTestId("world-entry")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("no agent on this computer: the prompt has room for a thumb in the film's talk and in New thread", async ({ page }) => {
    await page.route("**/vinci-api/olf/agents", (route) => route.fulfill({ json: { agents: [] } }));
    const { slug, errors } = await lampOil(page);
    for (const place of ["direct/e01/cut", "direct/thread/new"]) {
      await page.goto(`/#shows/${slug}/${place}`);
      const copy = page.getByTestId("composer-copy-prompt");
      await expect(copy).toBeVisible();
      expect((await copy.boundingBox())!.height, place).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    expect(errors).toEqual([]);
  });
});
