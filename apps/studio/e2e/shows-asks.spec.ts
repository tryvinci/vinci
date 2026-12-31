import { expect, type Page, test } from "@playwright/test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { boot, post, read, say, settle, threads, type World } from "./planned-show";

/**
 * The cards of the talk for what is no step of the film (COREPRODUC-1089): connect a provider, delete, bring in a show, and make
 * something that is no shot. The product owner: the agent does everything, and what destroys always asks, in every mode.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const card = (page: Page) => page.getByTestId("step-card");
const yes = (page: Page) => page.getByTestId("step-yes");
const ends = (page: Page) => page.getByTestId("step-end");
const SHOT = "e01/s01/sh010";
const has = async (page: Page, world: World, id = SHOT) => id in (await read(page, world)).shots;
/** The engine wrote that the person said no: a test that writes in the same file before it would lose its message. */
const saidNo = (page: Page, world: World, kind: string) =>
  expect.poll(async () => (await threads(page, world)).threads[0].messages.some((row: { proposal?: { kind: string; state: string } }) => row.proposal?.kind === kind && row.proposal.state === "over")).toBe(true);
const look = (page: Page, name: string) => page.screenshot({ path: path.join(shots, `ask_${name}_${page.viewportSize()!.width}.png`) });
/** The whole card is on the screen, and the page does not scroll to the side. */
async function fits(page: Page) {
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}

for (const [name, width, height] of [["a computer", 1440, 900], ["a phone", 390, 700], ["a small phone", 320, 568]] as const)
  test.describe(name, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 500 });

    test("a provider: the key goes to the engine and to no message", async ({ page }) => {
      const world = await boot(page);
      const key = "stand-in-key-of-a-test";
      try {
        say(world, "offer: {kind: connect, provider: fal}", "For real pictures I need a provider.");
        await expect(card(page)).toContainText("Connect fal");
        await expect(page.getByTestId("connect-provider")).toHaveCount(0); // the agent named it
        await fits(page);
        const go = page.getByTestId("connect-go");
        await expect(go).toHaveAttribute("aria-disabled", "true");
        await page.getByTestId("connect-key").fill("wrong");
        await page.route("**/vinci-api/providers", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 400, json: { detail: "fal did not accept this key (HTTP 401)" } }) : route.fallback()));
        await go.click();
        await expect(page.getByTestId("connect-error")).toContainText("did not accept this key");
        await fits(page);
        await look(page, "connect");
        await page.unroute("**/vinci-api/providers");
        await page.getByTestId("connect-key").fill(key);
        await go.click();
        await expect(ends(page)).toContainText("fal is connected.");
        await expect(card(page)).toHaveCount(0);
        const kept = readdirSync(path.join(world.dir, "threads")).map((file) => readFileSync(path.join(world.dir, "threads", file), "utf8")).join();
        expect(kept).not.toContain(key);
        expect(await page.content()).not.toContain(key);
      } finally {
        await page.request.delete("/vinci-api/providers/fal"); // the next test has the free models only
      }
      expect(world.errors).toEqual([]);
    });

    test("no provider named: the person chooses, and can say no", async ({ page }) => {
      const world = await boot(page);
      say(world, "offer: {kind: connect, provider: ''}", "Which one do you have?");
      await expect(page.getByTestId("connect-provider")).toHaveCount(7);
      await fits(page);
      await look(page, "providers");
      await page.locator('[data-testid="connect-provider"][data-id="higgsfield"]').click();
      await expect(page.getByTestId("connect-go")).toHaveText("Sign in to Higgsfield"); // this browser is on the computer of the engine
      await page.getByTestId("connect-by-key").click();
      await expect(page.getByTestId("connect-key")).toHaveCount(2); // a key and a secret
      await fits(page);
      await settle(page);
      await page.getByTestId("step-no").click();
      await expect(card(page)).toHaveCount(0);
      await saidNo(page, world, "connect");
      expect(world.errors).toEqual([]);
    });

    test("a deletion waits for the press, also in Go on without me", async ({ page }) => {
      const world = await boot(page);
      await page.request.put("/vinci-api/olf/budget", { data: { path: world.dir, limit: 5, alone: true, thread: world.thread, agent: "cursor_agent" } });
      await expect.poll(async () => Object.keys((await threads(page, world)).turns).length, { timeout: 60_000 }).toBe(0);
      const offer = `offer: {kind: delete, what: [{id: ${SHOT}, name: Shot 01, about: With 2 takes}]}`;
      say(world, offer, "Shot 01 says the same as Shot 02.");
      await expect(card(page)).toContainText("Delete Shot 01?");
      await expect(card(page)).toContainText("You cannot take this back.");
      await page.waitForTimeout(1500);
      expect(await has(page, world)).toBe(true);
      await fits(page);
      await look(page, "delete");
      await page.getByTestId("step-no").click();
      await expect(card(page)).toHaveCount(0);
      await saidNo(page, world, "delete");
      expect(await has(page, world)).toBe(true);
      say(world, offer, "May it go now?");
      await expect(yes(page)).toHaveText("Delete");
      await settle(page);
      await yes(page).click();
      await expect(ends(page).filter({ hasText: "Deleted Shot 01." })).toHaveCount(1);
      expect(await has(page, world)).toBe(false);
      await page.request.put("/vinci-api/olf/budget", { data: { path: world.dir, limit: null } });
      expect(world.errors).toEqual([]);
    });

    test("bring in a show: the person chooses the file, and the talk links to it", async ({ page }) => {
      const world = await boot(page);
      const tmp = mkdtempSync(path.join(os.tmpdir(), "volf-"));
      const file = path.join(tmp, "friend.volf");
      writeFileSync(file, await (await page.request.get(`/vinci-api/olf/share?path=${encodeURIComponent(world.dir)}`)).body());
      say(world, "offer: {kind: import}", "Choose the file that your friend sent.");
      await expect(yes(page)).toHaveAttribute("aria-disabled", "true");
      await fits(page);
      await page.getByTestId("step-file").setInputFiles(file);
      await expect(card(page)).toContainText("friend.volf");
      await settle(page);
      await yes(page).click();
      await expect(ends(page)).toContainText("is one of your shows now.");
      await ends(page).getByRole("link").click();
      await expect(page).toHaveURL(/#shows\//);
      const { path: now } = await (await page.request.get("/vinci-api/olf/shows")).json().then((all: { shows: { path: string }[] }) => all.shows.find((one) => one.path !== world.dir)!);
      expect(existsSync(now)).toBe(true);
      rmSync(tmp, { recursive: true });
      expect(world.errors).toEqual([]);
    });

    test("a poster: its price, one press, and the picture in the talk", async ({ page }) => {
      const world = await boot(page);
      const words = "A poster of the film: the lamp, very large, and the keeper below it. ".repeat(6);
      say(world, `offer: {kind: run, skill: '@tryvinci/image-generate', makes: picture, name: Poster, model: '', inputs: {prompt: '${words}'}}`, "Like this?");
      await expect(card(page)).toContainText("Poster");
      await expect(yes(page)).toHaveText("Make it"); // the stand-in is free
      await fits(page);
      await look(page, "make");
      await settle(page);
      await yes(page).click();
      await expect(ends(page)).toContainText("Poster is ready.", { timeout: 30_000 });
      await expect(page.locator('.olf-made img')).toBeVisible();
      await look(page, "made");
      expect(world.errors).toEqual([]);
    });
  });

