import { type Locator, type Page, expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openEditor, showAction } from "./cite";

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const SAMPLE = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");

/**
 * The Shows page as a website has it, with the Storyboard and the Shots table: the local Studio has the
 * director's grids in their place (COREPRODUC-971, shows-add.spec.ts).
 */
const website = (page: Page) => page.addInitScript(() => localStorage.setItem("vinci-shows-direct-v1", "0"));

/** Open the Stage step and its camera fields: on a shot with no try they wait behind **Edit camera**
 * (since #858, COREPRODUC-829), so a test that sets the move or a preset opens them first. */
async function openStageCamera(shot: Locator): Promise<void> {
  await shot.getByTestId("shot-step-stage").click();
  const edit = shot.getByTestId("scene-lab-edit-camera");
  await edit.waitFor();
  if ((await edit.textContent())?.trim() === "Edit camera") await edit.click();
  await shot.getByTestId("shot-camera").waitFor();
}

/**
 * WCAG contrast ratio of an element's text against what is painted under it: its own background
 * composited over its ancestors' (white at the root). A canvas parses every CSS colour form,
 * including the `color(srgb …)` that `color-mix()` computes to.
 */
async function contrast(el: Locator): Promise<number> {
  return el.evaluate((node) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const layers: number[][] = [];
    for (let at: Element | null = node; at; at = at.parentElement) {
      const bg = rgba(getComputedStyle(at).backgroundColor);
      if (bg[3] > 0) layers.push(bg);
      if (bg[3] >= 1) break;
    }
    const under = layers.reverse().reduce((base, [r, g, b, a]) => [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)], [255, 255, 255]);
    const fg = rgba(getComputedStyle(node).color);
    const text = fg.slice(0, 3).map((v, i) => v * fg[3] + under[i] * (1 - fg[3]));
    const lum = (c: number[]) =>
      c.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const [hi, lo] = [lum(text), lum(under)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
  });
}

/** Contrast of `el` in Paper (light) and Graphite (dark); the page is back on Paper after. */
async function contrastBoth(el: Locator): Promise<{ light: number; dark: number }> {
  const page = el.page();
  const light = await contrast(el);
  await page.evaluate(() => (document.documentElement.dataset.theme = "graphite"));
  const dark = await contrast(el);
  await page.evaluate(() => delete document.documentElement.dataset.theme);
  return { light, dark };
}

/**
 * Shows (OLF movie engine), laid out as the Claude Design editor and keyframes first: open the
 * sample show, open a shot, draw and approve a keyframe at $0 in demo mode, render video from it,
 * check the bible page, then see takes go stale after a bible edit on disk. A test of the Storyboard
 * or the Shots table is a test of a website (`website`). Each step saves a screenshot for the PR.
 * The console must stay clean throughout.
 */
