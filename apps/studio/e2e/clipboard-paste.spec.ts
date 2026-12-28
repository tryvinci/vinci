import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

// COREPRODUC-809: ⌘V of a photo copied in WhatsApp, with no save and upload (Saheel, 18 Nov 2026 demo).
const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

/** Open the Studio on a rail page, after boot (a click before boot ends is undone). */
async function open(page: Page, rail: "Canvas" | "Image" | "Video" | "Library" | "Shows") {
  await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  const booted = page.waitForResponse((res) => res.url().includes("/vinci-api/runs") && res.request().method() === "GET");
  await page.goto("/");
  await booted;
  await page.locator(`nav button[aria-label="${rail}"]`).click();
}

/**
 * Paste a PNG as WhatsApp copies one (clipboard types: Files), or with text as Excel does.
 * `times` pastes go out in one task, before any upload ends. Returns whether the Studio took them (`defaultPrevented`).
 */
async function paste(page: Page, target = "body", text = "", times = 1, fill = "#075e54"): Promise<boolean> {
  return page.evaluate(
    async ({ target, text, times, fill }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 300;
      const g = canvas.getContext("2d")!;
      g.fillStyle = fill; // a different fill is a different file (asset id)
      g.fillRect(0, 0, 480, 300);
      g.fillStyle = "#dcf8c6";
      g.font = "bold 34px sans-serif";
      g.fillText("Photo from WhatsApp", 52, 160);
      const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/png"));
      let taken = true;
      for (let i = 0; i < times; i++) {
        const data = new DataTransfer();
        data.items.add(new File([blob], "image.png", { type: "image/png" }));
        if (text) data.setData("text/plain", text);
        const ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
        (document.querySelector(target) || document.body).dispatchEvent(ev);
        taken &&= ev.defaultPrevented;
      }
      return taken;
    },
    { target, text, times, fill },
  );
}

test("canvas: a pasted photo becomes a Media node, or fills the selected empty one; a menu keeps it", async ({ page }) => {
  await open(page, "Canvas");
  await expect(page.locator(".graph")).toBeVisible();
  const node = page.locator(".node[data-id]");
  const before = await node.count(); // the board is saved per project: a rerun starts with earlier nodes
  await page.screenshot({ path: path.join(shots, "paste_canvas_before.png") });

  expect(await paste(page)).toBe(true);
  await expect(node).toHaveCount(before + 1);
  await expect(node.nth(before).locator(".thumb img")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Pasted\.$/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_canvas_after.png") });

  // An open menu keeps the paste: no node behind it.
  await page.getByTestId("canvas-tool-add").click();
  expect(await paste(page)).toBe(false);
  await expect(node).toHaveCount(before + 1);

  // An empty Media node, selected (a new node opens selected): the paste fills it, no second node.
  await page.getByTestId("add-menu-search").fill("media");
  await page.getByTestId("add-menu").locator('[data-add="node:media"]').click();
  await expect(node).toHaveCount(before + 2);
  await expect(node.nth(before + 1).locator(".thumb img")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "paste_canvas_empty_media_selected.png") });
  // Two quick pastes: the first fills it, the second (its upload not done) makes a new node.
  expect(await paste(page, "body", "", 2)).toBe(true);
  await expect(node).toHaveCount(before + 3);
  await expect(node.nth(before + 1).locator(".thumb img")).toBeVisible();
  await expect(node.nth(before + 2).locator(".thumb img")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_canvas_filled_media.png") });

  // ? lists the key.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+?");
  await expect(page.locator(".shortcut-sheet")).toContainText("Paste a copied image or file");
  await page.screenshot({ path: path.join(shots, "paste_shortcut_sheet.png") });
});

