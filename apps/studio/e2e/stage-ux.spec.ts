import { type Locator, type Page, expect, test } from "@playwright/test";
import { cpSync, rmSync } from "node:fs";
import path from "node:path";

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const SAMPLE = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const SHOT = "e02/s03/sh014";
const TABLE = { name: "table", shape: "box", size: [1.2, 0.75, 0.8], at: [1.8, 0, -1.5], turn: 30 }; // the scene's first room

/**
 * Stage UX (Phase 3): **Auto-stage this shot** stages the empty Stage in one click (`POST
 * /olf/scene/build`, price first; $0 in demo mode), **Auto-fix issues** stages a try's warnings
 * away, a named pin drags on the floor of the main 3D view and saves as one new try, and the own
 * agent steps (Copy prompt, drop the HTML file) still work, folded behind **Or use your own agent**
 * (open on a copy, a failed Auto-stage or a dragged file; ⌘V saves while folded). A try with no
 * named pin in the shot camera's frame says **No pins in frame** with **Switch to Free view**.
 * The console stays clean.
 */
test.describe("Stage UX: auto-stage, auto-fix, pin drag", () => {
  let errors: string[] = [];
  let sample = "";
  let slots: string[] = [];

  /** Open the sample show's shot on the Stage step (a fresh copy of the sample each test). */
  async function openStage(page: Page): Promise<Locator> {
    errors = [];
    page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (process.env.STAGE_UX_DEBUG && msg.text().includes("[shows]")) console.log(msg.text());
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
    sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    const project = await (await page.request.get(`/vinci-api/olf/project?path=${encodeURIComponent(sample)}`)).json();
    slots = (project.shots[SHOT].pills.start as { slot: string }[]).map((pill) => String(pill.slot));
    await page.locator('nav button[aria-label="Shows"]').click();
    await page.getByTestId("shows-open-sample").click();
    await page.locator(`[data-testid="shot-card"][data-shot="${SHOT}"]`).click();
    const shot = page.getByTestId("shot-page");
    await shot.getByTestId("shot-step-stage").click();
    await expect(shot.getByTestId("scene-lab-empty")).toBeVisible();
    return shot;
  }

  /** The shot's tries as the engine saved them. */
  async function tries(page: Page): Promise<{ try: number; request?: string; cast: { slot: string; at: number[] }[] }[]> {
    const lab = await (await page.request.get(`/vinci-api/olf/scene?path=${encodeURIComponent(sample)}&target=${encodeURIComponent(SHOT)}`)).json();
    return lab.tries;
  }

  /** No page wider than the screen. */
  async function noOverflow(page: Page, label: string): Promise<void> {
    const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(scroll, `horizontal overflow at ${label}`).toBeLessThanOrEqual(client);
  }

  /** Find a point on the slot's pin: scan down from its name tag until the canvas shows a grab cursor. */
  async function pinPoint(page: Page, shot: Locator, slot: string): Promise<{ x: number; y: number }> {
    const tag = await shot.locator(`.scene-lab-view .scene-lab-tag[data-slot="${slot}"]`).boundingBox();
    if (!tag) throw new Error(`no name tag for ${slot}`);
    const canvas = shot.locator(".scene-lab-view canvas");
    for (let dy = 8; dy < 400; dy += 6) {
      const at = { x: tag.x + tag.width / 2, y: tag.y + tag.height + dy };
      await page.mouse.move(at.x, at.y);
      if ((await canvas.evaluate((el) => el.style.cursor)) === "grab") return { x: at.x, y: at.y + 6 };
    }
    throw new Error(`no grab cursor under ${slot}'s tag`);
  }

  /** The own-agent fold ("Or use your own agent") of the open build steps. */
  const agent = (shot: Locator) => shot.getByTestId("scene-lab-agent");

  /** A scene answer with every named person at `z` (the camera stands at z = 6 and looks to -z). */
  const sceneAt = (z: number, walk = false) => ({
    set: [TABLE],
    camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] },
    cast: slots.map((slot, i) => ({ slot, at: [i * 1.4 - 0.7, 0, z], ...(walk ? { end: { at: [i * 1.4 - 0.2, 0, z] } } : {}) })),
  });

  /** Paste `text` anywhere on the page (⌘V), as the Studio sees it. */
  const pasteText = (page: Page, text: string) =>
    page.evaluate((t) => {
      const data = new DataTransfer();
      data.setData("text/plain", t);
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);

  async function drag(page: Page, from: { x: number; y: number }, dx: number): Promise<void> {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y, { steps: 8 });
    await page.mouse.up();
  }

  test("auto-stage: a priced plan asks first; at $0 one click makes try 1 in 3D", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    const empty = shot.getByTestId("scene-lab-empty");
    // Auto-stage leads; the own agent steps stay below it (every old test id is there).
    await expect(empty.getByTestId("scene-lab-auto-build")).toHaveText("Auto-stage this shot");
    for (const id of ["scene-lab-build", "scene-lab-drop", "scene-lab-choose", "scene-lab-file", "scene-lab-request"]) await expect(empty.getByTestId(id)).toHaveCount(1);
    // The own-agent steps start folded: the empty Stage is Auto-stage and its notes.
    await expect(agent(empty)).not.toHaveAttribute("open");
    await expect(agent(empty).locator("summary")).toHaveText("Or use your own agent (Copy prompt / Drop HTML)");
    await expect(empty.getByTestId("scene-lab-build")).toBeHidden();
    await page.screenshot({ path: path.join(shots, "stage_ux_empty_desktop.png") });

    // A priced text model: the price question first, and Cancel spends nothing.
    let runs = 0;
    await page.route("**/vinci-api/olf/scene/build", async (route) => {
      const body = route.request().postDataJSON();
      if (body.dry_run) return route.fulfill({ json: { plan: [{ node: "text", model: "openai/gpt-5-mini", amount: 0.04 }], total: 0.04, text: null } });
      runs++;
      return route.continue();
    });
    await empty.getByTestId("scene-lab-auto-build").click();
    const confirm = empty.getByRole("alertdialog", { name: "Confirm spend" });
    await expect(confirm).toContainText("Stage this shot with openai/gpt-5-mini for $0.04?");
    await page.screenshot({ path: path.join(shots, "stage_ux_auto_confirm.png") });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(empty.getByTestId("scene-lab-auto-build")).toBeVisible();
    expect(runs).toBe(0);
    await page.unroute("**/vinci-api/olf/scene/build");

    // Demo mode is $0: one click stages the shot, no question.
    await empty.getByTestId("scene-lab-auto-build").click();
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1, { timeout: 60_000 });
    await expect(shot.getByTestId("scene-lab-canvas")).toBeVisible();
    await expect(shot.getByTestId("scene-lab-use-try")).toHaveText("Use as keyframe layout");
    await expect(shot.getByTestId("scene-lab-drag-hint")).toHaveText("Drag any pin to reposition");
    expect((await tries(page)).length).toBe(1);
    await page.screenshot({ path: path.join(shots, "stage_ux_auto_staged.png") });
    expect(errors).toEqual([]);
  });

  test("auto-fix: a try's warnings stage away in one click, next to Copy fix prompt", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    // Only the first of the shot's people: the check warns about the one left out.
    const answer = { set: [TABLE], camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] }, cast: [{ slot: slots[0], at: [0, 0, 0] }] };
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "try.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(answer)) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    const issues = shot.getByTestId("scene-lab-issues");
    await expect(issues).toBeVisible();
    await expect(issues.getByTestId("scene-lab-auto-fix")).toHaveText("Auto-fix issues");
    await expect(issues.getByTestId("scene-lab-fix")).toHaveText("Copy fix prompt");
    await page.screenshot({ path: path.join(shots, "stage_ux_auto_fix.png") });
    // Copy fix prompt opens + New try with the own-agent steps unfolded, ready for the fixed file.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await issues.getByTestId("scene-lab-fix").click();
    await expect(agent(shot)).toHaveAttribute("open", "");
    await expect(shot.getByTestId("scene-lab-copied")).toBeVisible();
    await expect(shot.getByTestId("scene-lab-drop")).toBeVisible();
    await issues.getByTestId("scene-lab-auto-fix").click();
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(2, { timeout: 60_000 });
    await expect(shot.getByTestId("scene-lab-try").nth(1)).toHaveAttribute("aria-pressed", "true"); // the fix shows
    const saved = await tries(page);
    expect(saved[1].request).toContain("Fix these problems of try 1, and change nothing else:");
    expect(errors).toEqual([]);
  });

  test("pin drag: move a pin in the shot camera and the free view, save once as a new try, or reset", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    const answer = {
      set: [TABLE],
      camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] },
      cast: slots.map((slot, i) => ({ slot, at: [i * 1.4 - 0.7, 0, 0] })),
    };
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "try.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(answer)) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    const named = shot.locator(".scene-lab-view .scene-lab-tag");
    await expect(named.first()).toBeVisible();
    const slot = String(await named.first().getAttribute("data-slot"));
    const before = (await tries(page))[0].cast.find((one) => one.slot === slot)!.at;

    // Shot camera: drag the pin 120 px to the right; the bar says who moved.
    await drag(page, await pinPoint(page, shot, slot), 120);
    const bar = shot.getByTestId("scene-lab-drag-bar");
    await expect(bar).toContainText("Moved");
    await expect(shot.getByTestId("scene-lab-drag-save")).toHaveText("Save as try 2");
    await page.screenshot({ path: path.join(shots, "stage_ux_drag_shot.png") });
    // Reset puts it back: nothing saved.
    await shot.getByTestId("scene-lab-drag-reset").click();
    await expect(bar).toHaveCount(0);
    expect((await tries(page)).length).toBe(1);

    // Free view: a drag on the background turns the view, not a pin.
    await shot.getByTestId("scene-lab-free").click();
    const view = (await shot.locator(".scene-lab-view canvas").boundingBox())!;
    await drag(page, { x: view.x + view.width - 30, y: view.y + view.height - 40 }, -40);
    await expect(bar).toHaveCount(0);
    // A drag on a pin moves the pin.
    await drag(page, await pinPoint(page, shot, slot), 100);
    await expect(bar).toContainText("Moved");
    await page.screenshot({ path: path.join(shots, "stage_ux_drag_free.png") });
    await shot.getByTestId("scene-lab-drag-save").click();
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(2);
    await expect(bar).toHaveCount(0);
    const saved = await tries(page);
    const after = saved[1].cast.find((one) => one.slot === slot)!.at;
    expect(saved[1].request).toContain("by hand from try 1");
    expect(Math.hypot(after[0] - before[0], after[2] - before[2])).toBeGreaterThan(0.1); // a new place on the floor
    expect(after[1]).toBe(before[1]); // still on the floor
    expect(errors).toEqual([]);
  });

  test("own agent: copy the prompt and drop the HTML file; no overflow at 1440 and 390", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    await noOverflow(page, "1440x900");
    // The fold opens and closes on its summary.
    const fold = agent(shot);
    await fold.locator("summary").click();
    await expect(fold).toHaveAttribute("open", "");
    await expect(shot.getByTestId("scene-lab-build")).toBeVisible();
    await expect(shot.getByTestId("scene-lab-drop")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "stage_ux_agent_open_desktop.png") });
    await fold.locator("summary").click();
    await expect(fold).not.toHaveAttribute("open");
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page, "390x844 empty");
    await shot.getByTestId("scene-lab-auto-build").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "stage_ux_empty_mobile.png"), fullPage: true });
    // Copy prompt, folded open.
    await fold.locator("summary").click();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await shot.getByTestId("scene-lab-build").click();
    await expect(shot.getByTestId("scene-lab-copied")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('id="vinci-scene"');
    await noOverflow(page, "390x844 agent open");
    await page.screenshot({ path: path.join(shots, "stage_ux_agent_open_mobile.png"), fullPage: true });
    const scene = { set: [TABLE], camera: { at: [0, 1.6, 6], looks_at: [0, 1.2, 0] }, cast: slots.map((slot, i) => ({ slot, at: [i * 1.2 - 0.6, 0, 0] })) };
    const html = `<!doctype html><html><body><script type="application/json" id="vinci-scene">${JSON.stringify(scene)}</script></body></html>`;
    const files = await page.evaluateHandle((text) => {
      const data = new DataTransfer();
      data.items.add(new File([text], "e02-s03-sh014.html", { type: "text/html" }));
      return data;
    }, html);
    await shot.getByTestId("scene-lab-drop").dispatchEvent("drop", { dataTransfer: files });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    await expect(shot.getByTestId("scene-lab-canvas")).toBeVisible();
    await noOverflow(page, "390x844 staged");
    await shot.getByTestId("scene-lab-canvas").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, "stage_ux_staged_mobile.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await noOverflow(page, "1440x900 staged");
    expect(errors).toEqual([]);
  });

  test("own agent folded: ⌘V saves; a dragged file and a failed Auto-stage open the fold", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    // A failed Auto-stage ($0 plan, a refused answer) opens the own-agent steps at once.
    await page.route("**/vinci-api/olf/scene/build", (route) =>
      route.fulfill({ json: route.request().postDataJSON().dry_run ? { plan: [], total: 0, text: null } : { error: "the model refused" } }),
    );
    await expect(agent(shot)).not.toHaveAttribute("open");
    await shot.getByTestId("scene-lab-auto-build").click();
    await expect(shot.getByTestId("scene-lab-error")).toContainText("the model refused");
    await expect(agent(shot)).toHaveAttribute("open", "");
    await expect(shot.getByTestId("scene-lab-build")).toBeVisible();
    await page.unroute("**/vinci-api/olf/scene/build");
    // Folded again, ⌘V anywhere still saves the agent's answer.
    await agent(shot).locator("summary").click();
    await expect(agent(shot)).not.toHaveAttribute("open");
    await pasteText(page, JSON.stringify(sceneAt(0)));
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    // + New try: folded; a file dragged over the build card unfolds the drop zone.
    await shot.getByTestId("scene-lab-new-try").click();
    await expect(agent(shot)).not.toHaveAttribute("open");
    await expect(shot.getByTestId("scene-lab-drop")).toBeHidden();
    const files = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(["{}"], "e02-s03-sh014.html", { type: "text/html" }));
      return data;
    });
    await shot.locator(".scene-lab-steps").dispatchEvent("dragenter", { dataTransfer: files });
    await expect(agent(shot)).toHaveAttribute("open", "");
    await expect(shot.getByTestId("scene-lab-drop")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("off frame: no pin in the shot camera says so; Switch to Free view shows them", async ({ page }) => {
    test.setTimeout(120_000);
    const shot = await openStage(page);
    // Everyone stands behind the camera (z = 12; it stands at z = 6 and looks to -z) and walks: Play shows too.
    await shot.getByTestId("scene-lab-file").setInputFiles({ name: "try.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(sceneAt(12, true))) });
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(1);
    const pill = shot.getByTestId("scene-lab-off-frame");
    const play = shot.getByRole("button", { name: "Play" });
    await expect(pill).toContainText("No pins in frame");
    await expect(shot.getByTestId("scene-lab-drag-hint")).toHaveCount(0);
    await expect(play).toBeVisible();
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await noOverflow(page, `${width}x${height} off frame`);
      await shot.getByTestId("scene-lab-canvas").scrollIntoViewIfNeeded();
      const [a, b] = [(await pill.boundingBox())!, (await play.boundingBox())!];
      expect(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height, `pill over Play at ${width}`).toBe(true);
      await page.screenshot({ path: path.join(shots, `stage_ux_off_frame_${width < 500 ? "mobile" : "desktop"}.png`) });
    }
    await pill.getByRole("button", { name: "Switch to Free view" }).click();
    await expect(shot.getByTestId("scene-lab-free")).toHaveAttribute("aria-pressed", "true");
    await expect(pill).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "stage_ux_off_frame_free_mobile.png") });
    // Back in the shot camera the pill returns; a try in frame has none.
    await shot.getByTestId("scene-lab-shot").click();
    await expect(pill).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot.getByTestId("scene-lab-new-try").click();
    await pasteText(page, JSON.stringify(sceneAt(0)));
    await expect(shot.getByTestId("scene-lab-try")).toHaveCount(2);
    await expect(pill).toHaveCount(0);
    await expect(shot.getByTestId("scene-lab-drag-hint")).toBeVisible();
    expect(errors).toEqual([]);
  });
});