test("a canvas page that the agent made while the Studio was open is there, and an edit is saved", async ({ page }) => {
  const world = await boot(page);
  const project = new URL(page.url()).searchParams.get("project")!;
  const at = `/vinci-api/projects/${project}/board`;
  const { board_rev: rev } = await (await page.request.get(at)).json();
  const node = { id: "n1", type: "generate", capability: "t2i", params: { prompt: "a lamp ".repeat(60), label: "Teaser still" }, x: 80, y: 80 };
  const board = { version: 1, edgeStyle: "rounded", active: "page_a", pages: [{ id: "page_a", name: "Two teasers", graph: { nodes: [node, { ...node, id: "n2", y: 460, params: { ...node.params, label: "Second still" } }], edges: [] }, comments: [] }] };
  expect((await page.request.put(at, { data: { board, board_rev: rev } })).ok()).toBe(true); // as vinci.olf_app, do canvas
  say(world, "interim: false", "They are on the canvas: [Open the canvas](#canvas)");
  await page.getByTestId("message-link").click();
  const first = page.locator('.node:has-text("Teaser still")');
  const second = page.locator('.node:has-text("Second still")');
  await expect(first).toBeVisible();
  await page.mouse.move(1300, 500); // a card below the mouse is larger
  await expect.poll(async () => { const [a, b] = [(await first.boundingBox())!, (await second.boundingBox())!]; return a.y + a.height <= b.y; }).toBe(true);
  await second.locator(".node-title").click();
  const words = second.getByRole("textbox");
  await words.fill("another lamp");
  await words.blur();
  await expect.poll(async () => JSON.stringify((await (await page.request.get(at)).json()).board)).toContain("another lamp");
  await expect(page.getByTestId("board-conflict")).toHaveCount(0);
  await look(page, "canvas");
  await page.getByTestId("talk-back").click();
  await expect(page.getByTestId("message-link")).toBeVisible();
  expect(world.errors).toEqual([]);
});
