import { expect, test, type Locator, type Page } from "@playwright/test";
import path from "node:path";
import { fakeRuns } from "./fake-runs";

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

async function openVideo(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("vinci-onboard-v1", "done");
  });
  await page.goto("/");
  await page.locator('nav button[aria-label="Video"]').click();
  await expect(page.getByTestId("video-page")).toBeVisible();
  await page.locator("h1").click();
  await expect(page.getByTestId("video-model-chip")).not.toHaveText("Model");
  await expect(page.getByTestId("video-duration")).toBeVisible();
}

/** The videos that the page does not paint where its layout has them: their own colour is not on a picture of the page. */
async function wrongPlaces(page: Page, videos: Locator): Promise<string[]> {
  const cards = await videos.evaluateAll((all) => all.map((el) => {
    const [box, canvas] = [el.getBoundingClientRect(), document.createElement("canvas")];
    const pen = canvas.getContext("2d")!;
    pen.drawImage(el as HTMLVideoElement, 0, 0, canvas.width, canvas.height);
    return { x: box.x + box.width / 2, y: box.y + box.height / 5, own: [...pen.getImageData(canvas.width / 2, canvas.height / 5, 1, 1).data] };
  }));
  const png = `data:image/png;base64,${(await page.screenshot()).toString("base64")}`;
  const reader = await page.context().newPage();
  const seen = await reader.evaluate(async ([src, points]) => {
    const [image, canvas] = [new Image(), document.createElement("canvas")];
    image.src = src;
    await image.decode();
    [canvas.width, canvas.height] = [image.width, image.height];
    const pen = canvas.getContext("2d")!;
    pen.drawImage(image, 0, 0);
    return points.map(({ x, y }) => [...pen.getImageData(Math.round(x), Math.round(y), 1, 1).data]);
  }, [png, cards] as const);
  await reader.close();
  return cards.flatMap(({ x, y, own }, i) => (own.some((value, k) => Math.abs(value - seen[i][k]) > 40) ? [`${Math.round(x)},${Math.round(y)}: ${own} is ${seen[i]}`] : []));
}

