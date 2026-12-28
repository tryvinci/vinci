import { type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openEditor, showsWay, website } from "./cite";

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const SAMPLE = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const S03 = "episodes/e02/scenes/s03.yaml"; // holds sh014 and sh015
const SH016 = "episodes/e02/scenes/s03/sh016.yaml"; // a shot in its own file

/**
 * Open the pristine Tidewatch sample in the shot editor of a website: in the local Studio an agent proposes the words
 * and the cast (COREPRODUC-1012). The console must stay clean: the only errors
 * allowed are the engine's 400s that the shot page shows under a field (a refused cast).
 */
async function openShot(page: Page, id: string, errors: string[]): Promise<string> {
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("400")) errors.push(msg.text());
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && res.url().includes("/vinci-api/") && !res.url().includes("/olf/shot/direction")) errors.push(`${res.status()} ${res.url()}`);
  });
  await page.addInitScript(() => {
    localStorage.setItem("vinci-onboard-v1", "done");
    localStorage.setItem("vinci-shows-guide-v1", "done");
    localStorage.removeItem("vinci-shows-recent-v1");
  });
  await website(page);
  const booted = page.waitForResponse((res) => res.url().includes("/vinci-api/runs") && res.request().method() === "GET");
  await page.goto("/");
  await booted;
  const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
  rmSync(sample, { recursive: true, force: true });
  cpSync(SAMPLE, sample, { recursive: true });
  await page.locator('nav button[aria-label="Shows"]').click();
  await showsWay(page, "shows-open-sample");
  await openEditor(page, id);
  return sample;
}

/** Reload: the URL names the show and the shot, so the page lands on the same shot again. */
async function reload(page: Page, id: string): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("shot-page")).toHaveAttribute("data-shot", id);
}

/** Open the closed Cast & props drawer (a no-op when it is open already). */
async function openCast(page: Page): Promise<void> {
  const details = page.getByTestId("shot-cast-details");
  if (!(await details.evaluate((el: HTMLDetailsElement) => el.open))) await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
}