test.describe("Shows (OLF movie engine)", () => {
  test("a website: storyboard, shot page, bible, stale, shots table", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await website(page);
    await page.goto("/");
    // Start each run from the pristine sample: the daemon copies it into its home only once.
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    // 30 more shows: the open screen lists them as a grid with a search, not as a line of links.
    const seeded = Array.from({ length: 30 }, (_, i) => path.join(path.dirname(sample), `grid-show-${i}`));
    seeded.forEach((dir, i) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "project.yaml"), `title: Grid Show ${i}\n`);
    });
    await page.locator('nav button[aria-label="Shows"]').click();
    const grid = page.getByTestId("shows-grid");
    await expect(grid).toContainText("Tidewatch");
    expect(await grid.locator(".show-card").count()).toBeGreaterThanOrEqual(31);
    await expect(grid.getByTestId("shows-delete")).toHaveCount(0); // a folder on this computer has no Delete (COREPRODUC-816)
    // A show card is the card of every level: a still (a calm placeholder: Tidewatch has no approved
    // keyframe), the name, one line of facts, and one step for each episode.
    const tide = grid.locator(".show-card", { hasText: "Tidewatch" });
    await expect(tide.locator(".olf-gcard-ph")).toHaveText("No still yet");
    await expect(tide.locator(".olf-gcard-facts")).toHaveText(/^3 shots · /);
    await expect(tide.getByTestId("grid-steps").locator("i")).toHaveCount(1);
    await expect(page.getByTestId("shows-open-sample")).toBeEnabled();
    await page.screenshot({ path: path.join(shots, "shows_open.png") });
    await page.getByTestId("shows-search").fill("grid show 7");
    await expect(grid.locator(".show-card")).toHaveCount(1);
    await expect(grid).toContainText("Grid Show 7");
    await page.screenshot({ path: path.join(shots, "shows_open_search.png") });
    await page.getByTestId("shows-search").fill("no such show");
    await expect(page.getByTestId("shows-no-match")).toHaveText("No show matches \u201cno such show\u201d.");
    await page.getByTestId("shows-search").fill("");
    seeded.forEach((dir) => rmSync(dir, { recursive: true, force: true }));

    // Storyboard: the show's header sits in the Studio top bar; the cards are for review.
    await page.getByTestId("shows-open-sample").click();
    const crumb = page.locator(".top-crumb");
    await expect(crumb).toContainText("Tidewatch");
    await expect(crumb).toContainText("E02 · The Second Light");
    await expect(page.getByTestId("shot-card")).toHaveCount(3);
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    await expect(page.getByTestId("shows-season").first()).toContainText("Season 1 · First Light");
    await expect(page.getByTestId("shows-stats")).toContainText("Keyframes approved0 / 3");
    await expect(page.getByTestId("shows-scene")).toContainText("Mira Sol (winter, night outfit)");
    // A shot with no keyframe shows a pill for each person. Lengths show as seconds+frames (24 frames a second).
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh015"]').getByTestId("pill")).toHaveCount(1);
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh016"]').getByTestId("pill")).toHaveCount(0); // the insert takes Mira out
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]')).toContainText("4+00");
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh015"]')).toContainText("2+12");
    await page.screenshot({ path: path.join(shots, "shows_storyboard_new.png") });

    // Shot page: full width (no left panel); keyframes first, so video waits for an approved keyframe.
    const card = page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]');
    await card.click();
    const shot = page.getByTestId("shot-page");
    await expect(page.getByTestId("shows-nav")).toHaveCount(0);
    // Steps (COREPRODUC-739): a shot with no chosen keyframe opens on Keyframe; Video waits for one.
    await expect(shot.getByTestId("shot-step-keyframe")).toHaveAttribute("aria-current", "step");
    await expect(shot.getByTestId("shot-step-stage")).toContainText("optional");
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("render-hint")).toHaveText("Approve a keyframe first: video renders from the chosen keyframe.");
    await expect(shot.getByTestId("render-video")).toBeDisabled();
    await shot.getByTestId("shot-step-keyframe").click();
    await expect(shot.getByTestId("shot-cast")).toContainText("form: winter · from episode");
    await expect(shot.getByTestId("shot-cast")).toContainText("outfit: night · from scene");
    // Menus read as words (close_up -> "Close up"); the option values, and so the saves, stay OLF tokens.
    await expect(shot.getByTestId("shot-framing").locator('option[value="close_up"]')).toHaveText("Close up");
    await expect(shot.getByTestId("shot-angle").locator('option[value="eye_level"]')).toHaveText("Eye level");
    // The crumb leads with the shot name; the full ID stays in its text and title.
    await expect(page.locator(".top-crumb .top-shot")).toHaveText("e02/s03/sh014");
    await expect(page.locator(".top-crumb .top-shot b")).toHaveText("sh014");
    await page.screenshot({ path: path.join(shots, "shows_shot_empty.png") });

    await shot.getByTestId("render-keyframe").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered kf1 for e02/s03/sh014");
    // Technical details stay closed under the strip; Approve sits in the Take Action Bar under the preview.
    const details = shot.getByTestId("take-details");
    const actions = shot.getByTestId("take-actions");
    await expect(details).toContainText("Technical details · kf1");
    await expect(details).toContainText("QA palette"); // does the render keep the forms' colors?
    await expect(details).not.toHaveAttribute("open");
    await expect(actions).toContainText("kf1");
    // Status pills on a surface stay readable in both themes (bug fixed 2026-12-10: draft was dark on dark in Paper).
    const draft = actions.locator(".olf-pill.status-draft");
    await expect(draft).toHaveText("draft");
    const draftContrast = await contrastBoth(draft);
    expect(draftContrast.light, "draft pill contrast in light mode").toBeGreaterThanOrEqual(4.5);
    expect(draftContrast.dark, "draft pill contrast in dark mode").toBeGreaterThanOrEqual(4.5);
    await expect(shot.getByTestId("shot-next-video")).toHaveCount(0); // no chosen keyframe yet
    await actions.getByRole("button", { name: "Approve" }).click(); // approving also chooses it
    await expect(shot.locator('[data-take="e02/s03/sh014/kf1"]')).toHaveClass(/chosen/);
    await expect(shot.getByTestId("shot-step-keyframe")).toContainText("kf1 chosen");
    const approvedContrast = await contrastBoth(actions.locator(".olf-pill.status-approved"));
    expect(Math.min(approvedContrast.light, approvedContrast.dark), "approved pill contrast").toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: path.join(shots, "shows_shot_keyframe.png") });
    // No dead end: the bar's next step goes to Video.
    await shot.getByTestId("shot-next-video").click();
    await expect(shot.getByTestId("shot-step-video")).toHaveAttribute("aria-current", "step");
    await expect(shot.getByTestId("render-hint")).toHaveText("Video animates from the chosen keyframe kf1.");
    await expect(shot.getByTestId("render-video")).toHaveText("Render video");
    await expect(shot.getByTestId("video-model")).toContainText("Mock MP4 · $0"); // design: the model menu

    // The render's new take shows (live test, COREPRODUC-558): the Video step's strip has it.
    await shot.getByTestId("render-video").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered v1 for e02/s03/sh014");
    await expect(details).toContainText("Technical details · v1");
    await expect(details).toContainText("From keyframe");
    await expect(shot.getByTestId("play-bar")).toBeVisible(); // the design's play bar, not native controls
    await expect(shot.getByTestId("shot-open-cut")).toHaveCount(0); // no approved video yet
    await actions.getByRole("button", { name: "Approve" }).click();
    await expect(actions.getByRole("button", { name: "Approved" })).toHaveAttribute("aria-pressed", "true");
    await expect(shot.getByTestId("render-video")).toHaveText("Re-render video");
    // An approved video: the bar offers the next shot and the Cut.
    await expect(shot.getByTestId("shot-next-shot")).toBeVisible();
    await expect(shot.getByTestId("shot-open-cut")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "shows_shot_video.png") });
    await shot.getByTestId("engine-details").locator("summary").click();
    await expect(shot.locator('[data-testid="engine-details"] .ref-row .ref-thumb')).toHaveCount(4);
    await page.locator(".shows-main").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await page.screenshot({ path: path.join(shots, "shows_shot_engine.png") });

    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await expect(page.getByTestId("shows-stats")).toContainText("Keyframes approved1 / 3");
    const download = page.waitForEvent("download");
    await page.getByTestId("share").click(); // design: Share, the show folder as one .volf package
    expect((await download).suggestedFilename()).toBe("tidewatch.volf");
    await expect(card).toContainText("kf1 · v1 approved");
    await page.screenshot({ path: path.join(shots, "shows_storyboard_approved.png") });

    // Bible: the character page shows its sheet, forms, links, license and edit impact.
    await page.getByTestId("shows-section-bible").click();
    const entry = page.locator('[data-testid="shows-entry"][data-entry="char/mira"]');
    await expect(entry.getByTestId("sheet-view")).toBeVisible();
    await expect(entry).toContainText("The whole sheet is the character reference."); // no crops
    await expect(entry.locator(".olf-ref-grid img.ref-thumb")).toHaveCount(2); // eyes and a texture: separate files
    const loaded = () => entry.locator(".olf-ref-grid img").evaluateAll((imgs) => imgs.every((img) => (img as HTMLImageElement).naturalWidth > 0));
    await expect.poll(loaded).toBe(true); // the daemon serves each separate detail file
    await expect(entry.getByTestId("entry-form")).toHaveCount(2);
    await expect(entry.getByTestId("entry-usage")).toHaveText("Used in 2 shots · 1 episode");
    await expect(entry.getByTestId("entry-impact")).toContainText("makes 2 takes stale");
    await expect(page.locator(".top-file")).toHaveText("bible/characters/mira/mira.yaml");
    await page.screenshot({ path: path.join(shots, "shows_bible_character.png") });

    // A bible edit on disk makes every take that shows Mira stale; select never does.
    const mira = path.join(sample, "bible/characters/mira/mira.yaml");
    writeFileSync(mira, readFileSync(mira, "utf8").replace("large tail.", "large white tail."));
    await showAction(page, "Reload");
    await page.getByTestId("shows-section-storyboard").click();
    await expect(card).toHaveAttribute("data-state", "stale");
    await expect(page.getByTestId("shows-stats")).toContainText("Stale takes2");
    await page.screenshot({ path: path.join(shots, "shows_storyboard_stale.png") });
    await card.click();
    // The banner says what changed (the take keeps its inputs view); See change shows the values.
    const banner = shot.getByTestId("stale-banner");
    await expect(banner).toContainText("Stale: char/mira (description) changed after v1 was rendered. Also stale: kf1.");
    await shot.getByTestId("see-change").click();
    await expect(shot.getByTestId("stale-diff")).toContainText("large white tail.");
    await expect(shot.getByTestId("render-box")).toContainText("kf1 is stale");
    await page.screenshot({ path: path.join(shots, "shows_shot_stale.png") });

    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await page.getByTestId("shows-section-shots").click();
    await expect(page.getByTestId("shots-row")).toHaveCount(3);
    await expect(page.getByTestId("shots-row").first()).toContainText("kf1 · v1 approved");
    await page.screenshot({ path: path.join(shots, "shows_shots_table.png") });

    // Cut and export (design screen 4): full width, the sections become tabs in the top bar.
    await page.getByTestId("shows-section-cut").click();
    await expect(page.getByTestId("shows-nav")).toHaveCount(0);
    await expect(page.getByTestId("shows-tab-cut")).toHaveClass(/on/);
    await expect(page.locator(".top-file")).toHaveText("episodes/e02/episode.yaml · cut");
    await expect(page.getByTestId("cut-empty")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "shows_cut_empty.png") });
    // Hold the clip's file: the playhead must wait for it, not run on over a still picture (COREPRODUC-680).
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route(/\/olf\/file\?.*sh014%2Fv1\.mp4/, async (route) => {
      await held;
      await route.continue();
    });
    await page.getByTestId("cut-use-approved").click();
    await expect(page.getByTestId("cut-clip")).toHaveCount(1); // only sh014 has approved takes
    await expect(page.getByTestId("cut-clip")).toContainText("v1 · stale"); // stale since the bible edit
    await expect(page.getByTestId("cut-stale")).toContainText("1 clip in this cut is stale");
    await expect(page.getByTestId("cut-time")).toHaveText("0:00.0 / 0:04.0");
    await page.getByTestId("cut-out").fill("3");
    await page.getByTestId("cut-out").press("Enter");
    await expect(page.getByTestId("cut-time")).toHaveText("0:00.0 / 0:03.0");
    await page.getByTestId("cut-play").click();
    await expect(page.getByTestId("cut-loading")).toHaveText("Loading the clip…");
    await page.waitForTimeout(1000);
    await expect(page.getByTestId("cut-time")).toHaveText("0:00.0 / 0:03.0"); // the clock waits for the clip
    release();
    await expect(page.getByTestId("cut-time")).not.toHaveText("0:00.0 / 0:03.0"); // the clock runs
    await expect(page.getByTestId("cut-loading")).toHaveCount(0);
    await page.unroute(/\/olf\/file\?.*sh014%2Fv1\.mp4/);
    await page.getByTestId("cut-play").click();
    await expect(page.getByTestId("cut-preview")).toContainText("You kept the key?"); // the subtitle line
    await page.screenshot({ path: path.join(shots, "shows_cut.png") });
    await page.getByTestId("cut-export-button").click();
    const files = page.getByTestId("cut-export-files");
    await expect(files).toContainText("exports/e02/e02-16x9.mp4", { timeout: 90_000 });
    await expect(files).toContainText("exports/e02/e02-9x16.mp4");
    await expect(page.getByTestId("shows-notice")).toContainText("Exported 3 files for e02");
    await page.screenshot({ path: path.join(shots, "shows_cut_exported.png") });
    // Sound off: no audio stream, and the lines are only subtitles that name the speaker.
    await page.getByTestId("cut-sound").uncheck();
    await page.getByTestId("cut-export-button").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Exported 3 files for e02", { timeout: 90_000 });

    // On a host the export is a job (HTTP 202) that reports its step; the button shows it with a timer,
    // and a reload goes on waiting for the same job. Bug fixed (first occurrence 2026-11-18, 1 report):
    // a 4-minute export showed only "Exporting…", and a reload lost it.
    let stage = "loading"; // the test moves the job on, so no step depends on one poll interval
    let finish = false;
    const since = new Date(Date.now() - 65_000).toISOString(); // the job started 65 s ago
    await page.route("**/vinci-api/olf/export", (route) => route.fulfill({ status: 202, json: { export_id: "job1", state: "queued" } }));
    await page.route("**/vinci-api/olf/exports/job1", (route) => {
      const done = { state: "done", stage: null, files: ["exports/e02/e02-16x9.mp4"], duration: 4, clips: 1, subtitles: 0 };
      const running = { state: "running", stage };
      return route.fulfill({ json: { created_at: since, error: null, ...(finish ? done : running) } });
    });
    await page.getByTestId("cut-export-button").click();
    await expect(page.getByTestId("cut-export-button")).toHaveText(/^Getting your takes… 1:\d\d$/);
    stage = "rendering";
    await expect(page.getByTestId("cut-export-button")).toHaveText(/^Rendering… 1:\d\d$/);
    await expect(page.getByTestId("cut-export-hint")).toContainText("You can leave this page");
    await page.screenshot({ path: path.join(shots, "shows_cut_export_progress.png") });
    await page.reload(); // the URL names the show and its Cut (COREPRODUC-698): the reload lands there
    await expect(page.getByTestId("shows-tab-cut")).toHaveClass(/on/);
    await expect(page.getByTestId("cut-export-button")).toHaveText(/^Rendering… 1:\d\d$/); // the same job, resumed
    finish = true;
    await expect(page.getByTestId("cut-export-files")).toContainText("exports/e02/e02-16x9.mp4");
    await expect(page.getByTestId("shows-notice")).toContainText("Exported 1 files for e02");
    await expect(page.getByTestId("cut-export-button")).toHaveText("Export episode");
    expect(await page.evaluate(() => sessionStorage.getItem("vinci-shows-exports-v1"))).toBe("{}"); // forgotten once shown
    await page.screenshot({ path: path.join(shots, "shows_cut_export_resumed.png") });
    expect(errors).toEqual([]);
  });

  test("a website: variations, dialogue and batch renders", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await website(page);
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();

    // Nothing is rendered yet, so both batches have no jobs.
    await expect(page.getByTestId("batch-stale")).toHaveText("Re-render 0 stale");
    await expect(page.getByTestId("batch-stale")).toBeDisabled();
    await expect(page.getByTestId("batch-animate")).toHaveText("Animate approved · est. $0");
    await expect(page.getByTestId("batch-animate")).toBeDisabled();

    // Variations: one render draws two keyframes, each its own take.
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    const shot = page.getByTestId("shot-page");
    await shot.getByTestId("draws-2").click();
    await expect(shot.getByTestId("render-keyframe")).toHaveText("2 new keyframes");
    await shot.getByTestId("render-keyframe").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(2, { timeout: 60_000 });
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered kf1 and kf2 for e02/s03/sh014");
    await page.screenshot({ path: path.join(shots, "shows_shot_variations.png") });
    // Compare: both keyframes 2-up in the preview area, each with its own Approve.
    await shot.getByTestId("keyframe-compare").click();
    const grid = shot.getByTestId("keyframe-compare-grid");
    await expect(grid.locator("figure")).toHaveCount(2);
    await expect(shot.getByTestId("shot-preview")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "shows_shot_compare.png") });
    await grid.locator("figure", { hasText: "kf1" }).getByTestId("compare-approve").click();
    await expect(shot.locator('[data-take="e02/s03/sh014/kf1"]')).toHaveClass(/chosen/);
    await expect(grid.locator("figure", { hasText: "kf1" })).toHaveClass(/chosen/);
    await shot.getByTestId("keyframe-compare").click(); // back to the one big preview
    await expect(shot.getByTestId("shot-preview")).toBeVisible();
    const details = shot.getByTestId("take-details");
    const actions = shot.getByTestId("take-actions");

    // Dialogue (the Video step): each line in its speaker's voice, as one audio take over the picture.
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("dialogue-plan")).toContainText("Mock speech · $0"); // the model name, not its id (COREPRODUC-789)
    await shot.getByTestId("render-audio").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered a1 for e02/s03/sh014");
    await shot.locator('[data-take="e02/s03/sh014/a1"]').click();
    await expect(details).toContainText("Technical details · a1");
    await expect(details).toContainText("mock:wav:v1");
    await expect(shot.getByTestId("take-audio")).toHaveAttribute("src", /a1\.wav/);
    await actions.getByRole("button", { name: "Approve" }).click(); // chooses it: select.audio
    await expect(shot.locator('[data-take="e02/s03/sh014/a1"]')).toHaveClass(/chosen/);
    await expect(shot.getByTestId("render-audio")).toHaveText("Re-render dialogue");
    await page.screenshot({ path: path.join(shots, "shows_shot_dialogue.png") });

    // Animate approved: one request renders a video from each approved keyframe.
    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await expect(page.getByTestId("batch-animate")).toBeEnabled();
    await expect(page.getByTestId("batch-animate")).toHaveAttribute("title", "e02/s03/sh014 video: animate kf1");
    await page.screenshot({ path: path.join(shots, "shows_storyboard_batch.png") });
    await page.getByTestId("batch-animate").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered 1 take for E02 · $0", { timeout: 60_000 });
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]')).toContainText("kf1 · v1");
    await expect(page.getByTestId("batch-animate")).toBeDisabled(); // v1 is a fresh video from kf1

    // A script edit on disk: the keyframe and the dialogue re-render; the video waits for a new keyframe.
    const scene = path.join(sample, "episodes/e02/scenes/s03.yaml");
    writeFileSync(
      scene,
      readFileSync(scene, "utf8").replace("toward the door.", "toward the open door.").replace('"You kept the key?"', '"You kept it?"'),
    );
    await showAction(page, "Reload");
    await expect(page.getByTestId("batch-stale")).toHaveText("Re-render 2 stale");
    await page.screenshot({ path: path.join(shots, "shows_storyboard_stale_batch.png") });
    await page.getByTestId("batch-stale").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered 2 takes for E02 · $0", { timeout: 60_000 });
    await expect(page.getByTestId("batch-stale")).toHaveText("Re-render 0 stale");

    // Keep a stale take on purpose: the banner says what changed, and Keep makes the take fresh.
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    await expect(page.getByTestId("stale-banner")).toContainText("Stale: the shot's description and 1 more changed after v1 was rendered.");
    await page.getByTestId("see-change").click();
    await expect(page.getByTestId("stale-diff")).toContainText("toward the open door.");
    await page.screenshot({ path: path.join(shots, "shows_shot_stale_cause.png") });
    await page.getByTestId("keep-take").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Kept v1");
    await expect(page.locator('[data-take="e02/s03/sh014/v1"]')).not.toHaveClass(/is-stale/);
    await expect(page.getByTestId("stale-banner")).toHaveCount(0);
    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    // The old kf1 and a1 are still stale, but kf2 and a2 have their place: the card asks for nothing (COREPRODUC-983).
    await expect(page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]')).toHaveAttribute("data-state", "fresh");
    await expect(page.getByTestId("shows-stats")).toContainText("Stale takes0");

    // A second clip for the Cut: an approved keyframe of sh015 (set up through the API).
    const drawn = await page.request.post("/vinci-api/olf/render", { data: { path: sample, shot: "e02/s03/sh015", kind: "keyframe" } });
    expect(drawn.ok()).toBe(true);
    await page.request.patch("/vinci-api/olf/take", { data: { path: sample, take: "e02/s03/sh015/kf1", status: "approved" } });

    // Cut: "use approved takes" plays the approved, chosen dialogue (a1) as separate sound.
    await page.getByTestId("shows-section-cut").click();
    await page.getByTestId("cut-use-approved").click();
    await expect(page.getByTestId("cut-clip")).toHaveCount(2); // stills: no video is approved
    // A fade: the preview draws the second clip over the first, as the export does (COREPRODUC-542).
    await page.getByTestId("cut-clip").nth(1).click();
    await page.getByTestId("cut-transition-fade").click();
    await expect(page.getByTestId("cut-time")).toHaveText(/\/ 0:06\.0$/); // 4 s + 2.5 s - a 0.5 s overlap
    const ruler = await page.locator(".olf-ruler").boundingBox();
    if (!ruler) throw new Error("no ruler");
    await page.mouse.click(ruler.x + ruler.width * (3.75 / 6), ruler.y + ruler.height / 2);
    await expect(page.getByTestId("cut-preview")).toHaveAttribute("data-fade", /^0\.[3-7]\d$/);
    await page.screenshot({ path: path.join(shots, "shows_cut_fade.png") });
    await page.getByTestId("cut-clip").first().click();
    await expect(page.getByTestId("cut-dialogue")).toHaveText("a1 · Mira Sol · stale"); // a1 speaks the old line
    await expect(page.getByTestId("cut-audio")).toHaveValue("separate");
    await expect(page.getByTestId("cut-dialogue-audio")).toHaveAttribute("src", /a1\.wav/);
    await page.screenshot({ path: path.join(shots, "shows_cut_dialogue.png") });
    // Add music cue (COREPRODUC-551): a $0 demo cue at the playhead, then it plays in the export.
    await page.mouse.click(ruler.x + ruler.width * (1 / 6), ruler.y + ruler.height / 2);
    await page.getByTestId("cut-add-cue").click();
    await page.getByLabel("Cue description").fill("Slow piano, distant waves");
    await page.getByLabel("Cue length").fill("4");
    await page.getByTestId("cut-cue-add").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Added e02/cue/slow-piano-distant at 0:01");
    await expect(page.getByTestId("cut-cue")).toHaveText("Slow piano, distant waves · a1 · vol 0.6 · ducked");
    await expect(page.getByTestId("cut-cue-audio")).toHaveAttribute("src", /slow-piano-distant%2Fa1\.wav/);
    await page.screenshot({ path: path.join(shots, "shows_cut_music.png") });
    // Also export OTIO and stems (COREPRODUC-544); C2PA signs when the daemon has c2pa-python.
    await page.getByTestId("cut-otio").check();
    await page.getByTestId("cut-export-button").click();
    const exported = page.getByTestId("cut-export-files");
    await expect(exported).toContainText("exports/e02/e02-16x9.mp4", { timeout: 90_000 });
    await expect(exported).toContainText("exports/e02/e02.otio");
    await expect(exported).toContainText("exports/e02/stems/e02-music.wav");
    await page.screenshot({ path: path.join(shots, "shows_cut_export_otio.png") });
    expect(errors).toEqual([]);
    // An agent grades the second clip behind the open page (COREPRODUC-904): the next change here is refused and
    // the page shows the new cut. The same change then works, and the clip keeps its grade.
    await page.getByTestId("cut-clip").nth(1).click();
    const grade = { warmth: 40, brightness: 0, contrast: 0, saturation: 0 };
    const graded = await page.request.patch("/vinci-api/olf/cut", { data: { path: sample, episode: "e02", clip: 1, fields: { grade } } });
    expect(graded.ok()).toBe(true);
    await page.getByTestId("cut-transition-cut").click();
    await expect(page.getByTestId("shows-notice")).toContainText("The cut changed after you opened it");
    await expect(page.getByTestId("cut-time")).toHaveText(/\/ 0:06\.0$/); // still a fade
    await page.screenshot({ path: path.join(shots, "shows_cut_changed.png") });
    await page.getByTestId("cut-transition-cut").click();
    await expect(page.getByTestId("cut-time")).toHaveText(/\/ 0:06\.5$/);
    await page.getByTestId("cut-transition-fade").click();
    await expect(page.getByTestId("cut-time")).toHaveText(/\/ 0:06\.0$/);
    const kept = await (await page.request.get(`/vinci-api/olf/cut?${new URLSearchParams({ path: sample, episode: "e02" })}`)).json();
    expect(kept.clips[1].grade).toMatchObject({ warmth: 40 });
  });

  test("a website: authoring: shot fields, new shots, scenes and episodes, sheet, form", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await website(page);
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();

    // + Add shot: a dashed card at the end of the scene opens a short form.
    await page.getByTestId("add-shot").first().click();
    const form = page.getByTestId("add-shot-form");
    await form.getByLabel("Shot description").fill("The door swings shut behind her.");
    await form.getByLabel("Length in seconds").fill("2.5");
    await form.locator("select").selectOption("wide");
    await page.screenshot({ path: path.join(shots, "shows_add_shot.png") });
    await form.getByRole("button", { name: "Add shot" }).click();
    await expect(page.getByTestId("shows-notice")).toContainText("Added sh020 to e02/s03");
    // No dead end: the new shot's page opens, with its length in plain seconds.
    const shot = page.getByTestId("shot-page");
    await expect(shot).toHaveAttribute("data-shot", "e02/s03/sh020");
    await expect(shot.getByTestId("shot-length")).toHaveValue("2.5s");
    // Render right after typing, with no blur (a click that does not move focus): the typed text saves first.
    await expect(shot.getByTestId("render-keyframe")).toBeEnabled(); // the price is in
    await shot.getByTestId("shot-description").fill("The door swings shut, slowly.");
    await shot.getByTestId("render-keyframe").dispatchEvent("click");
    await expect(page.getByTestId("shows-notice")).toContainText("Rendered kf1 for e02/s03/sh020", { timeout: 60_000 });
    expect(readFileSync(path.join(sample, "episodes/e02/scenes/s03.yaml"), "utf8")).toContain('description: "The door swings shut, slowly."');
    await expect(shot.getByTestId("take-details")).toContainText("The door swings shut, slowly.");
    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await expect(page.getByTestId("shot-card")).toHaveCount(4);

    // Shot fields: a select or the description writes one line of the scene file.
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    // A pick shows at once, busy until its save and the show reload end (first report 2026-11-19):
    // hold the save until the test has seen the pick.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const isSave = (url: URL) => url.pathname.endsWith("/olf/shot");
    await page.route(isSave, async (route) => {
      if (route.request().method() === "PATCH") await held;
      await route.fallback();
    });
    await shot.getByTestId("shot-framing").selectOption("medium_close");
    await expect(shot.getByTestId("shot-framing")).toHaveValue("medium_close");
    await expect(shot.getByTestId("shot-framing")).toHaveAttribute("aria-busy", "true");
    await page.screenshot({ path: path.join(shots, "shows_shot_pick_saving.png") });
    release();
    await expect(shot.getByTestId("shot-framing")).toHaveAttribute("aria-busy", "false");
    await page.unroute(isSave);
    await shot.getByTestId("shot-description").fill("Mira looks up: the door is open.");
    await shot.getByTestId("shot-description").blur();
    const scene = path.join(sample, "episodes/e02/scenes/s03.yaml");
    await expect.poll(() => readFileSync(scene, "utf8")).toContain('description: "Mira looks up: the door is open."');
    expect(readFileSync(scene, "utf8")).toContain("camera: { framing: medium_close, angle: eye_level, lens: 50mm, move: push_in }");
    await page.screenshot({ path: path.join(shots, "shows_shot_fields.png") });

    // + New episode, then its first scene and shot.
    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await page.getByTestId("new-episode").click();
    await page.getByLabel("Episode title").fill("The Third Light");
    await page.getByLabel("Episode title").press("Enter");
    await expect(page.locator(".top-crumb")).toContainText("E03 · The Third Light");
    // The list shows the new episode with no Reload (2026-11-13 production crawl, COREPRODUC-642).
    await expect(page.getByTestId("shows-episode-list")).toContainText("The Third Light");
    await expect(page.getByTestId("add-scene-form")).toContainText("This episode has no scenes yet");
    await expect(page.getByTestId("add-scene-submit")).toHaveAttribute("title", /Write the scene heading first/);
    await page.getByLabel("Scene heading").fill("EXT. CLIFF PATH - DUSK");
    await page.getByRole("button", { name: "Add scene" }).click();
    await expect(page.getByTestId("shows-scene")).toContainText("EXT. CLIFF PATH - DUSK");
    await page.getByTestId("add-shot").click();
    await page.getByTestId("add-shot-form").getByLabel("Shot description").fill("Mira climbs toward the lighthouse.");
    await page.getByTestId("add-shot-form").getByRole("button", { name: "Add shot" }).click();
    await expect(shot).toHaveAttribute("data-shot", /^e03\//); // the new shot opens
    await page.getByRole("button", { name: "‹ Storyboard" }).click();
    await expect(page.getByTestId("shot-card")).toHaveCount(1);
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    await page.screenshot({ path: path.join(shots, "shows_new_episode.png") });

    // Bible: Replace sheet keeps the file name (the character file does not change); + Form adds a look.
    // Clone from sample shows only beside a loaded voice list (COREPRODUC-789): demo mode has none, so
    // the test serves one; the clone itself still meets the demo's "connect ElevenLabs" refusal.
    await page.route("**/vinci-api/olf/voices", (route) => route.fulfill({ json: { provider: "elevenlabs", voices: [{ id: "v_mira1", name: "Mira" }] } }));
    await page.getByTestId("shows-section-bible").click();
    const sheet = page.locator('[data-testid="shows-entry"] .sheet-view img').first();
    const before = await sheet.getAttribute("src");
    await page.getByTestId("replace-sheet").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/characters/mira/forms/ember/front.png"));
    await expect(page.getByTestId("shows-notice")).toContainText("Replaced sheet.png. Takes that used the old sheet are stale.");
    await expect.poll(() => sheet.getAttribute("src")).not.toBe(before); // a new hash: the browser loads the new image
    await page.getByTestId("add-form").click();
    const panel = page.getByTestId("add-form-panel");
    await panel.getByLabel("Form name").fill("storm");
    await panel.getByLabel("Form description").fill("Grey hair, rain-dark tail.");
    await panel.getByLabel("Palette colors").fill("#555566, #223344");
    await panel.locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/props/brass-key/ref.png"));
    await expect(panel).toContainText("Front view picked");
    await panel.getByRole("button", { name: "Add form" }).click();
    await expect(page.getByTestId("entry-form")).toHaveCount(3);
    await page.screenshot({ path: path.join(shots, "shows_bible_authoring.png") });

    // + Sheet: a second whole sheet gets its own tab; Replace sheet acts on the sheet shown.
    await page.getByTestId("add-sheet").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/locations/lighthouse/establishing.png"));
    await expect(page.getByTestId("sheet-tab")).toHaveCount(2);
    await expect(page.getByRole("tab", { name: "sheet-2.png" })).toHaveAttribute("aria-selected", "true");
    expect(readFileSync(path.join(sample, "bible/characters/mira/mira.yaml"), "utf8")).toContain("\nsheets: [sheet-2.png]\n");
    await page.getByTestId("replace-sheet").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/props/brass-key/ref.png"));
    await expect(page.getByTestId("shows-notice")).toContainText("Replaced sheet-2.png");
    await expect(page.getByTestId("add-region")).toHaveCount(0); // regions were dropped on 2026-11-09
    await page.screenshot({ path: path.join(shots, "shows_bible_sheets.png") });
    // Clone from sample (COREPRODUC-559): nothing is sent without a recording and consent.
    await page.getByTestId("voice-clone-open").click();
    const clone = page.getByTestId("voice-clone");
    await expect(clone.getByRole("textbox", { name: "Voice name" })).toHaveValue("Mira Sol's voice");
    await expect(clone.getByTestId("voice-clone-run")).toBeDisabled();
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(60)]);
    await clone.locator("input[type=file]").setInputFiles({ name: "mira.wav", mimeType: "audio/wav", buffer: wav });
    await expect(clone).toContainText("mira.wav");
    await expect(clone.getByTestId("voice-clone-run")).toBeDisabled(); // no consent yet
    await clone.getByTestId("voice-clone-consent").check();
    await page.screenshot({ path: path.join(shots, "shows_voice_clone.png") });
    // Cancel drops the recording and the tick: reopened, the form asks for both again (review of #528).
    await clone.getByTestId("voice-clone-cancel").click();
    await page.getByTestId("voice-clone-open").click();
    await expect(clone).toContainText("Pick a recording (MP3, WAV, OGG or FLAC)");
    await expect(clone.getByTestId("voice-clone-consent")).not.toBeChecked();
    await expect(clone.getByTestId("voice-clone-run")).toBeDisabled();
    await page.screenshot({ path: path.join(shots, "shows_voice_clone_reopened.png") });
    await clone.locator("input[type=file]").setInputFiles({ name: "mira.wav", mimeType: "audio/wav", buffer: wav });
    await clone.getByTestId("voice-clone-consent").check();
    await clone.getByTestId("voice-clone-run").click();
    await expect(page.getByTestId("shows-notice")).toContainText("connect ElevenLabs to clone a voice"); // demo mode
    // That 400 is expected: its response and the browser's console line are the only errors.
    expect(errors.filter((line) => !/voice\/clone|status of 400/.test(line))).toEqual([]);
  });

  test("bible edits: name and description, references, variants (COREPRODUC-682)", async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.setItem("vinci-theme", "paper"); // Shows opens dark; the colour below is of the light theme
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const yaml = () => readFileSync(path.join(sample, "bible/locations/lighthouse/lighthouse.yaml"), "utf8");
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await showAction(page, "Bible");
    await page.getByTestId("shows-bible-list").getByRole("button", { name: "Lamp room" }).click();
    const refs = page.getByTestId("entry-references");
    await expect(refs.getByTestId("entry-reference")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "shows_bible_location_rest.png") });

    // Edit: the name and description replace the title in place.
    await page.getByTestId("edit-entry").click();
    const form = page.getByTestId("entry-edit-form");
    await form.getByLabel("Name").fill("Lamp room, top");
    await form.getByLabel("Description").fill("Round glass room, brass lamp, fog on the glass.");
    await page.screenshot({ path: path.join(shots, "shows_bible_location_edit.png") });
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.locator('[data-testid="shows-entry"] h1')).toHaveText("Lamp room, top");
    expect(yaml()).toContain('description: "Round glass room, brass lamp, fog on the glass."');

    // + Reference adds a labelled image; Replace keeps the file; Remove asks once more.
    await refs.getByTestId("add-reference").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/props/brass-key/ref.png"));
    await expect(page.getByTestId("shows-notice")).toContainText("Added ref.png");
    await expect(refs.getByTestId("entry-reference")).toHaveCount(2);
    expect(yaml()).toContain("  ref: ref.png\n");
    const added = refs.locator('[data-ref="ref.png"]');
    await added.getByTestId("replace-reference").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/locations/lighthouse/establishing.png"));
    await expect(page.getByTestId("shows-notice")).toContainText("Replaced ref.png");
    await added.getByTestId("remove-reference").click();
    await expect(added.getByTestId("remove-reference")).toHaveText("Delete file");
    await expect(added.getByTestId("remove-reference")).toHaveCSS("color", "rgb(168, 64, 47)"); // --danger of the Paper theme, after the 140 ms fade (COREPRODUC-810)
    await page.screenshot({ path: path.join(shots, "shows_bible_location_remove.png") });
    await added.getByTestId("remove-reference").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Removed ref.png");
    await expect(refs.getByTestId("entry-reference")).toHaveCount(1);

    // + Variant; a variant that a scene picks (s03: night) stays, with the engine's reason.
    const variants = page.getByTestId("entry-variants");
    await variants.getByTestId("variant-name").fill("fog");
    await variants.getByTestId("add-variant").click();
    await expect(variants).toContainText("fog");
    expect(yaml()).toContain("variants: [day, dusk, night, storm, fog]");
    await variants.getByTestId("remove-variant").selectOption("night");
    await expect(page.getByTestId("shows-notice")).toContainText("scene e02/s03 uses the variant 'night'");
    await page.screenshot({ path: path.join(shots, "shows_bible_location_variant_refused.png") });
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    await page.screenshot({ path: path.join(shots, "shows_bible_location_after.png") });
    expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
  });

  test("edit YAML: any field, saved only if the show stays valid (COREPRODUC-683)", async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const file = path.join(sample, "bible/props/brass-key/brass-key.yaml");
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await showAction(page, "Bible");
    await page.getByTestId("shows-bible-list").getByRole("button", { name: "Brass key" }).click();

    // The file as written; Save stays off until the text changes.
    await page.getByTestId("edit-yaml").click();
    const editor = page.getByTestId("yaml-editor");
    const box = editor.getByRole("textbox");
    await expect(editor).toContainText("bible/props/brass-key/brass-key.yaml");
    await expect(box).toHaveValue(readFileSync(file, "utf8"));
    await expect(editor.getByTestId("yaml-save")).toBeDisabled();
    const text = readFileSync(file, "utf8") + "name: Grandmother's key  # from the attic\n";
    await box.fill(text);
    await page.screenshot({ path: path.join(shots, "shows_bible_yaml_edit.png") });
    await editor.getByTestId("yaml-save").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Saved bible/props/brass-key/brass-key.yaml");
    await expect(editor).toHaveCount(0);
    await expect(page.locator('[data-testid="shows-entry"] h1')).toHaveText("Grandmother's key");
    expect(readFileSync(file, "utf8")).toBe(text); // the comment stays as typed

    // A field the schema does not know: refused, the file stays, and the editor keeps the text.
    await page.getByTestId("edit-yaml").click();
    await box.fill(text + "colour: red\n");
    await editor.getByTestId("yaml-save").click();
    await expect(page.getByTestId("shows-notice")).toContainText("the edit adds 1 error(s); nothing was saved");
    await expect(box).toHaveValue(text + "colour: red\n");
    expect(readFileSync(file, "utf8")).toBe(text);
    await page.screenshot({ path: path.join(shots, "shows_bible_yaml_refused.png") });
    await editor.getByTestId("yaml-cancel").click();
    await expect(page.getByTestId("entry-references")).toBeVisible();
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    expect(errors.filter((line) => !/status of 400/.test(line))).toEqual([]);
  });

  test("bible column: one episode's entries, All entries, an entry of another episode (COREPRODUC-817)", async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    // A second episode, E03: its own character, location and prop in a shot, and a scene with no shots
    // yet whose cast (Mira, with her voice) and location count too. Fox mask and Ribbon are in no episode.
    const put = (file: string, lines: string[]) => {
      mkdirSync(path.dirname(path.join(sample, file)), { recursive: true });
      writeFileSync(path.join(sample, file), `${lines.join("\n")}\n`);
    };
    put("bible/characters/oren/oren.yaml", ["id: char/oren", "name: Oren", "description: Old harbor master with a grey beard.", "sheet: sheet.png"]);
    cpSync(path.join(SAMPLE, "bible/characters/mira/sheet.png"), path.join(sample, "bible/characters/oren/sheet.png"));
    put("bible/locations/harbor/harbor.yaml", ["id: loc/harbor", "name: Harbor", "description: A small stone harbor at dawn."]);
    put("episodes/e03/episode.yaml", ["id: e03", "title: The Harbor", "scenes: [e03/s01, e03/s02]"]);
    put("episodes/e03/scenes/s01.yaml", [
      "id: e03/s01",
      "heading: EXT. HARBOR - DAWN",
      "location: loc/harbor",
      "characters: [char/oren]",
      "shots:",
      "  - id: e03/s01/sh010",
      "    duration: 3s",
      "    description: Oren rings the bell on the pier.",
      "    camera: { framing: medium, angle: eye_level, lens: 35mm, move: static }",
      "    props: [prop/bell]",
    ]);
    put("episodes/e03/scenes/s02.yaml", ["id: e03/s02", "heading: INT. LAMP ROOM - NIGHT", "location: loc/lighthouse", "characters: [char/mira]", "shots: []"]);
    const season = path.join(sample, "seasons/01.yaml");
    writeFileSync(season, readFileSync(season, "utf8").replace("episodes: [e02]", "episodes: [e02, e03]"));

    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    const list = page.getByTestId("shows-bible-list");
    const scope = page.getByTestId("bible-scope");
    const entry = page.getByTestId("shows-entry");
    const rows = () => list.locator(".shows-list-group button").allInnerTexts();
    const e02 = ["Mira Sol", "Lamp room", "Brass key", "Mira's voice", "Slow push on an object"];

    // From a shot page of E03 (no left panel), a cast link opens the Bible on E03's entries.
    await page.getByTestId("grid-card").filter({ hasText: "The Harbor" }).click();
    await openEditor(page, "e03/s01/sh010");
    await page.getByTestId("shot-step-keyframe").click();
    await page.getByTestId("shot-cast-summary").click(); // Cast & props opens from its closed drawer
    await page.getByTestId("shot-cast").getByRole("button", { name: "Oren" }).click();
    await expect(entry).toHaveAttribute("data-entry", "char/oren");
    await expect(scope).toHaveValue("e03");
    await expect(scope.locator("option")).toHaveText(["E02 · The Second Light", "E03 · The Harbor", "All entries"]);
    await expect(page.getByTestId("bible-scope-count")).toHaveText("6 of 10 entries");
    await expect.poll(rows).toEqual(["Mira Sol", "Oren", "Harbor", "Lamp room", "Bell", "Mira's voice"]);
    await page.screenshot({ path: path.join(shots, "shows_bible_scope_episode.png") });

    // All entries: the whole bible, also the entries that no episode uses.
    await scope.selectOption("*");
    await expect(page.getByTestId("bible-scope-count")).toHaveText("10 entries");
    await expect.poll(rows).toEqual(["Mira Sol", "Oren", "Harbor", "Lamp room", "Bell", "Brass key", "Fox mask", "Ribbon", "Mira's voice", "Slow push on an object"]);
    await page.screenshot({ path: path.join(shots, "shows_bible_scope_all.png") });

    // Another episode: the open entry stays listed, and says it is not in that episode.
    await scope.selectOption("e02");
    await expect(page.getByTestId("bible-scope-count")).toHaveText("5 of 10 entries");
    await expect.poll(rows).toEqual(["Mira Sol", "Oren · not in E02", ...e02.slice(1)]);
    await expect(list.getByRole("button", { name: "Oren · not in E02" })).toHaveClass("on");

    // A link to an entry of no episode (Mira's accessory) opens it, listed; so does Back.
    await list.getByRole("button", { name: "Mira Sol" }).click();
    await entry.getByRole("button", { name: "prop/ribbon" }).click();
    await expect(entry).toHaveAttribute("data-entry", "prop/ribbon");
    await expect.poll(rows).toEqual([...e02.slice(0, 3), "Ribbon · not in E02", ...e02.slice(3)]);
    await page.screenshot({ path: path.join(shots, "shows_bible_scope_link.png") });
    await list.getByRole("button", { name: "Brass key" }).click();
    await expect.poll(rows).toEqual(e02);
    await page.goBack();
    await expect(entry).toHaveAttribute("data-entry", "prop/ribbon");
    await expect(list.getByRole("button", { name: "Ribbon · not in E02" })).toHaveClass("on");

    // The sections follow the picked episode: Direct opens E02, Bible its first character.
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    await page.getByTestId("shows-section-direct").click();
    await expect(page.getByRole("heading", { name: "The Second Light" })).toBeVisible();
    await showAction(page, "Bible");
    await expect(entry).toHaveAttribute("data-entry", "char/mira");
    await expect(scope).toHaveValue("e02");
    expect(errors).toEqual([]);
  });

  test("new show wizard and shot list from script", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-new").click();
    // Step 1, the show; step 2, the first character with its whole sheet.
    await page.getByTestId("setup-title").fill("Lamp Oil");
    await page.getByRole("radio", { name: "16:9" }).click();
    await page.getByTestId("setup-next").click();
    await page.getByTestId("setup-char-name").fill("Mira Sol");
    await page.getByLabel("Character description").fill("Lighthouse keeper and fox spirit.");
    await page.getByTestId("setup-sheet").locator("input[type=file]").setInputFiles(path.join(SAMPLE, "bible/characters/mira/sheet.png"));
    await expect(page.getByTestId("setup-sheet")).toContainText("Sheet picked");
    await expect(page.getByTestId("setup-voice")).toHaveText("Connect ElevenLabs to pick a voice. Demo speech has one voice.");
    await page.getByTestId("setup-next").click();
    // Step 3: Draft from idea on the demo text model, then the design's script and its shot list.
    await page.getByTestId("draft-idea").click();
    await page.getByLabel("Idea").fill("A fox spirit keeps the last lighthouse.");
    await page.getByRole("button", { name: "Draft", exact: true }).click();
    await expect(page.getByTestId("script-text")).toHaveValue(/EXT\. OPENING - DAY/);
    await expect(page.getByTestId("script-shot")).toHaveCount(2); // the preview is back
    // An agent CLI as the text model: e2e/fake-cli/claude stands in for Claude Code. It asks first.
    const menu = page.getByTestId("text-model");
    await expect(menu).toHaveValue("");
    await expect(menu.locator("option:checked")).toHaveText("Auto · Mock text");
    await menu.selectOption("claude_code:cli");
    await expect(menu.locator("option:checked")).toHaveText("Claude Code · your plan");
    await page.getByTestId("draft-idea").click();
    await page.getByLabel("Idea").fill("A fox spirit keeps the last lighthouse.");
    await page.getByRole("button", { name: "Draft", exact: true }).click();
    const ask = page.getByRole("alertdialog", { name: "Confirm spend" });
    await expect(ask).toContainText(
      "Write a draft with Claude Code? It runs on your own Claude Code sign-in and bills that account. Vinci adds no charge.",
    );
    await page.screenshot({ path: path.join(shots, "shows_text_model_cli.png") });
    await ask.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByTestId("script-text")).toHaveValue(/^EXT\. HARBOR - NIGHT\n\nA fox spirit keeps the last lighthouse\./);
    await expect(page.getByTestId("script-found")).toHaveText("1 scene · 1 character found");
    await menu.selectOption(""); // back to Auto (the demo text model) for the rest of the test
    const script = [
      "EXT. CLIFF PATH - DUSK",
      "Mira climbs toward the lighthouse. She stops and looks back\nat the village lights.",
      "INT. LAMP ROOM - NIGHT",
      "The brass lamp turns. A brass key, wrapped in cloth.",
      "MIRA\n(whisper)\nYou kept the key?",
    ].join("\n\n");
    await page.getByTestId("script-text").fill(script);
    await expect(page.getByTestId("script-shot")).toHaveCount(5);
    await expect(page.getByTestId("script-found")).toHaveText("2 scenes · 1 character found");
    await expect(page.getByTestId("script-box")).toContainText("Mira → char/mira");
    await expect(page.getByTestId("shows-setup")).toContainText("Mira whispers. “You kept the key?”"); // the line is not in the picture prompt
    await expect(page.getByTestId("script-new")).toContainText("New locations found: Cliff path and Lamp room.");
    await expect(page.getByTestId("shows-setup")).toContainText("2 keyframe options per shot · est. $0");
    await page.screenshot({ path: path.join(shots, "shows_new_show.png") });
    // Split with a model: the demo text model answers with tagged shots, parsed the same way.
    await page.getByTestId("split-model").click();
    await expect(page.getByTestId("script-text")).toHaveValue(/\[WS 24mm 2\.5s\] Mira climbs/);
    await expect(page.getByTestId("script-shot")).toHaveCount(5);
    await page.getByTestId("setup-create").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Created Lamp Oil and drew 10 keyframes · $0");
    await expect(page.getByTestId("direct-card")).toHaveCount(5);
    await page.screenshot({ path: path.join(shots, "shows_new_show_grid.png") });
    // On the grid, Shot list from script adds a scene and its shots to the episode.
    await showAction(page, "Shot list from script");
    const panel = page.getByTestId("script-import");
    await panel.getByTestId("script-text").fill("INT. HALL - DAY\n\nRain falls on the glass.\n");
    await expect(panel.getByTestId("script-shot")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "shows_script_import.png") });
    await page.getByTestId("script-add").click();
    await expect(page.getByTestId("shows-notice")).toContainText("Added 1 scene to E01");
    await expect(page.getByTestId("direct-card")).toHaveCount(6);
    // The wizard's character has no forms yet: its bible page offers + Form (it crashed before, #525).
    await showAction(page, "Bible");
    await expect(page.getByTestId("shows-health")).toHaveText("Valid OLF v0.1");
    const made = page.locator('[data-testid="shows-entry"][data-entry="char/mira"]');
    await expect(made.getByTestId("add-form")).toBeVisible();
    await expect(made.getByTestId("entry-form")).toHaveCount(0);
    const art = made.getByTestId("sheet-view").locator("img");
    await expect.poll(() => art.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0); // the sheet the wizard saved
    await page.screenshot({ path: path.join(shots, "shows_bible_new_character.png") });
    expect(errors).toEqual([]);
  });

  test("camerawork: a template, an engine move at $0, the bible page, a stale template", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();

    await openEditor(page);
    const shot = page.getByTestId("shot-page");
    await shot.getByTestId("render-keyframe").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    await shot.getByTestId("take-approve").click();
    await expect(shot.locator('[data-take="e02/s03/sh014/kf1"]')).toHaveClass(/chosen/); // approving also chooses it
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("video-model")).toContainText("Mock MP4 · $0"); // a model shot so far

    // The move presets (Camerawork, in the Stage step's camera): the show's own, then the library.
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    const menu = shot.getByTestId("shot-camerawork");
    await expect(menu.locator('optgroup[label="In this show"] option')).toHaveText(["Slow push on an object · T.U. (jiwa) · Model · 2+00"]);
    await expect(menu.locator('optgroup[label="Library · Push"] option')).toHaveCount(5);
    await expect(menu.locator('option[value="anime/tu-to-eyes"]')).toHaveText("Track up to the eyes · T.U. · Engine $0 · 3+00");
    await page.screenshot({ path: path.join(shots, "shows_camerawork_before.png") });

    // A pick copies the template into the bible and fills the camera, the length and the render.
    await menu.selectOption("anime/tu-to-eyes");
    await expect(menu).toHaveValue("cam/tu-to-eyes");
    await expect(shot.getByTestId("camerawork-intent")).toContainText("Push from a close-up to the eyes for a realization or a decision.");
    await expect(shot.getByTestId("shot-move")).toHaveValue("push_in");
    await expect(shot.getByTestId("shot-amount")).toHaveValue("0.35");
    await expect(shot.locator(".olf-field", { hasText: "Amount · template" })).toHaveCount(1); // the template fills it
    // Render is in the stage's camera too (no Step 1 ↔ 3 trap); a push has no direction to pick.
    await expect(shot.getByTestId("shot-camera").getByTestId("shot-render")).toHaveValue("engine");
    await expect(shot.getByTestId("shot-direction")).toHaveCount(0);
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("shot-length")).toHaveValue("3.0s"); // plain seconds (3+00)
    await expect(shot.getByTestId("shot-render")).toHaveValue("engine");
    await expect(shot.getByTestId("engine-move")).toContainText("Engine move · $0. The frame moves over the chosen keyframe. No video model runs.");
    await expect(shot.getByTestId("video-model")).toHaveCount(0);
    await expect(shot.getByTestId("render-hint")).toHaveText("The engine moves the chosen keyframe kf1.");
    await expect(shot.getByTestId("render-note")).toContainText("this move enlarges it"); // the demo keyframe is small
    await page.screenshot({ path: path.join(shots, "shows_camerawork_engine.png") });

    // Render video: no confirm, no model, $0. The take is a normal video take.
    await shot.getByTestId("render-video").click();
    await expect(shot.getByTestId("strip-take")).toHaveCount(1, { timeout: 60_000 });
    const details = shot.getByTestId("take-details");
    await expect(details).toContainText("Technical details · v1");
    await expect(details).toContainText("local:ffmpeg:v1");
    await expect(details).toContainText("3.000s");
    await expect(shot.getByTestId("play-time")).toContainText("3.0s"); // the player has the take: 3+00
    await page.screenshot({ path: path.join(shots, "shows_camerawork_take.png") });

    // The bible page of the template: what the camera does, what it suits, and who uses it.
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    await shot.getByTestId("camerawork-intent").getByRole("button", { name: "cam/tu-to-eyes" }).click();
    const entry = page.getByTestId("shows-entry");
    await expect(entry).toHaveAttribute("data-entry", "cam/tu-to-eyes");
    await expect(entry.locator("h1")).toHaveText("Track up to the eyes");
    await expect(entry.getByTestId("entry-usage")).toHaveText("Used in 1 shot · 1 episode");
    await expect(entry.getByTestId("camerawork-camera")).toContainText("Engine move · $0");
    await expect(entry.getByTestId("camerawork-source")).toContainText("A copy of anime/tu-to-eyes@1 from the camerawork library (CC0).");
    await expect(entry.getByTestId("entry-impact")).toHaveText(
      "Editing the camera, the prompt words or the avoid words makes 1 take stale. Credits and license edits do not.",
    );
    await expect(page.getByTestId("shows-bible-list")).toContainText("Camerawork");
    await expect(page.getByTestId("shows-bible-list")).toContainText("Slow push on an object"); // the sample's own template
    await page.screenshot({ path: path.join(shots, "shows_camerawork_bible.png") });

    // An edit to the template (on disk) makes the video of its shot stale, and the banner names it.
    const file = path.join(sample, "bible/camerawork/tu-to-eyes/tu-to-eyes.yaml");
    writeFileSync(file, readFileSync(file, "utf8").replace("ease: in_out", "ease: out"));
    await showAction(page, "Reload");
    await page.goBack();
    await expect(shot.getByTestId("stale-banner")).toContainText("Stale: cam/tu-to-eyes (camera.ease) changed after v1 was rendered.");
    await shot.getByTestId("shot-step-keyframe").click();
    await expect(shot.locator('[data-take="e02/s03/sh014/kf1"]')).not.toHaveClass(/is-stale/); // the keyframe stays fresh
    await page.screenshot({ path: path.join(shots, "shows_camerawork_stale.png") });

    // A value typed on the shot wins over the template, and it goes in the shot's own line.
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    await shot.getByTestId("shot-amount").fill("0.5");
    await shot.getByTestId("shot-amount").blur();
    await expect(shot.locator(".olf-field", { hasText: "Amount · template" })).toHaveCount(0);
    await expect(shot.getByTestId("shot-amount")).toHaveValue("0.5");
    expect(readFileSync(path.join(sample, "episodes/e02/scenes/s03.yaml"), "utf8")).toContain("template: cam/tu-to-eyes, amount: 0.5 }");

    // A model template on another shot keeps the model menu; its words go to the model.
    await page.locator(".top-shows").getByRole("button", { name: "Next shot" }).click();
    await expect(shot).toHaveAttribute("data-shot", "e02/s03/sh015");
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    await shot.getByTestId("shot-camerawork").selectOption("anime/reaction-cu");
    await expect(shot.getByTestId("shot-camerawork")).toHaveValue("cam/reaction-cu");
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("shot-length")).toHaveValue("1.5s"); // plain seconds (1+12)
    await expect(shot.getByTestId("video-model")).toContainText("Mock MP4 · $0");
    await page.screenshot({ path: path.join(shots, "shows_camerawork_model.png") });

    // Off again: the menu is blank, and the template's line is gone.
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    await shot.getByTestId("shot-camerawork").selectOption("");
    await expect(shot.getByTestId("shot-camerawork")).toHaveValue("");
    await expect(shot.getByTestId("camerawork-intent")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("stage: camera in the side panel, start from the picked try, the floor plan drag", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const project = await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(sample)}`)).json();
    const slot = String(project.shots["e02/s03/sh014"].pills.start[0].slot);
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await openEditor(page);
    const shot = page.getByTestId("shot-page");
    await shot.getByTestId("shot-step-stage").click();

    // The empty stage is the two build steps; the tries, the tools and the camera fields wait for the first try.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const start = shot.getByTestId("scene-lab-empty");
    await expect(start).toContainText("Stage this shot in 3D");
    await expect(shot.getByTestId("scene-lab-model")).toHaveCount(0); // no built-in model
    await expect(shot.getByTestId("scene-lab-tries")).toHaveCount(0);
    await expect(shot.getByTestId("scene-lab-open-room")).toHaveCount(0);
    await expect(shot.getByTestId("shot-camera")).toHaveCount(0);
    await shot.getByTestId("scene-lab-edit-camera").click(); // the camera fields on request
    await expect(shot.getByTestId("shot-camera")).toBeVisible();
    // 1 · Copy prompt works in one click after opening the external-agent fold: no notes, the shot's own words say what to stage ($0).
    await start.locator('[data-testid="scene-lab-agent"] > summary').click();
    await start.getByTestId("scene-lab-build").click();
    await expect(start.getByTestId("scene-lab-copied")).toBeVisible();
    const prompt = await page.evaluate(() => navigator.clipboard.readText());
    expect(prompt).toContain('<script type="application/json" id="vinci-scene">');
    expect(prompt).toContain("e02-s03-sh014.html");
    expect(prompt).toContain("Stage the shot as its description and the script above say.");
    // 2 · ⌘V anywhere on the page saves the agent's answer at once (the bare JSON works too): one person walks 1 m to the right.
    const answer = {
      set: [{ name: "table", shape: "box", size: [1.2, 0.75, 0.8], at: [1.5, 0, -1], turn: 30 }],
      camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] },
      cast: [{ slot, at: [0, 0, 0], end: { at: [1, 0, 0] } }],
    };
    const pasteText = (text: string) =>
      page.evaluate((t) => {
        const data = new DataTransfer();
        data.setData("text/plain", t);
        document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, text);
    await pasteText(JSON.stringify(answer));
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    await expect(start).toHaveCount(0); // the scene fills the stage
    // With a try, the right column's one job is Use; the build steps wait behind + New try.
    await expect(shot.getByTestId("scene-lab-use-try")).toBeVisible();
    await expect(shot.getByTestId("scene-lab-build")).toHaveCount(0);
    // A warning has Copy fix prompt: it copies the warnings as the notes and opens the build steps on try 1.
    await expect(shot.getByTestId("scene-lab-issues")).toBeVisible();
    await shot.getByTestId("scene-lab-fix").click();
    await expect(shot.getByTestId("scene-lab-copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("Fix these problems of try 1, and change nothing else:");
    await expect(shot.getByTestId("scene-lab-from-current")).toBeChecked();
    await expect(shot.locator("label.olf-check")).toHaveText("Start from try 1");
    await expect(shot.getByTestId("scene-lab-drop")).toBeVisible();
    // Drop the agent's HTML file: Vinci reads its vinci-scene JSON, saves try 2 in try 1's room, and the build steps close.
    const html = `<!doctype html><html><body><script type="application/json" id="vinci-scene">${JSON.stringify(answer)}</script><script>const preview = {};</script></body></html>`;
    const files = await page.evaluateHandle((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], "e02-s03-sh014.html", { type: "text/html" }));
      return data;
    }, html);
    await shot.getByTestId("scene-lab-drop").dispatchEvent("drop", { dataTransfer: files });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(2);
    await expect(shot.getByTestId("scene-lab-drop")).toHaveCount(0);
    await expect(shot.getByRole("button", { name: "Play" })).toBeVisible(); // a walk plays

    // The camera fields in the stage's side panel: a pan has a direction; Render is here too.
    await shot.getByTestId("shot-move").selectOption("pan");
    await expect(shot.getByTestId("shot-direction")).toBeVisible();
    await shot.getByTestId("shot-direction").selectOption("left");
    await expect(shot.getByTestId("shot-direction")).toHaveValue("left");
    await shot.getByTestId("shot-camera").getByTestId("shot-render").selectOption("reference");
    await expect(shot.getByTestId("shot-camera").getByTestId("shot-render")).toHaveValue("reference");
    await page.screenshot({ path: path.join(shots, "shows_stage_camera_panel.png") });

    // Video step with a reference render and no pin video: one click back to the stage.
    await shot.getByTestId("shot-step-video").click();
    await shot.getByTestId("open-stage-pin").click();
    await expect(shot.getByTestId("scene-lab")).toBeVisible();

    // Motion: the walk's timing and speed, and the floor plan from above.
    await shot.getByTestId("scene-lab-open-motion").click();
    const lab = page.getByTestId("scene-lab-motion");
    const plan = lab.getByTestId("scene-lab-plan");
    await expect(plan).toBeVisible();
    // A hand-edit screen has no build steps: ⌘V of an answer there saves nothing (PR-Agent on #858).
    let pastes = 0;
    page.on("request", (req) => void (req.url().includes("/olf/scene/paste") && pastes++));
    await pasteText(JSON.stringify(answer));
    await page.waitForTimeout(300);
    expect(pastes).toBe(0);
    await expect(lab.getByTestId("scene-lab-walk-speed")).toHaveText("1.00 m · 0.25 m/s"); // 1 m in 4 s
    await lab.getByLabel("Start (s)").fill("2");
    await expect(lab.getByTestId("scene-lab-walk-speed")).toHaveText("1.00 m · 0.50 m/s");
    await expect(lab.getByTestId("scene-lab-changes")).toBeVisible();
    // Drag the start pin on the plan: the changes list and the place follow.
    const pin = await lab.getByTestId("scene-lab-plan-start").boundingBox();
    if (!pin) throw new Error("no start pin on the floor plan");
    await page.mouse.move(pin.x + pin.width / 2, pin.y + pin.height / 2);
    await page.mouse.down();
    await page.mouse.move(pin.x + pin.width / 2 - 40, pin.y + pin.height / 2 + 30, { steps: 5 });
    await page.mouse.up();
    await expect(lab.getByTestId("scene-lab-walk-speed")).not.toHaveText("1.00 m · 0.50 m/s"); // a longer walk now
    await page.screenshot({ path: path.join(shots, "shows_stage_floor_plan.png") });
    await lab.getByTestId("scene-lab-save").click();
    await expect(lab.locator("h3")).toContainText("try 3"); // the edit is a new try; tries 1 and 2 stay
    expect(errors).toEqual([]);
  });

  test("pins: cast legend, 3D name tags, a clean pin frame; camera: live move preview and the visual preset picker", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    // The frame Use renders logs its tag count: it must be 0 (no text in a model's input).
    const frames: unknown[] = [];
    page.on("console", async (msg) => {
      if (msg.text().startsWith("[shows] scene frame")) frames.push(await msg.args()[1]?.jsonValue());
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    const both = async (name: string) => {
      // Light and dark (Graphite) screenshots of the same state, for the PR.
      for (const theme of ["paper", "graphite"]) {
        await page.evaluate((t) => (t === "graphite" ? (document.documentElement.dataset.theme = t) : delete document.documentElement.dataset.theme), theme);
        await page.screenshot({ path: path.join(shots, `${name}_${theme === "graphite" ? "dark" : "light"}.png`) });
      }
    };
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const project = await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(sample)}`)).json();
    const pills = project.shots["e02/s03/sh014"].pills.start as { slot: string; name: string | null; id: string | null; stripe: string }[];
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await openEditor(page);
    const shot = page.getByTestId("shot-page");
    await shot.getByTestId("shot-step-stage").click();

    // Empty stage: the cast legend (sheet, stripes, name, slot) and the move preview, before any try.
    const legend = shot.getByTestId("scene-lab-from").getByTestId("cast-legend");
    await expect(legend.getByTestId("cast-legend-row")).toHaveCount(pills.length);
    await expect(legend.getByTestId("cast-legend-row").first()).toContainText(pills[0].name || pills[0].slot);
    await expect(legend.getByTestId("cast-legend-row").first().locator("code")).toHaveText(pills[0].slot);
    await expect(legend).toContainText("Stripes link each pin to its character sheet. The white dot on the head shows where the person faces.");
    const swatch = legend.getByTestId("stripe-swatch").first();
    expect(await swatch.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain("repeating-linear-gradient"); // stripes, not a flat dot
    expect(await swatch.evaluate((el) => el.style.getPropertyValue("--stripe"))).toBe(pills[0].stripe);
    const sheets = legend.getByTestId("cast-legend-sheet");
    expect(await sheets.count()).toBeGreaterThan(0);
    await expect.poll(() => sheets.first().evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const early = shot.getByTestId("scene-lab-move-preview");
    await expect(early).toBeVisible();
    await expect(early).toHaveAttribute("data-live", "1");
    await both("pins_stage_empty");

    // The Shot camera panel: the preview follows Move and Direction at once.
    await shot.getByTestId("scene-lab-edit-camera").click();
    await expect(early).toHaveCount(0); // one preview: the panel's
    const preview = shot.getByTestId("shot-move-preview");
    await shot.getByTestId("shot-move").selectOption("pan");
    await expect(preview).toHaveAttribute("data-move", "pan");
    await shot.getByTestId("shot-direction").selectOption("left");
    await expect(preview).toContainText("Pan left");
    await expect(preview.locator("svg")).toHaveAttribute("aria-label", /Camera move preview: Pan left/);
    await both("camera_preview_pan");

    // The visual preset picker: cards by family, each with its move, its intent and $0 engine or Model.
    await shot.getByTestId("shot-camerawork-browse").click();
    const picker = page.getByTestId("camerawork-picker");
    await expect(picker).toBeVisible();
    const card = picker.locator('[data-testid="camerawork-card"][data-value="anime/tu-to-eyes"]');
    await expect(card).toContainText("Track up to the eyes");
    await expect(card).toContainText("Push from a close-up to the eyes for a realization or a decision.");
    await expect(card.getByTestId("camerawork-card-badge")).toHaveText("$0 engine");
    await expect(picker.locator('[data-value="anime/reaction-cu"]').getByTestId("camerawork-card-badge")).toHaveText("Model");
    await expect(card.getByTestId("camerawork-card-preview")).toHaveAttribute("data-live", "0"); // still until hovered
    await card.hover();
    await expect(card.getByTestId("camerawork-card-preview")).toHaveAttribute("data-live", "1");
    await expect(picker.getByTestId("camerawork-none")).toBeFocused(); // no preset yet: None is the picked card
    // Modal: Tab stays inside the picker, both ways (CodeRabbit on #861).
    for (const key of ["Shift+Tab", "Shift+Tab", "Tab", "Tab"]) {
      await page.keyboard.press(key);
      expect(await picker.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
    // A focused card keeps playing when the pointer passes over it and leaves (CodeRabbit on #861).
    await card.focus();
    await card.hover();
    await page.mouse.move(5, 5);
    await expect(card.getByTestId("camerawork-card-preview")).toHaveAttribute("data-live", "1");
    await picker.getByTestId("camerawork-none").focus();
    await both("preset_picker_open");
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(shot.getByTestId("shot-camerawork-browse")).toBeFocused();
    await shot.getByTestId("shot-camerawork-browse").click();
    await card.click(); // a pick copies the template, as the menu does
    await expect(picker).toHaveCount(0);
    await expect(shot.getByTestId("shot-camerawork")).toHaveValue("cam/tu-to-eyes");
    await expect(shot.getByTestId("shot-move")).toHaveValue("push_in");
    await expect(preview).toHaveAttribute("data-move", "push_in");
    await shot.getByTestId("shot-camerawork-browse").click();
    await expect(picker.locator('[data-value="cam/tu-to-eyes"]')).toHaveAttribute("aria-pressed", "true");
    await picker.getByTestId("camerawork-none").click(); // None clears it
    await expect(shot.getByTestId("shot-camerawork")).toHaveValue("");

    // Reduced motion: the preview holds still, with start → end arrows.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await shot.getByTestId("shot-move").selectOption("push_in");
    await expect(preview).toHaveAttribute("data-live", "0");
    await expect(preview.getByTestId("move-preview-arrow")).toHaveCount(4); // corner arrows: the frame tightens
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // A try: name tags float over the named pins in the 3D view (HTML, not WebGL pixels).
    const slots = pills.map((pill) => pill.slot);
    const answer = {
      set: [{ name: "table", shape: "box", size: [1.2, 0.75, 0.8], at: [1.5, 0, -1], turn: 30 }],
      camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] },
      cast: slots.map((slot, i) => ({ slot, at: [i * 1.2 - 0.6, 0, 0] })),
    };
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "try.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(answer)) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    const tags = shot.locator(".scene-lab-view .scene-lab-tag");
    const named = pills.filter((pill) => pill.name);
    await expect(tags).toHaveCount(named.length);
    await expect(tags.first()).toHaveText(named[0].name || "");
    await expect(tags.first()).toBeVisible();
    await both("pins_stage_tags");

    // Use: the frame for the keyframe model is rendered with no tags; the Keyframe layout shows the legend.
    await shot.getByTestId("scene-lab-use-try").click();
    const ok = shot.getByRole("alertdialog").getByRole("button", { name: "Confirm" }); // "It replaces this shot's own pills."
    await ok.click({ timeout: 3_000 }).catch(() => undefined); // asked only when the shot has its own pills or keyframes
    await expect.poll(() => frames.length).toBeGreaterThan(0);
    expect(frames.every((one) => (one as { tags: number }).tags === 0)).toBe(true);
    await shot.getByTestId("shot-step-keyframe").click();
    const layout = shot.getByTestId("shot-storyboard");
    await expect(shot.getByTestId("shot-preview-layout")).toBeVisible(); // the preview shows the layout ...
    await expect(layout.getByAltText("Keyframe layout of this shot")).toHaveCount(0); // ... so the side box does not repeat it
    await expect(layout.getByTestId("cast-legend-row")).toHaveCount(pills.length);
    await layout.scrollIntoViewIfNeeded();
    await both("pins_keyframe_legend");

    // Bible: a character's show-wide stripe badge, and a camerawork page's live move preview.
    await page.getByTestId("shot-back").click();
    await showAction(page, "Bible");
    const mira = page.locator('[data-testid="shows-entry"][data-entry="char/mira"]');
    await expect(mira.getByTestId("bible-stripe")).toContainText("pin");
    expect(await mira.getByTestId("bible-stripe-swatch").evaluate((el) => el.style.getPropertyValue("--stripe"))).toMatch(/^#[0-9a-f]{6}$/);
    await both("bible_character_badge");
    await page.getByTestId("shows-bible-list").getByRole("button", { name: "Slow push on an object" }).click();
    const cam = page.getByTestId("shows-entry");
    await expect(cam.getByTestId("camerawork-preview")).toBeVisible();
    await expect(cam.getByTestId("camerawork-preview")).toHaveAttribute("data-live", "1");
    await both("bible_camerawork_preview");
    expect(errors).toEqual([]);
  });

  test("hosted preset badge: an engine move says Local only on a host (COREPRODUC-834)", async ({ page }) => {
    await website(page);
    // A host serves no /olf/previs and refuses engine moves, so "$0 engine" would mislead there.
    await page.route("**/vinci-api/routes", async (route) => {
      const body = (await (await route.fetch()).json()) as { paths: Record<string, unknown> };
      delete body.paths["/olf/previs"];
      return route.fulfill({ json: body });
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    const shot = page.getByTestId("shot-page");
    await openStageCamera(shot);
    await shot.getByTestId("shot-camerawork-browse").click();
    const picker = page.getByTestId("camerawork-picker");
    const badge = picker.locator('[data-value="anime/tu-to-eyes"]').getByTestId("camerawork-card-badge");
    await expect(badge).toHaveText("Local only");
    await expect(badge).not.toHaveClass(/is-engine/); // muted, not the teal $0 badge
    await expect(badge).toHaveAttribute("title", /local Studio/);
    await expect(picker.locator('[data-value="anime/reaction-cu"]').getByTestId("camerawork-card-badge")).toHaveText("Model");
    for (const theme of ["paper", "graphite"]) {
      await page.evaluate((t) => (t === "graphite" ? (document.documentElement.dataset.theme = t) : delete document.documentElement.dataset.theme), theme);
      await picker.screenshot({ path: path.join(shots, `preset_badge_hosted_${theme === "graphite" ? "dark" : "light"}.png`) });
    }
  });

  test("export a show as .volf, then import it as a new show (COREPRODUC-699)", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    // Boot reads the page from the URL when it ends (GET /runs): a rail click before that is undone.
    const booted = page.waitForResponse((res) => res.url().split("?")[0].endsWith("/vinci-api/runs") && res.request().method() === "GET");
    await page.goto("/");
    await booted;
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    // The package Export downloads: the same bytes the top bar's Export link serves.
    const share = await page.request.get(`/vinci-api/olf/share?path=${encodeURIComponent(sample)}`);
    const tmp = mkdtempSync(path.join(os.tmpdir(), "volf-"));
    const file = path.join(tmp, "tidewatch.volf");
    writeFileSync(file, await share.body());
    let imported = "";
    try {
      // The list of shows arrives while the file dialog is open: the file is not lost (COREPRODUC-972).
      let list: () => void = () => undefined;
      const late = new Promise<void>((done) => (list = done));
      await page.route(/\/olf\/shows(\?|$)/, async (route) => {
        await late;
        await route.continue();
      });
      await page.locator('nav button[aria-label="Shows"]').click();
      await expect(page.getByTestId("shows-import")).toBeEnabled();
      const chooser = page.waitForEvent("filechooser");
      const answer = page.waitForResponse((res) => res.url().includes("/olf/import"));
      await page.getByTestId("shows-import").click();
      const dialog = await chooser;
      list();
      await expect(page.getByTestId("shows-grid")).toBeVisible();
      await dialog.setFiles(file);
      const answered = String((await (await answer).json()).path);
      expect(path.basename(answered)).toMatch(/^tidewatch-\d+$/); // never over the sample
      imported = answered; // only a checked copy is removed at the end
      await expect(page.getByTestId("shows-notice")).toContainText("Imported Tidewatch");
      await expect(page.locator(".top-crumb")).toContainText("Tidewatch");
      // Both shows are called Tidewatch: the newest recent show proves the copy opened.
      await expect
        .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("vinci-shows-recent-v1") || "[]")[0]))
        .toBe(imported);
      await page.getByTestId("show-more").click();
      await expect(page.getByTestId("share")).toHaveText("Export");
      await page.screenshot({ path: path.join(shots, "shows_imported.png") });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      if (imported) rmSync(imported, { recursive: true, force: true });
    }
  });

  test("a 40 MB package imports through the Studio's proxy (COREPRODUC-710)", async ({ page }) => {
    test.setTimeout(180_000);
    // Before COREPRODUC-710 the Studio's proxy cut request bodies at 10 MB: this import hung.
    const tmp = mkdtempSync(path.join(os.tmpdir(), "volf-big-"));
    const file = path.join(tmp, "big.volf");
    execFileSync("python3", ["-c", `import os, zipfile
with zipfile.ZipFile(${JSON.stringify(file)}, "w", zipfile.ZIP_STORED) as z:
    z.writestr("big/project.yaml", "spec: olf/0.1\\nshow: big\\ntitle: Big Reel\\n")
    z.writestr("big/takes/clip.mp4", os.urandom(40 * 1024 * 1024))`]);
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    // The boot asks for /runs?project=… since the projects work: match the path, not the whole URL.
    const booted = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith("/vinci-api/runs") && res.request().method() === "GET");
    await page.goto("/");
    await booted;
    let imported = "";
    try {
      await page.locator('nav button[aria-label="Shows"]').click();
      const chooser = page.waitForEvent("filechooser");
      const answer = page.waitForResponse((res) => res.url().includes("/olf/import"), { timeout: 120_000 });
      await page.getByTestId("shows-import").click();
      await (await chooser).setFiles(file);
      const res = await answer;
      expect(res.status()).toBe(200);
      const answered = String((await res.json()).path);
      expect(path.basename(answered)).toMatch(/^big(-\d+)?$/);
      imported = answered;
      await expect(page.getByTestId("shows-notice")).toContainText("Imported Big Reel");
      await page.screenshot({ path: path.join(shots, "shows_import_40mb.png") });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      if (imported) rmSync(imported, { recursive: true, force: true });
    }
  });

  test("Close show sticks: no show opens by itself until one is opened (COREPRODUC-700)", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      // Only the first load starts clean, so a reload keeps the recent shows and the closed flag.
      if (!sessionStorage.getItem("e2e-clean")) localStorage.removeItem("vinci-shows-recent-v1");
      sessionStorage.setItem("e2e-clean", "1");
    });
    const loads: string[] = [];
    page.on("request", (req) => req.url().includes("/olf/project?") && loads.push(req.url()));
    const shows = page.locator('nav button[aria-label="Shows"]');
    const crumb = page.locator(".top-crumb");
    /** Leave Shows for Library and come back: the Shows page mounts again, as on a new visit. */
    const away = async () => {
      await page.locator('nav button[aria-label="Library"]').click();
      await expect(page).toHaveURL(/#library/);
      await shows.click();
    };
    /** The open screen stays: its list loaded (the page knows its routes) and no show loaded since `before`. */
    const stays = async (before: number) => {
      await expect(page.getByTestId("shows-grid")).toBeVisible();
      await expect(crumb).toHaveText("Shows");
      expect(loads.length).toBe(before);
    };
    // Boot reads the page from the URL when it ends (GET /runs): a rail click before that is undone.
    const booted = page.waitForResponse((res) => res.url().split("?")[0].endsWith("/vinci-api/runs") && res.request().method() === "GET");
    await page.goto("/");
    await booted;
    await shows.click();
    await page.getByTestId("shows-open-sample").click();
    await expect(crumb).toContainText("Tidewatch");
    await away();
    await expect(crumb).toContainText("Tidewatch"); // the newest show opens again on the next visit

    let before = loads.length;
    await showAction(page, "Close show");
    await stays(before);
    before = loads.length;
    await away();
    await stays(before);
    await page.screenshot({ path: path.join(shots, "shows_closed_stays.png") });
    before = loads.length;
    const rebooted = page.waitForResponse((res) => res.url().split("?")[0].endsWith("/vinci-api/runs") && res.request().method() === "GET");
    await page.reload(); // the URL is `#shows`, so the Studio opens on Shows
    await rebooted;
    await stays(before);

    // Opening a show clears the flag: the next visit opens it again.
    await page.getByTestId("shows-open-sample").click();
    await expect(crumb).toContainText("Tidewatch");
    await away();
    await expect(crumb).toContainText("Tidewatch");

    // A reload in flight at Close (as after a render or an edit) cannot bring the show back. The
    // reload is held until Close is done, then answered.
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    const asked = new Promise<void>((done) => (reached = done));
    await page.route("**/olf/project?**", async (route) => {
      reached();
      await hold;
      await route.continue();
    });
    await showAction(page, "Reload");
    await asked;
    await showAction(page, "Close show");
    await expect(page).toHaveURL(/#shows$/);
    const late = page.waitForResponse((res) => res.url().includes("/olf/project?"));
    release();
    await late;
    await page.waitForTimeout(500); // the late answer has landed
    await expect(crumb).toHaveText("Shows");
    await expect(page).toHaveURL(/#shows$/);
    await page.unroute("**/olf/project?**");
  });

  test("a long list on a phone, a cut that does not load, another show opening (COREPRODUC-890, 880, 879)", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
    });
    const home = mkdtempSync(path.join(os.tmpdir(), "vinci-two-shows-"));
    for (const name of ["first", "second"]) {
      cpSync(SAMPLE, path.join(home, name), { recursive: true });
      const manifest = path.join(home, name, "project.yaml");
      writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/^title:.*$/m, `title: ${name} show`));
    }
    const crumb = page.locator(".top-crumb");

    // More shows than the screen holds: the header keeps its height, above the search field.
    const many = Array.from({ length: 30 }, (_, i) => ({ path: `/x/show-${i}`, title: `Show ${i + 1}`, updated_at: "2026-12-20T10:00:00Z" }));
    await page.route(/\/olf\/shows(\?|$)/, (route) => route.fulfill({ json: { shows: many } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/#shows");
    await expect(page.getByTestId("shows-grid")).toContainText("Show 30");
    const head = (await page.locator(".shows-home .olf-head").boundingBox())!;
    const fresh = (await page.getByTestId("shows-new").boundingBox())!;
    expect(fresh.y + fresh.height).toBeLessThanOrEqual(head.y + head.height);
    expect((await page.locator(".shows-home-tools").boundingBox())!.y).toBeGreaterThanOrEqual(head.y + head.height);
    await page.screenshot({ path: path.join(shots, "shows_home_phone_many.png") });
    await page.unroute(/\/olf\/shows(\?|$)/);
    await page.setViewportSize({ width: 1440, height: 900 });

    const links: string[] = [];
    for (const name of ["first", "second"]) {
      await page.getByPlaceholder("/path/to/my-show").fill(path.join(home, name));
      await page.getByRole("button", { name: "Open folder" }).click();
      await expect(crumb).toContainText(`${name} show`);
      await expect(page).toHaveURL(/#shows\/.+\/direct\/e02/);
      links.push(new URL(page.url()).hash);
      if (name === "first") await showAction(page, "Close show");
    }
    const visit = (hash: string) => page.evaluate((to) => void (location.hash = to), hash);

    // The cut does not load: the page says why, with no notice for the same thing, and Try again loads it.
    let failing = true;
    await page.route("**/vinci-api/olf/cut?*", (route) => (failing ? route.fulfill({ status: 500, json: { detail: "boom" } }) : route.continue()));
    await visit(links[1].replace("direct", "cut"));
    await page.reload(); // the grid loaded this cut already
    await expect(page.getByTestId("cut-error")).toContainText("Could not load the cut: boom");
    await expect(page.getByText("boom")).toHaveCount(1);
    await page.screenshot({ path: path.join(shots, "shows_cut_failed.png") });
    failing = false;
    await page.getByTestId("cut-retry").click();
    await expect(page.getByTestId("cut-error")).toHaveCount(0);
    await expect(page.getByTestId("cut-loading")).toHaveCount(0);

    // Another show opens slowly: the previous one is not on screen, so a press cannot change it.
    let release: () => void = () => undefined;
    const hold = new Promise<void>((done) => (release = done));
    await page.route("**/olf/project?**", async (route) => {
      await hold;
      await route.continue();
    });
    await visit(links[0]);
    await expect(page.getByTestId("shows-switching")).toHaveText("Opening the show…");
    await expect(crumb).toHaveText("Shows");
    await expect(page.getByTestId("shows-page")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "shows_switching.png") });
    release();
    await expect(crumb).toContainText("first show");
    await expect(page.getByTestId("shows-switching")).toHaveCount(0);
  });

  test("invalid show, wrong folder, engine off", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    // A broken reference: the banner and the issues list explain it, and render stays off.
    const broken = path.join(mkdtempSync(path.join(os.tmpdir(), "olf-e2e-")), "tidewatch");
    cpSync(SAMPLE, broken, { recursive: true });
    const scene = path.join(broken, "episodes/e02/scenes/s03.yaml");
    writeFileSync(scene, readFileSync(scene, "utf8").replace("location: loc/lighthouse", "location: loc/attic"));
    await page.goto("/");
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-path").fill("/no/such/show");
    await page.getByRole("button", { name: "Open folder" }).click();
    await expect(page.getByTestId("shows-error")).toContainText("not an OLF project");
    await page.screenshot({ path: path.join(shots, "shows_wrong_folder.png") });

    await page.getByTestId("shows-path").fill(broken);
    await page.getByRole("button", { name: "Open folder" }).click();
    await expect(page.getByTestId("shows-health")).toHaveText("1 error");
    await expect(page.getByTestId("shows-banner")).toContainText("Render stays off");
    await page.screenshot({ path: path.join(shots, "shows_invalid.png") });
    // A shot that cannot resolve shows the engine's reason; the page asks for no plan (no 4xx/5xx).
    const asked: string[] = [];
    page.on("request", (req) => req.url().includes("/olf/shot") && asked.push(req.url()));
    await openEditor(page);
    await expect(page.getByTestId("render-box")).toContainText("unknown reference loc/attic");
    await expect(page.getByTestId("render-keyframe")).toBeDisabled();
    expect(asked).toEqual([]);
    await page.getByRole("button", { name: "Show issues" }).click();
    await expect(page.getByTestId("shows-issues")).toContainText("unknown reference loc/attic");
    await page.screenshot({ path: path.join(shots, "shows_issues.png") });

    // A daemon without vinci-olf lists no /olf routes: the page says so instead of failing.
    await page.route(/\/vinci-api\/(routes|openapi\.json)$/, (route) => route.fulfill({ json: { paths: {} } }));
    await page.reload();
    await page.locator('nav button[aria-label="Shows"]').click();
    await expect(page.getByTestId("shows-off")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "shows_off.png") });
  });

  test("previs: pills for a shot with no keyframe, the e-conte sheet, the animatic, the 180° line", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    // A second character in the scene (Mira's sheet stands in for his), and on sh015 a layout that
    // puts Mira at the right of Tomas.
    const tomas = path.join(sample, "bible/characters/tomas");
    cpSync(path.join(sample, "bible/characters/mira/sheet.png"), path.join(tomas, "sheet.png"));
    writeFileSync(path.join(tomas, "tomas.yaml"), "id: char/tomas\nname: Tomas Hale\ndescription: A retired keeper.\nsheet: sheet.png\n");
    const scene = path.join(sample, "episodes/e02/scenes/s03.yaml");
    const swapped = "    layout: { start: [{ slot: a, x: 0.7 }, { slot: b, x: 0.3 }] }\n    forms: { char/mira: ember }";
    writeFileSync(
      scene,
      readFileSync(scene, "utf8").replace("characters: [char/mira]", "characters: [char/mira, char/tomas]").replace("    forms: { char/mira: ember }", swapped),
    );
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();

    // A shot with no keyframe shows pills: who stands where, how large, and where they look.
    await openEditor(page, "e02/s03/sh015");
    const shot = page.getByTestId("shot-page");
    await expect(shot.getByTestId("pill")).toHaveCount(2);
    await expect(shot.locator('[data-testid="pill"][data-slot="a"]')).toHaveAttribute("data-facing", "left"); // she looks at him
    await page.screenshot({ path: path.join(shots, "shows_previs_pills.png") });
    await page.locator(".top-shows").getByRole("button", { name: "Next shot" }).click();
    await expect(shot).toHaveAttribute("data-shot", "e02/s03/sh016");
    await expect(shot.getByTestId("pill")).toHaveCount(1); // Tomas: the insert takes Mira out
    await page.getByTestId("shot-back").click();

    // The e-conte sheet, on the Cut page: a PDF at $0, linked under the buttons and served by the daemon.
    await showAction(page, "Cut");
    await page.getByTestId("previs-sheet").click();
    const files = page.getByTestId("previs-files");
    await expect(files).toContainText("previs/e02/e02-sheet.pdf", { timeout: 60_000 });
    await expect(files.locator("a")).toHaveCount(2); // the PDF and its one PNG page
    const pdf = await page.request.get(String(await files.locator("a").first().getAttribute("href")));
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    await page.screenshot({ path: path.join(shots, "shows_previs_sheet.png") });

    // The animatic: one MP4 of the episode, from pills here (no shot has a picture yet).
    await page.getByTestId("previs-animatic").click();
    await expect(files).toHaveText("previs/e02/e02-animatic.mp4", { timeout: 90_000 });
    // The mock render: every shot from its pills, no sound, the lines as subtitles.
    await page.getByTestId("previs-mock").click();
    await expect(files).toHaveText("previs/e02/e02-mock.mp4", { timeout: 90_000 });
    await expect(page.getByTestId("shows-notice")).toContainText("Mock render for e02: 3 cuts");

    // A two-shot sets the 180° line: the layout of sh015 crosses it, and its shot page says so.
    await page.getByTestId("shows-tab-direct").click();
    await openEditor(page);
    await openStageCamera(shot); // an empty stage keeps the camera fields behind Edit camera (#858)
    await shot.getByTestId("shot-camerawork").selectOption("anime/two-shot-axis");
    await expect(shot.getByTestId("shot-camerawork")).toHaveValue("cam/two-shot-axis");
    await shot.getByTestId("shot-step-keyframe").click();
    await expect(shot.getByTestId("pill")).toHaveCount(2); // the template's pills: Mira left, Tomas right
    await page.locator(".top-shows").getByRole("button", { name: "Next shot" }).click();
    await expect(shot).toHaveAttribute("data-shot", "e02/s03/sh015");
    await expect(shot.getByTestId("shot-crosses")).toHaveText(
      "Crosses the 180° line: e02/s03/sh014 has Mira Sol at the left of Tomas Hale",
    );
    // Canvas: the shape of a drawing larger than the frame, for a pan or a tilt across it (in Camera & move).
    await shot.getByTestId("shot-camera-details").locator("summary").click();
    await shot.getByTestId("shot-canvas").selectOption("21:9");
    await expect(shot.getByTestId("shot-canvas")).toHaveValue("21:9");
    await expect.poll(() => readFileSync(scene, "utf8")).toContain('canvas: "21:9"'); // the pick shows before the save ends
    await page.screenshot({ path: path.join(shots, "shows_previs_crosses.png") });
    expect(errors).toEqual([]);
  });

  test("a website: the Shows guide: the bible, one shot through the 3D stage to an approved video, the Cut, then closed and opened again", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    // No vinci-shows-guide-v1 here: a fresh browser shows the guide.
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.removeItem("vinci-shows-recent-v1");
    });
    await website(page); // the guide of the local Studio: shows-add.spec.ts
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    const guide = page.getByTestId("shows-guide");
    const ring = page.getByTestId("shows-guide-ring");
    // The ring sits 4 px outside its target; both are read on each poll, so a scroll in between does not matter.
    const ringOn = (el: Locator) =>
      expect
        .poll(async () => {
          const [r, t] = [await ring.boundingBox(), await el.boundingBox()];
          return r && t ? [r.x - t.x, r.y - t.y].map((d) => (Math.abs(d + 4) <= 1 ? -4 : Math.round(d))) : null; // 1 px for rounding
        })
        .toEqual([-4, -4]);
    // A screenshot waits for the scroll to end (the ring follows its target each frame) and the pictures to load.
    const snap = async (name: string) => {
      const at = () => page.evaluate(() => JSON.stringify(document.querySelector(".shows-guide-ring")?.getBoundingClientRect() ?? null));
      await expect
        .poll(async () => {
          const before = await at();
          await page.waitForTimeout(250);
          return before === (await at());
        })
        .toBe(true);
      await expect.poll(() => page.evaluate(() => [...document.images].every((img) => img.complete))).toBe(true);
      await page.screenshot({ path: path.join(shots, `${name}.png`), animations: "disabled" });
    };

    // 1: the ring sits on the two ways to start; the page around it is dimmed, and the card beside it does not cover it.
    await expect(guide).toHaveAttribute("data-step", "1");
    await expect(guide).toContainText("Show · 1 of 11");
    await expect(ring).toHaveClass(/is-dim/);
    await ringOn(page.locator('[data-guide="shows-start"]'));
    await snap("shows_guide_01_start");
    // 2: the wizard. Closing it goes back to step 1: the guide reads the page, not the clicks.
    await page.getByTestId("shows-new").click();
    await expect(guide).toHaveAttribute("data-step", "2");
    await expect(ring).not.toHaveClass(/is-dim/); // people type in the wizard: no dim
    await snap("shows_guide_02_setup");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(guide).toHaveAttribute("data-step", "1");

    // 3, 4: the bible. Open it, then the sheet lesson; Got it is saved, so a reload goes on to step 5.
    await page.getByTestId("shows-open-sample").click();
    await expect(guide).toHaveAttribute("data-step", "3");
    await expect(guide).toContainText("Open the bible");
    await snap("shows_guide_03_bible");
    await page.getByTestId("shows-section-bible").click();
    await expect(guide).toHaveAttribute("data-step", "4");
    await ringOn(page.getByTestId("sheet-view"));
    await snap("shows_guide_04_sheet");
    await page.getByTestId("shows-guide-next").click();
    await expect(guide).toHaveAttribute("data-step", "5");
    await page.reload();
    await expect(guide).toHaveAttribute("data-step", "5");
    // 5: from the bible, the ring goes to Storyboard, then to the first card.
    await page.getByTestId("shows-section-storyboard").click();
    await expect(guide).toContainText("Open a shot");
    await snap("shows_guide_05_open_shot");
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    const shot = page.getByTestId("shot-page");
    // 6: Stage. The ring goes to the Stage step, then the scene box, then Use as keyframe layout.
    await expect(guide).toHaveAttribute("data-step", "6");
    await expect(guide).toContainText("Stage the shot in 3D");
    await expect(shot.getByTestId("pill-frame")).toBeVisible(); // before the stage: the flat 2D pills
    await shot.getByTestId("shot-step-stage").click();
    // The empty stage is the build card: the ring goes around it, and the guide card sits beside it.
    await ringOn(shot.getByTestId("scene-lab-empty"));
    await snap("shows_guide_06_stage");
    // Copy the prompt to the agent (one click after opening the external-agent fold), then choose the HTML file it made: Vinci reads only its vinci-scene JSON.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await shot.locator('[data-testid="scene-lab-agent"] > summary').click();
    await shot.getByTestId("scene-lab-build").click();
    await expect(shot.getByTestId("scene-lab-copied")).toBeVisible();
    const project = await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(sample)}`)).json();
    const scene = {
      set: [{ name: "floorboard", shape: "box", size: [1, 0.05, 0.6], at: [0.6, 0, -0.4] }],
      camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] },
      cast: [{ slot: String(project.shots["e02/s03/sh014"].pills.start[0].slot), at: [0, 0, 0], faces: "camera" }],
    };
    const html = `<!doctype html><html><body><script type="application/json" id="vinci-scene">${JSON.stringify(scene)}</script><script type="module">const preview = { three: true };</script></body></html>`;
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "e02-s03-sh014.html", mimeType: "text/html", buffer: Buffer.from(html) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1, { timeout: 60_000 }); // saved at once
    await ringOn(shot.getByTestId("scene-lab-use-try"));
    await snap("shows_guide_06_stage_use");
    await shot.getByTestId("scene-lab-use-try").click();
    // 7: the keyframe follows the 3D layout, and the preview shows that frame, not the 2D pills.
    await expect(guide).toHaveAttribute("data-step", "7", { timeout: 60_000 });
    // The storyboard card of a staged shot shows its 3D frame (until a keyframe), not the 2D pills.
    await page.getByTestId("shot-back").click();
    const card = page.locator('[data-shot="e02/s03/sh014"]');
    await expect(card).toContainText("3D · ");
    await expect(card.locator("img")).toHaveCount(1);
    await snap("shows_guide_07_storyboard_3d");
    await card.click();
    await shot.getByTestId("shot-step-keyframe").click();
    await expect(shot.getByTestId("shot-preview-layout")).toBeVisible();
    await expect.poll(() => shot.getByTestId("shot-preview-layout").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0); // the saved 3D frame loads
    await expect(shot.getByTestId("pill-frame")).toHaveCount(0);
    await expect(ring).toHaveClass(/is-dim/);
    await expect.poll(async () => (await shot.getByTestId("render-keyframe").boundingBox())!.y + 40 < 900).toBe(true); // brought into view
    await snap("shows_guide_07_keyframe");
    // 8 to 10: approve the keyframe, render the video, approve the video ($0, demo).
    await shot.getByTestId("render-keyframe").click();
    await expect(guide).toHaveAttribute("data-step", "8", { timeout: 60_000 });
    await snap("shows_guide_08_approve");
    await shot.getByTestId("take-approve").click();
    await expect(guide).toHaveAttribute("data-step", "9");
    await snap("shows_guide_09_video");
    if (!(await shot.getByTestId("render-video").isVisible())) await shot.getByTestId("shot-step-video").click();
    await shot.getByTestId("render-video").click();
    await expect(guide).toHaveAttribute("data-step", "10", { timeout: 60_000 });
    await expect(guide).toContainText("Approve the video");
    await snap("shows_guide_10_approve_video");
    await shot.getByTestId("take-approve").click();
    // 11: the Cut. From the shot page the ring goes to ‹ Storyboard, then to Cut.
    await expect(guide).toHaveAttribute("data-step", "11");
    await ringOn(page.getByTestId("shot-back"));
    await snap("shows_guide_11_cut");
    await page.getByTestId("shot-back").click();
    await page.getByTestId("shows-section-cut").click();
    // Done in the Cut: the ring goes to Use approved takes, then to Export episode.
    await expect(guide).toHaveAttribute("data-step", "done");
    await expect(guide).toContainText("Your first shot is done");
    await ringOn(page.getByTestId("cut-use-approved"));
    await snap("shows_guide_12_done");
    await page.getByTestId("cut-use-approved").click();
    await ringOn(page.getByTestId("cut-export-button"));
    await snap("shows_guide_12_done_export");

    // Finish, then a reload: the guide stays closed.
    await page.getByTestId("shows-guide-close").click();
    await expect(guide).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("cut-page")).toBeVisible();
    await expect(guide).toHaveCount(0);
    // A person whose first open show already has videos (made before the guide) gets no guide: it closes quietly.
    await page.evaluate(() => localStorage.removeItem("vinci-shows-guide-v1"));
    await page.reload();
    await expect(page.getByTestId("cut-page")).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("vinci-shows-guide-v1"))).toBe("done");
    await expect(guide).toHaveCount(0);
    // Guide in the open-show top bar reopens the guide in place without closing the show.
    await page.getByTestId("shows-guide-open").click();
    await expect(guide).toHaveAttribute("data-step", "3");
    await snap("shows_guide_13_reopen_topbar");
    await page.getByTestId("shows-guide-close").click();
    await expect(guide).toHaveCount(0);
    // Guide on the Shows screen opens it again, from step 1.
    await showAction(page, "Close show");
    await page.getByTestId("shows-guide-open").click();
    await expect(guide).toHaveAttribute("data-step", "1");
    await snap("shows_guide_14_reopen_home");
    expect(errors).toEqual([]);
  });

  test("a website: UX QA regressions: mobile/narrow layout, HUD tag avoidance, contrast, a11y, presets, notices (COREPRODUC-836)", async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("response", (res) => {
      if (res.status() >= 400 && res.url().includes("/vinci-api/")) errors.push(`${res.status()} ${res.url()}`);
    });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
      localStorage.setItem("vinci-shows-guide-v1", "done");
      localStorage.setItem("vinci-shows-activity-open-v1", "0"); // on a phone it covers the page when other tests left notes
      localStorage.removeItem("vinci-shows-recent-v1");
    });

    const both = async (name: string) => {
      for (const theme of ["paper", "graphite"]) {
        await page.evaluate((t) => (t === "graphite" ? (document.documentElement.dataset.theme = t) : delete document.documentElement.dataset.theme), theme);
        await page.waitForTimeout(180); // let theme/rail transitions settle for crisp screenshots
        await page.screenshot({ path: path.join(shots, `${name}_${theme === "graphite" ? "dark" : "light"}.png`), animations: "disabled" });
      }
      await page.evaluate(() => delete document.documentElement.dataset.theme);
    };

    /** Assert zero document horizontal overflow and no collision between .top-shows and .top-meta. */
    const checkTopAndOverflow = async (label: string) => {
      const box = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const shows = document.querySelector(".top-shows")?.getBoundingClientRect();
        const meta = document.querySelector(".top-meta")?.getBoundingClientRect();
        const overlap =
          shows && meta
            ? !(shows.right <= meta.left + 1 || meta.right <= shows.left + 1 || shows.bottom <= meta.top + 1 || meta.bottom <= shows.top + 1)
            : false;
        return { overflow, overlap };
      });
      expect(box.overflow, `${label}: horizontal overflow`).toBeLessThanOrEqual(0);
      expect(box.overlap, `${label}: .top-shows overlaps .top-meta`).toBe(false);
    };

    /** Assert .scene-lab-tag does not overlap .scene-lab-tools. */
    const checkTagClearOfHud = async (label: string) => {
      await expect
        .poll(async () =>
          page.evaluate(() => {
            const tools = document.querySelector(".scene-lab-view .scene-lab-tools")?.getBoundingClientRect();
            const tags = [...document.querySelectorAll<HTMLElement>(".scene-lab-view .scene-lab-tag")].filter(
              (el) => getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0,
            );
            if (!tools || !tags.length) {
              return `missing(tools=${!!tools},all=${document.querySelectorAll(".scene-lab-view .scene-lab-tag").length},err=${document.querySelector(".scene-lab-view .olf-error")?.textContent || ""})`;
            }
            const hits = tags.some((el) => {
              const r = el.getBoundingClientRect();
              return !(r.right <= tools.left || tools.right <= r.left || r.bottom <= tools.top || tools.bottom <= r.top);
            });
            return hits ? "overlap" : "clear";
          }),
        )
        .toBe("clear");
      expect(label).toBeTruthy();
    };

    await website(page);
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const project = await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(sample)}`)).json();
    const slot = String(project.shots["e02/s03/sh014"].pills.start[0].slot);

    // 1. Desktop (1440x900): a11y labels, no COREPRODUC- in visible tooltips, HUD tag avoidance, push-in arrows, pins notice + clear on nav.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    const shot = page.getByTestId("shot-page");

    // The render box leads the side column: New keyframe and its price are above the fold at 1440x900.
    await expect.poll(async () => (await shot.getByTestId("render-keyframe").boundingBox())!.y + 40 < 900).toBe(true);
    // Camera & move is closed on the Keyframe step, and opens with the lens, the move and the presets (no Stage needed).
    const camera = shot.getByTestId("shot-camera-details");
    await expect(camera).toContainText("Camera & move · 50mm · push in");
    await expect(shot.getByTestId("shot-lens")).toHaveCount(0);
    await camera.locator("summary").click();
    await expect(camera.getByTestId("shot-lens")).toBeVisible();
    await expect(camera.getByTestId("shot-camerawork")).toBeVisible();
    await expect(camera.getByTestId("shot-render")).toHaveCount(0); // Render lives in the Video step's render box
    await both("qa_shot_keyframe_camera_1440");
    await camera.locator("summary").click();
    // Cast & props is a closed drawer that names who is in, so Dialogue sits higher (right under the description).
    const castDetails = shot.getByTestId("shot-cast-details");
    await expect(castDetails).not.toHaveAttribute("open");
    await expect(castDetails.locator("summary")).toContainText("Cast & props · Mira Sol");
    await expect(shot.getByTestId("shot-dialogue")).toBeVisible();
    await both("qa_shot_keyframe_cast_closed_1440");
    // Keyframe step selects have accessible names.
    for (const id of ["shot-framing", "shot-angle", "shot-canvas"]) {
      const name = await shot.getByTestId(id).getAttribute("aria-label");
      expect(name && name.trim().length, `${id} aria-label`).toBeGreaterThan(0);
    }
    // Video step selects have accessible names; Render options are plain English, the values stay OLF.
    await shot.getByTestId("shot-step-video").click();
    await expect(shot.getByTestId("shot-render").locator("option")).toHaveText(["Auto (AI video)", "AI video (model)", "2D pan/zoom ($0, local only)", "Follow 3D Stage camera (reference)"]);
    await expect(shot.getByTestId("shot-render").locator('option[value="engine"]')).toHaveCount(1);
    for (const id of ["shot-render", "video-model"]) {
      const name = await shot.getByTestId(id).getAttribute("aria-label");
      expect(name && name.trim().length, `${id} aria-label`).toBeGreaterThan(0);
    }

    // Stage step: open camera fields, check select labels (including template source), no leaked Plane IDs, and corner arrows clear of floor-plan inset.
    await openStageCamera(shot);
    await shot.getByTestId("shot-camerawork").selectOption("anime/tu-to-eyes");
    await expect(shot.getByTestId("shot-amount")).toHaveAttribute("aria-label", "Amount · template");
    await expect(shot.getByTestId("shot-render")).toHaveAttribute("aria-label", "Render · template");
    await shot.getByTestId("shot-camerawork").selectOption("");
    await expect(shot.getByTestId("shot-render")).toHaveAttribute("aria-label", "Render");
    await shot.getByTestId("shot-move").selectOption("pan");
    for (const id of ["shot-lens", "shot-move", "shot-ease", "shot-direction", "shot-render"]) {
      const name = await shot.getByTestId(id).getAttribute("aria-label");
      expect(name && name.trim().length, `${id} aria-label`).toBeGreaterThan(0);
    }
    await shot.getByTestId("shot-move").selectOption("push_in");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(shot.getByTestId("shot-move-preview").getByTestId("move-preview-arrow")).toHaveCount(4);
    const arrowHitsPlan = await shot.getByTestId("shot-move-preview").evaluate((el) => {
      const plan = el.querySelector(".move-preview-plan rect")?.getBoundingClientRect();
      const arrows = [...el.querySelectorAll('[data-testid="move-preview-arrow"]')].map((a) => a.getBoundingClientRect());
      if (!plan || arrows.length !== 4) return true;
      return arrows.some((r) => !(r.right <= plan.left || plan.right <= r.left || r.bottom <= plan.top || plan.bottom <= r.top));
    });
    expect(arrowHitsPlan, "push_in corner arrow overlaps floor-plan inset").toBe(false);
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Upload a tight CU/MCU 3D try where pin head projects near the top HUD pills; tag must stay clear of .scene-lab-tools.
    const cuAnswer = {
      set: [{ name: "table", shape: "box", size: [1.2, 0.75, 0.8], at: [1.5, 0, -1], turn: 30 }],
      camera: { at: [0, 1.55, 2.0], looks_at: [-0.15, 1.45, 0] },
      cast: [{ slot, at: [-0.25, 0, 0] }],
    };
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "cu.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(cuAnswer)) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    const leakedTitles = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[title]")].map((el) => el.title).filter((t) => /COREPRODUC-\d+/.test(t)),
    );
    expect(leakedTitles, "internal Plane IDs in visible title attributes").toEqual([]);
    await checkTagClearOfHud("desktop 1440");
    await both("qa836_stage_hud_1440");

    // Narrow (960x720): Stage 2-column grid stacks cleanly and name tag stays clear of HUD pills.
    await page.setViewportSize({ width: 960, height: 720 });
    await checkTopAndOverflow("narrow 960 stage");
    const stacked960 = await shot.locator(".scene-lab-grid > .olf-col").evaluateAll((cols) => {
      const [a, b] = cols.map((el) => el.getBoundingClientRect());
      return Boolean(a && b && b.top >= a.bottom - 1);
    });
    expect(stacked960, "scene-lab-grid stacked at 960px").toBe(true);
    await checkTagClearOfHud("narrow 960");
    await both("qa836_stage_narrow_960");

    // Use try: notice uses "pins" (not "pills"), 3D layout watermark has dark pill scrim, and navigating away clears the notice.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId("shows-guide-open")).toBeVisible();
    await shot.getByTestId("scene-lab-use-try").click();
    const ok = shot.getByRole("alertdialog").getByRole("button", { name: "Confirm" });
    await ok.click({ timeout: 3_000 }).catch(() => undefined);
    await expect(page.getByTestId("shows-notice")).toContainText("its frame and pins are this shot's keyframe layout");
    // Use lands on the Keyframe step, ready for New keyframe.
    await expect(shot.getByTestId("shot-step-keyframe")).toHaveAttribute("aria-current", "step");
    await expect(shot.getByTestId("render-keyframe")).toBeVisible();
    await expect(shot.getByTestId("shot-preview-layout")).toBeVisible();
    await expect.poll(() => shot.getByTestId("shot-preview-layout").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const tagBg = await shot.locator(".olf-preview img + .olf-pills-tag").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(tagBg).not.toBe("rgba(0, 0, 0, 0)");
    await both("qa836_keyframe_watermark_1440");
    await page.getByTestId("shot-back").click();
    await expect(page.getByTestId("shows-notice")).toHaveCount(0); // transient shot notice cleared on navigation

    // 2. Mobile (390x844): zero overflow, no top-bar collision, working mobile nav & Guide Step 3, stacked Stage & New Show wizard.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200); // let studio rail collapse settle
    await checkTopAndOverflow("mobile storyboard");
    await expect(page.getByTestId("shows-nav")).toBeVisible();
    await expect(page.getByTestId("shows-section-bible")).toBeVisible();
    await expect(page.getByTestId("shows-mobile-episode")).toBeVisible();
    await both("qa836_mobile_storyboard_390");

    // Reopen First-Shot Guide on mobile via the top-bar Guide button: Step 3 ("Open the bible") targets the visible Bible button with a ring.
    await page.getByTestId("shows-guide-open").click();
    const guide = page.getByTestId("shows-guide");
    await expect(guide).toHaveAttribute("data-step", "3");
    await expect(page.getByTestId("shows-guide-ring")).toBeVisible();
    const bibleRect = await page.getByTestId("shows-section-bible").boundingBox();
    const ringRect = await page.getByTestId("shows-guide-ring").boundingBox();
    expect(bibleRect && bibleRect.width > 0).toBe(true);
    expect(ringRect && bibleRect && Math.abs(ringRect.x - (bibleRect.x - 4)) <= 2 && Math.abs(ringRect.y - (bibleRect.y - 4)) <= 2).toBe(true);
    await page.screenshot({ path: path.join(shots, "qa836_mobile_guide_step3_390.png"), animations: "disabled" });
    await page.getByTestId("shows-guide-close").click();

    // Mobile nav reaches Bible (including All entries on a single-episode show), Shots, and Cut cleanly with zero overflow.
    await page.getByTestId("shows-section-bible").click();
    await expect(page.getByTestId("shows-entry")).toBeVisible();
    await expect(page.getByTestId("shows-mobile-entry")).toBeVisible();
    await expect(page.getByTestId("shows-mobile-scope")).toBeVisible();
    await expect(page.locator('[data-testid="shows-mobile-entry"] option[value="prop/bell"]')).toHaveCount(0);
    await page.getByTestId("shows-mobile-scope").selectOption("*");
    await expect(page.locator('[data-testid="shows-mobile-entry"] option[value="prop/bell"]')).toHaveCount(1);
    await page.getByTestId("shows-mobile-entry").selectOption("prop/bell");
    await expect(page.getByTestId("shows-entry")).toContainText(/Bell/i);
    await checkTopAndOverflow("mobile bible");
    await both("qa836_mobile_bible_390");

    await page.getByTestId("shows-section-cut").click();
    await expect(page.getByTestId("shows-tab-cut")).toBeVisible();
    await checkTopAndOverflow("mobile cut");
    await both("qa836_mobile_cut_390");

    // Back to Storyboard via Cut tab, open Shot page on mobile: crumb + shot ID legible, Stage stacked.
    await page.getByTestId("shows-tab-storyboard").click();
    await page.locator('[data-testid="shot-card"][data-shot="e02/s03/sh014"]').click();
    await checkTopAndOverflow("mobile shot keyframe");
    // The three steps stay one row at 390px (no 2+1 orphan) and none of them overflows its cell.
    const stepsRow = await shot.getByTestId("shot-steps").evaluate((nav) => {
      const cells = [...nav.children] as HTMLElement[];
      const tops = new Set(cells.map((el) => Math.round(el.getBoundingClientRect().top)));
      return { count: cells.length, rows: tops.size, clipped: cells.some((el) => el.scrollWidth > el.clientWidth + 1) };
    });
    expect(stepsRow, "mobile shot steps on one row").toEqual({ count: 3, rows: 1, clipped: false });
    await both("qa_mobile_shot_keyframe_390"); // render box, preview and Camera & move stack in one column
    const backAndIdOk = await page.evaluate(() => {
      const back = document.querySelector<HTMLElement>('[data-testid="shot-back"]');
      const code = document.querySelector<HTMLElement>(".top-crumb code");
      if (!back || !code) return false;
      const br = back.getBoundingClientRect();
      const cr = code.getBoundingClientRect();
      return br.width >= 60 && back.scrollWidth <= back.clientWidth + 1 && cr.width >= 40;
    });
    expect(backAndIdOk, "mobile shot back button and shot ID legible").toBe(true);
    await shot.getByTestId("shot-step-stage").click();
    await expect(shot.getByTestId("scene-lab-canvas")).toBeVisible();
    await checkTopAndOverflow("mobile shot stage");
    await checkTagClearOfHud("mobile 390");
    const stacked390 = await shot.locator(".scene-lab-grid > .olf-col").evaluateAll((cols) => {
      const [a, b] = cols.map((el) => el.getBoundingClientRect());
      return Boolean(a && b && b.top >= a.bottom - 1);
    });
    expect(stacked390, "scene-lab-grid stacked at 390px").toBe(true);
    await both("qa836_mobile_stage_390");

    // Open screen + New Show wizard on mobile: stacked 1-column form with full-width inputs.
    await page.getByTestId("shot-back").click();
    await showAction(page, "Close show");
    await checkTopAndOverflow("mobile shows home");
    await page.getByTestId("shows-new").click();
    await expect(page.getByTestId("shows-setup")).toBeVisible();
    await checkTopAndOverflow("mobile new show wizard");
    const wizardStacked = await page.evaluate(() => {
      const steps = document.querySelector(".setup-steps")?.getBoundingClientRect();
      const main = document.querySelector(".setup-main")?.getBoundingClientRect();
      const input = document.querySelector('[data-testid="setup-title"]')?.getBoundingClientRect();
      return Boolean(steps && main && input && main.top >= steps.bottom - 1 && input.width >= 260);
    });
    expect(wizardStacked, "New Show wizard stacked with full-width Title input on mobile").toBe(true);
    await both("qa836_mobile_wizard_390");
    expect(errors).toEqual([]);
  });

});