test.describe("Video page", () => {
  test("panel, how strip, overlay, generate, extend", async ({ page }) => {
    await openVideo(page);
    await expect(page.getByTestId("video-panel")).toBeVisible();
    await expect(page.getByTestId("video-how")).toBeVisible();
    await expect(page.getByTestId("video-how").locator("article")).toHaveCount(3);
    await expect(page.getByTestId("video-generate")).toContainText("$");
    await expect(page.getByTestId("video-mode-extend")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_empty_how.png"), fullPage: true });

    // COREPRODUC-647: no model edits a region, so the panel offers no dead-end Edit tab.
    await expect(page.getByTestId("video-panel").getByRole("tab")).toHaveText(["Create", "Motion control"]);
    await expect(page.getByTestId("video-tab-edit")).toHaveCount(0);

    await page.getByTestId("video-tab-motion-control").click();
    await expect(page.getByTestId("video-motion")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_motion_tab.png") });
    await page.getByTestId("video-tab-create").click();

    await page.getByTestId("video-preset-change").click();
    await expect(page.getByTestId("video-preset-overlay")).toBeVisible();
    // COREPRODUC-666: a menu after Magnific's, search on top, one line a model, no preview cards.
    await expect(page.getByTestId("video-preset-overlay").getByRole("searchbox", { name: "Search models" })).toBeFocused();
    await expect(page.getByTestId("video-preset-overlay").locator("video, img")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "video_preset_overlay.png"), fullPage: true });

    const mockPreset = page.getByTestId("video-preset-card").filter({ hasText: "Mock MP4" });
    const hasMock = (await mockPreset.count()) > 0;
    if (!hasMock) {
      await expect(mockPreset).toHaveCount(0);
      await page.keyboard.press("Escape");
      return;
    }
    await mockPreset.first().click();
    await expect(page.getByTestId("video-preset-overlay")).toHaveCount(0);
    await expect(page.getByTestId("video-duration")).toBeVisible();
    await expect(page.getByTestId("video-aspect")).toBeVisible();
    await expect(page.getByTestId("video-quality")).toBeVisible();
    await expect(page.getByTestId("video-audio")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "video_preset_applied.png") });

    await page.getByTestId("video-advanced").click();
    await expect(page.getByTestId("video-advanced-fields")).toBeVisible();
    await expect(page.getByTestId("video-steps")).toBeVisible();
    await expect(page.getByTestId("video-seed")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_advanced.png") });

    await page.getByTestId("video-prompt").fill("north-light oak cube, slow push-in");
    await page.getByTestId("video-generate").click();
    await expect(page.getByTestId("video-feed-pending")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_pending_card.png") });

    const clip = page.locator(".image-card video");
    await expect(clip).toBeVisible({ timeout: 45_000 });
    await expect.poll(() => clip.evaluate((el: HTMLVideoElement) => el.readyState >= 2)).toBe(true); // a frame, also in WebKit (COREPRODUC-989)
    await expect(page.getByTestId("video-feed-pending")).toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "video_feed_success.png"), fullPage: true });

    const card = page.locator(".image-card").first();
    await card.hover();
    await expect(page.getByTestId("video-card-hover")).toBeVisible();
    await expect(page.getByTestId("video-extend")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_card_hover.png") });

    await page.getByTestId("video-extend").click();
    await expect(page.getByTestId("video-mode-extend")).toHaveClass(/on/);
    await expect(page.getByTestId("video-ref-clip")).toBeVisible();
    await expect(page.getByTestId("video-prompt")).toHaveValue("north-light oak cube, slow push-in");
    await expect(page.getByTestId("video-ref-start")).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: path.join(shots, "video_extend_filled.png") });
  });

  test("Video Generates run side by side; one top-bar line (COREPRODUC-792)", async ({ page }) => {
    // Fake runs that go on until the test ends them: the first clip still runs at the second click.
    const runs = await fakeRuns(page);
    await openVideo(page);
    test.skip(!/Mock/.test((await page.getByTestId("video-model-chip").textContent()) || ""), "a connected provider hides mock");
    const generate = page.getByTestId("video-generate");
    const pending = page.getByTestId("video-feed-pending");
    await page.getByTestId("video-prompt").fill("north-light oak cube, slow push-in");
    await generate.click();
    await expect(pending).toHaveCount(1);
    await expect(generate).toBeEnabled();
    await page.getByTestId("video-prompt").fill("south-light walnut sphere, slow orbit");
    await generate.click();
    await expect(pending).toHaveCount(2);
    await expect.poll(() => runs.posts).toBe(2);
    await expect(generate).toBeEnabled();
    await page.screenshot({ path: path.join(shots, "video_parallel_two_running.png") });

    const log = page.locator(".top-log[role=status]");
    runs.end(1);
    await expect(pending).toHaveCount(1);
    await expect(log).toHaveText("Generating…");
    await page.screenshot({ path: path.join(shots, "video_parallel_first_ended.png") });
    // Video jobs show no pending cards on the Image page (PR #796 review: fallback cards leaked across pages).
    await page.locator('nav button[aria-label="Image"]').click();
    await expect(page.getByTestId("image-feed-pending")).toHaveCount(0);
    await page.locator('nav button[aria-label="Video"]').click();
    await expect(pending).toHaveCount(1);
    runs.end(2);
    await expect(pending).toHaveCount(0);
    await expect(log).toHaveText("Your clip is in History.");
    await page.screenshot({ path: path.join(shots, "video_parallel_both_ended.png") });
  });

  test("animate from Image fills the start frame", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
    });
    await page.goto("/");
    await page.locator('nav button[aria-label="Image"]').click();
    await expect(page.getByTestId("image-page")).toBeVisible();
    await page.getByTestId("image-model-chip").click();
    // count() does not wait: before the picker had rendered, this test skipped itself.
    await page.getByTestId("image-model-picker").getByRole("option").first().waitFor();
    const mockStill = page.getByRole("option", { name: /Mock PNG/ });
    if (await mockStill.count()) await mockStill.click();
    else {
      await page.keyboard.press("Escape");
      test.skip(true, "mock is hidden while a provider is connected and live spend is off");
    }
    // Find this run's still by its asset id: earlier specs on the same daemon leave other stills in the feed.
    const ran = page.waitForResponse(
      async (res) => /\/vinci-api\/runs(\/|$)/.test(new URL(res.url()).pathname) && Boolean((await res.json().catch(() => null))?.outputs?.length),
    );
    await page.getByTestId("image-prompt").fill("oak still for animate");
    await page.getByTestId("image-generate").click();
    const assetId = (await (await ran).json()).outputs[0];
    const card = page.locator(".image-card").filter({ has: page.locator(`img[src*="${assetId}"]`) });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await card.hover();
    const framed = page.waitForEvent("console", (msg) => msg.text().includes("start frame set aspect"));
    await card.getByTestId("image-animate").click({ force: true });
    await expect(page.getByTestId("video-page")).toBeVisible();
    await expect(page.getByTestId("video-ref-start")).toBeVisible();
    await expect(page.getByTestId("video-mode-references")).toHaveClass(/on/);
    // An aspect click stays with a start frame. Bug fixed (first occurrence 2026-11-12, live UI check):
    // the start frame's aspect came back on each render.
    await framed; // the frame sets the aspect once; a click after that must stay
    const pick = page.getByTestId("video-aspect").locator("button:not(.on)").first();
    const want = ((await pick.textContent()) || "").trim();
    await pick.click();
    await page.waitForTimeout(1500); // the old effect put the frame's aspect back within a render or two
    await expect(page.getByTestId("video-aspect").locator("button.on")).toHaveText(want);
    await page.screenshot({ path: path.join(shots, "video_animate_start_frame.png"), fullPage: true });
  });

  test("Video and Assets show each video in its place, with a frame (COREPRODUC-989)", async ({ page }) => {
    // In WebKit (the Mac app) both pages had empty boxes in wrong places, and the checkboxes of Assets had no size.
    const { id } = (await (await page.request.post("/vinci-api/projects", { data: { name: "e2e video places" } })).json()) as { id: string };
    for (const [prompt, aspect_ratio] of [["a red boat", "16:9"], ["a kite", "9:16"], ["rain", "1:1"], ["an old key", "16:9"], ["a hill", "9:16"]]) {
      const made = await page.request.post("/vinci-api/runs", { data: { skill: "@tryvinci/video-generate", model_id: "mock:mp4:v1", preference: "cheapest", project_id: id, inputs: { prompt, aspect_ratio, duration: 3, resolution: "1280x720" } } });
      expect(((await made.json()) as { state: string }).state).toBe("completed");
    }
    await page.setViewportSize({ width: 1280, height: 1100 });
    await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
    for (const [place, card] of [["video", ".image-card"], ["assets", ".assets-card"]]) {
      await page.goto(`/?project=${id}#${place}`);
      const videos = page.locator(`${card} video`);
      await expect(videos).toHaveCount(5);
      await expect.poll(() => videos.evaluateAll((all) => all.map((el) => (el as HTMLVideoElement).readyState >= 2))).toEqual(Array(5).fill(true));
      await expect.poll(() => wrongPlaces(page, videos), { message: place }).toEqual([]); // the cards can still move, and a frame can come late
      await page.screenshot({ path: path.join(shots, `${place}_video_places.png`) });
    }
    const [all, day] = [(await page.locator(".assets-group-head label").boundingBox())!, (await page.locator(".assets-group-head strong").boundingBox())!];
    expect(all.x + all.width).toBeLessThan(day.x);
    const pick = page.locator(".assets-check input").first();
    expect((await pick.boundingBox())!.width).toBeGreaterThan(12);
    await pick.click();
    await expect(page.getByTestId("assets-selection")).toContainText("1 selected");
  });

  test("Image and Video each keep their own aspect", async ({ page }) => {
    // Bug fixed (first occurrence 2026-11-12, live UI check): a visit to Video put its presets in the
    // shared aspect, so Image lost 9:16.
    await openVideo(page);
    await page.getByTestId("video-aspect").getByRole("button", { name: "21:9", exact: true }).click();
    await page.locator('nav button[aria-label="Image"]').click();
    await page.getByTestId("image-aspect").click();
    await page.locator(".image-chip-menu").getByRole("option", { name: "9:16" }).click();
    await expect(page.getByTestId("image-aspect")).toHaveText("9:16");
    await page.locator('nav button[aria-label="Video"]').click();
    await expect(page.getByTestId("video-aspect").locator("button.on")).toHaveText("21:9");
    await page.locator('nav button[aria-label="Image"]').click();
    await expect(page.getByTestId("image-aspect")).toHaveText("9:16");
  });

  test("narrow viewport stacks the panel", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      localStorage.setItem("vinci-onboard-v1", "done");
    });
    // An empty project: the help strip shows only on an empty feed, and earlier tests made runs (COREPRODUC-702).
    const made = await page.request.post("/vinci-api/projects", { data: { name: "e2e narrow video" } });
    await page.goto(`/?project=${((await made.json()) as { id: string }).id}`);
    await page.locator("button.rail-menu").click();
    await page.locator('nav button[aria-label="Video"]').click();
    await expect(page.getByTestId("video-page")).toBeVisible();
    await expect(page.getByTestId("video-panel")).toBeVisible();
    await expect(page.getByTestId("video-how")).toBeVisible();
    await page.screenshot({ path: path.join(shots, "video_narrow.png"), fullPage: true });
  });
});