test("Image: a pasted photo is the reference; an Excel copy in the prompt stays text", async ({ page }) => {
  await open(page, "Image");
  const prompt = page.getByTestId("image-prompt");
  await prompt.click();
  expect(await paste(page, '[data-testid="image-prompt"]', "Q3 | 1,204")).toBe(false);
  await expect(page.locator(".image-ref-chip")).toHaveCount(0);

  expect(await paste(page, '[data-testid="image-prompt"]')).toBe(true);
  await expect(page.locator(".image-ref-chip img")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Reference added\.$/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_image_reference.png") });
});

test("Video: a pasted photo goes in the start frame; the presets panel keeps it", async ({ page }) => {
  await open(page, "Video");
  await expect(page.getByTestId("video-page")).toBeVisible();
  await page.getByTestId("video-model-chip").click();
  await expect(page.getByTestId("video-preset-overlay")).toBeVisible();
  expect(await paste(page)).toBe(false);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("video-preset-overlay")).toHaveCount(0);
  expect(await paste(page)).toBe(true);
  await expect(page.getByTestId("video-ref-start")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_video_start.png") });
});

test("canvas: an upload that ends after a board page switch does not edit the new page", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(/\/vinci-api\/assets$/, async (route) => {
    if (route.request().method() === "POST") await held; // the upload is still going when the page changes
    await route.continue();
  });
  await open(page, "Canvas");
  await expect(page.locator(".graph")).toBeVisible();
  expect(await paste(page)).toBe(true);
  await page.getByTestId("page-add").click();
  await expect(page.locator(".node[data-id]")).toHaveCount(0);
  release();
  await expect(page.getByRole("status").filter({ hasText: "image.png is in Assets. The board changed before the upload ended." })).toBeVisible();
  await expect(page.locator(".node[data-id]")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "paste_canvas_page_switch.png") });
});

// COREPRODUC-811: the other places with one picture slot.
test("Library: a pasted picture is one more reference; text in the name field stays text", async ({ page }) => {
  await open(page, "Library");
  await expect(page.getByTestId("library-page")).toBeVisible();
  await page.getByTestId("library-name").click();
  expect(await paste(page, '[data-testid="library-name"]', "Soldier")).toBe(false);
  await expect(page.locator(".library-ref")).toHaveCount(0);
  expect(await paste(page, '[data-testid="library-name"]')).toBe(true);
  await expect(page.locator(".library-ref")).toHaveCount(1);
  await page.screenshot({ path: path.join(shots, "paste_library_ref.png") });
});

test("Adapts: a pasted picture is the source", async ({ page }) => {
  await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  await page.goto("/");
  await page.locator('nav button[aria-label="Image"]').hover();
  await page.getByRole("button", { name: "Adapts" }).click();
  await page.locator(".main").hover();
  await expect(page.getByTestId("effects-adapts-panel")).toBeVisible();
  expect(await paste(page)).toBe(true);
  await expect(page.locator(".adapt-source-frame img")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Source added\.$/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_adapts_source.png") });
});

test("Shows: on the new show's character step, a pasted picture is the sheet", async ({ page }) => {
  await open(page, "Shows");
  await page.goto("/#shows/new/by-hand"); // the form of a website, and of a computer with no agent
  await expect(page.getByTestId("setup-title")).toBeVisible();
  expect(await paste(page)).toBe(false); // the show step has no picture slot
  await page.getByTestId("setup-title").fill("Paste test");
  await page.getByTestId("setup-next").click();
  await expect(page.getByTestId("setup-char-name")).toBeVisible();
  expect(await paste(page, '[data-testid="setup-char-name"]', "Mira Sol")).toBe(false);
  expect(await paste(page)).toBe(true);
  await expect(page.getByTestId("setup-sheet")).toContainText("Sheet picked");
  await expect(page.locator("img.setup-sheet")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "paste_shows_sheet.png") });
});

test("Adapts: an older upload that ends later does not replace a newer pasted source", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  let first = true;
  let newest = "";
  await page.route(/\/vinci-api\/assets$/, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    if (first) {
      first = false;
      await held; // photo A is still uploading when photo B is pasted
      return route.continue();
    }
    const res = await route.fetch();
    newest = (await res.json()).id;
    await route.fulfill({ response: res });
  });
  await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  await page.goto("/");
  await page.locator('nav button[aria-label="Image"]').hover();
  await page.getByRole("button", { name: "Adapts" }).click();
  await page.locator(".main").hover();
  await expect(page.getByTestId("effects-adapts-panel")).toBeVisible();
  expect(await paste(page, "body", "", 1, "#aa3322")).toBe(true);
  expect(await paste(page, "body", "", 1, "#2233aa")).toBe(true);
  const img = page.locator(".adapt-source-frame img");
  await expect.poll(() => newest).not.toBe("");
  await expect(img).toHaveAttribute("src", new RegExp(newest));
  const ended = page.waitForResponse((res) => /\/vinci-api\/assets$/.test(res.url()) && res.request().method() === "POST");
  release();
  await ended;
  await page.waitForTimeout(500);
  await expect(img).toHaveAttribute("src", new RegExp(newest));
});