test.describe("Shot direction: cast, props and dialogue on the shot page (COREPRODUC-831)", () => {
  test("Use for the whole scene: the scene takes the shot's cast, but never without a person that another shot needs (COREPRODUC-971)", async ({ page }) => {
    const errors: string[] = [];
    const sample = await openShot(page, "e02/s03/sh016", errors); // an insert with no one in it
    const scene = () => readFileSync(path.join(sample, S03), "utf8");
    // Tomas joins the bible. sh014 takes the cast of the scene, and Mira speaks in it.
    cpSync(path.join(sample, "bible/characters/mira/sheet.png"), path.join(sample, "bible/characters/tomas/sheet.png"));
    writeFileSync(path.join(sample, "bible/characters/tomas/tomas.yaml"), "id: char/tomas\nname: Tomas Hale\ndescription: A retired keeper.\nsheet: sheet.png\n");
    await reload(page, "e02/s03/sh016");
    await openCast(page);
    const shot = page.getByTestId("shot-page");
    const toggle = (id: string) => shot.locator(`[data-testid="shot-cast-toggle"][data-entry="${id}"]`);
    const [origin, whole, refused] = [shot.getByTestId("shot-cast-origin"), shot.getByTestId("shot-cast-scene"), shot.getByTestId("shot-direction-error")];
    await toggle("char/tomas").click();
    await expect(origin).toHaveText("Custom for this shot");
    // A scene with only Tomas would leave sh014 with an error: it is refused, with the shot that needs her.
    await whole.click();
    await expect(refused).toContainText("char/mira speaks or has blocking in e02/s03/sh014, which takes the scene's cast");
    await expect(origin).toHaveText("Custom for this shot");
    expect(scene()).toContain("\ncharacters: [char/mira]\n");
    await page.screenshot({ path: path.join(shots, "shot_direction_scene_cast.png") });
    // With both of them the scene takes it, and the shot has no list of its own.
    await toggle("char/mira").click();
    await expect(toggle("char/mira")).toHaveAttribute("aria-pressed", "true");
    await whole.click();
    await expect(origin).toHaveText("From the scene's cast");
    await expect(refused).toHaveCount(0);
    await expect(whole).toHaveCount(0);
    expect(scene()).toContain("\ncharacters: [char/tomas, char/mira]\n");
    expect(readFileSync(path.join(sample, SH016), "utf8")).not.toContain("characters:");
    expect(errors.filter((line) => !/olf\/scene|status of 400/.test(line))).toEqual([]);
  });

  test("cast and props: custom for one shot, BG-only, reset to the scene's; kept over a reload", async ({ page }) => {
    const errors: string[] = [];
    const sample = await openShot(page, "e02/s03/sh016", errors);
    const file = () => readFileSync(path.join(sample, SH016), "utf8");
    const shot = page.getByTestId("shot-page");
    const mira = shot.locator('[data-testid="shot-cast-toggle"][data-entry="char/mira"]');
    const origin = shot.getByTestId("shot-cast-origin");

    // Cast & props waits in a closed drawer; its summary names what is in and says the shot has its own lists.
    const summary = shot.getByTestId("shot-cast-summary");
    await expect(shot.getByTestId("shot-cast-details")).not.toHaveAttribute("open");
    await expect(summary).toHaveText("Cast & props · Brass key · custom");
    await openCast(page);

    // sh016 removes Mira from the scene's cast ($remove): an insert with no one in it.
    await expect(origin).toHaveText("Custom: no cast in this shot");
    await expect(mira).toHaveAttribute("aria-pressed", "false");
    await expect(shot.getByTestId("shot-cast")).toHaveCount(0);

    // Add her to this shot only: the shot writes its own list.
    await mira.click();
    await expect(origin).toHaveText("Custom for this shot");
    await expect(mira).toHaveAttribute("aria-pressed", "true");
    await expect(shot.getByTestId("shot-cast")).toContainText("Mira Sol");
    await expect(summary).toHaveText("Cast & props · Mira Sol, Brass key · custom");
    await expect(shot.getByTestId("shot-cast-details")).toHaveAttribute("open", ""); // the save's reload keeps it open
    expect(file()).toContain("characters: [char/mira]");
    await reload(page, "e02/s03/sh016");
    await openCast(page);
    await expect(origin).toHaveText("Custom for this shot");
    await expect(mira).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({ path: path.join(shots, "shot_direction_cast_custom.png") });

    // Reset: the field leaves the shot, which takes the scene's cast (Mira) again.
    await shot.getByTestId("shot-cast-reset").click();
    await expect(origin).toHaveText("From the scene's cast");
    await expect(mira).toHaveAttribute("aria-pressed", "true");
    await expect(shot.getByTestId("shot-cast-reset")).toHaveCount(0);
    expect(file()).not.toContain("characters:");

    // Turn her off again: `characters: []` states a BG-only shot.
    await mira.click();
    await expect(origin).toHaveText("Custom: no cast in this shot");
    expect(file()).toContain("characters: []");
    // Somebody who is not in the picture can speak: a voice from outside it (COREPRODUC-1047).
    await shot.getByTestId("shot-dialogue-add").click();
    await expect(shot.getByTestId("shot-dialogue-speaker").locator("option:checked")).toHaveText("Mira Sol, off screen");
    await shot.getByTestId("shot-dialogue-text").fill("Listen!");
    await shot.getByTestId("shot-dialogue-save").click();
    await expect(shot.getByTestId("shot-dialogue-save")).toHaveCount(0);
    const { issues } = await (await page.request.get("/vinci-api/olf/project", { params: { path: sample } })).json();
    expect(issues.filter((issue: { level: string }) => issue.level === "error")).toEqual([]);
    await reload(page, "e02/s03/sh016");
    await openCast(page);
    await expect(origin).toHaveText("Custom: no cast in this shot");
    await expect(mira).toHaveAttribute("aria-pressed", "false");

    // Props: sh016 has its own [brass-key]; add the bell, then reset to the scene's (none).
    const props = shot.getByTestId("shot-props-origin");
    await expect(props).toHaveText("Custom for this shot");
    await shot.locator('[data-testid="shot-props-toggle"][data-entry="prop/bell"]').click();
    await expect(shot.locator('[data-testid="shot-props-toggle"][data-entry="prop/bell"]')).toHaveAttribute("aria-pressed", "true");
    expect(file()).toContain("props: [prop/brass-key, prop/bell]");
    await shot.getByTestId("shot-props-reset").click();
    await expect(props).toHaveText("From the scene's props");
    expect(file()).not.toContain("props:");

    // A refused cast: Mira has a place in the picture of sh014, so she cannot leave it. The engine's words show; nothing is saved.
    await page.getByTestId("shot-back").click();
    await openEditor(page);
    const before = readFileSync(path.join(sample, S03), "utf8");
    await expect(shot.getByTestId("shot-cast-details")).not.toHaveAttribute("open"); // a new shot opens it closed
    await openCast(page);
    await shot.locator('[data-testid="shot-cast-toggle"][data-entry="char/mira"]').click();
    await expect(shot.getByTestId("shot-direction-error")).toContainText("char/mira has blocking in e02/s03/sh014 but is not in its cast");
    await expect(shot.locator('[data-testid="shot-cast-toggle"][data-entry="char/mira"]')).toHaveAttribute("aria-pressed", "true");
    expect(readFileSync(path.join(sample, S03), "utf8")).toBe(before);
    await page.screenshot({ path: path.join(shots, "shot_direction_cast_refused.png") });
    expect(errors).toEqual([]);
  });

  test("dialogue: add, edit and remove lines on the Keyframe step, kept over a reload; render it and play it over the video", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    const sample = await openShot(page, "e02/s03/sh014", errors);
    const file = () => readFileSync(path.join(sample, S03), "utf8");
    const shot = page.getByTestId("shot-page");
    const rows = shot.getByTestId("shot-dialogue-line");
    await expect(shot.getByTestId("shot-step-keyframe")).toHaveAttribute("aria-current", "step");
    await expect(rows).toHaveCount(1);
    await expect(rows.first().getByTestId("shot-dialogue-text")).toHaveValue("You kept the key?");
    await expect(rows.first().getByTestId("shot-dialogue-delivery")).toHaveValue("whisper");

    // Add a line: Save waits for its words.
    await shot.getByTestId("shot-dialogue-add").click();
    await expect(rows).toHaveCount(2);
    await expect(shot.getByTestId("shot-dialogue-save")).toBeDisabled();
    await rows.nth(1).getByTestId("shot-dialogue-text").fill("Who else knows?");
    await rows.nth(1).getByTestId("shot-dialogue-delivery").fill("shouting");
    await page.screenshot({ path: path.join(shots, "shot_direction_dialogue_draft.png") });
    await shot.getByTestId("shot-dialogue-save").click();
    await expect(shot.getByTestId("shot-dialogue-save")).toHaveCount(0); // saved: the draft is the show again
    expect(file()).toContain('{ speaker: char/mira, line: "Who else knows?", delivery: "shouting" }');

    // Edit it, then reload: the edit is in the file.
    await rows.nth(1).getByTestId("shot-dialogue-text").fill("Who else knows about it?");
    await shot.getByTestId("shot-dialogue-save").click();
    await expect(shot.getByTestId("shot-dialogue-save")).toHaveCount(0);
    await reload(page, "e02/s03/sh014");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(1).getByTestId("shot-dialogue-text")).toHaveValue("Who else knows about it?");

    // Remove it, then reload: one line again.
    await shot.getByRole("button", { name: "Remove line 2" }).click();
    await shot.getByTestId("shot-dialogue-save").click();
    await expect(shot.getByTestId("shot-dialogue-save")).toHaveCount(0);
    expect(file()).not.toContain("Who else knows");
    await reload(page, "e02/s03/sh014");
    await expect(rows).toHaveCount(1);

    // A video to play under the dialogue: draw a keyframe, approve it, render the video ($0 in demo).
    await shot.getByTestId("render-keyframe").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    await shot.getByTestId("take-approve").click();
    await expect(shot.locator('[data-take="e02/s03/sh014/kf1"]')).toHaveClass(/chosen/);
    await shot.getByTestId("shot-step-video").click();
    await shot.getByTestId("render-video").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered v1 for e02/s03/sh014", { timeout: 60_000 });

    // The editor is on the Video step too, with the dialogue model and Render dialogue under it.
    await expect(rows).toHaveCount(1);
    await shot.getByTestId("render-audio").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered a1 for e02/s03/sh014", { timeout: 60_000 });
    await shot.locator('[data-take="e02/s03/sh014/a1"]').click();
    await expect(shot.getByTestId("take-audio")).toHaveAttribute("src", /a1\.wav/);

    // Play: the audio leads and the muted video plays with it (before, the video stayed paused).
    const video = shot.locator('[data-testid="shot-preview"] video');
    await expect(video).toHaveJSProperty("muted", true);
    await shot.getByTestId("play-toggle").click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => !el.paused)).toBe(true);
    await shot.getByTestId("play-toggle").click();
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);
    await page.screenshot({ path: path.join(shots, "shot_direction_dialogue_sync.png") });
    expect(errors).toEqual([]);
  });

  for (const [name, width, height] of [["desktop", 1440, 900], ["mobile", 390, 844]] as const) {
    test(`layout: no horizontal overflow on the ${name} shot page (${width}×${height})`, async ({ page }) => {
      const errors: string[] = [];
      await openShot(page, "e02/s03/sh014", errors); // the rail (and its Shows button) folds away on a phone
      await page.setViewportSize({ width, height });
      const shot = page.getByTestId("shot-page");
      await expect(shot.getByTestId("shot-cast-origin")).toHaveText("From the scene's cast");
      await expect(shot.getByTestId("shot-cast-details")).not.toHaveAttribute("open"); // Dialogue sits right under it
      await shot.getByTestId("shot-dialogue-add").click();
      await shot.getByTestId("shot-dialogue-line").nth(1).getByTestId("shot-dialogue-text").fill("Who else knows?");
      await shot.getByTestId("shot-dialogue").scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.screenshot({ path: path.join(shots, `shot_direction_${name}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }
});
