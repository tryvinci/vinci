import { expect, test, type Locator, type Page } from "@playwright/test";
import path from "node:path";

// An added picture opens large on a click; its corner × removes it (a click on the picture removed it before).
// COREPRODUC-815: an Image reference shows its upload on the chip, not in the top-right status line.
const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
// A real picture (the Tidewatch sample sheet), so the large view shows something.
const PNG = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch/bible/characters/mira/sheet.png");

/**
 * Open the Studio on a rail page of a new project, after boot (a click before boot ends is undone).
 * A new project per test: the board lives on the shared daemon, so another spec's nodes would hide
 * the Canvas start cards.
 */
async function open(page: Page, rail: "Canvas" | "Image" | "Library") {
  await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  const made = await page.request.post("/vinci-api/projects", { data: { name: `e2e ${test.info().title.slice(0, 60)}` } });
  const { id } = (await made.json()) as { id: string };
  const booted = page.waitForResponse((res) => res.url().includes("/vinci-api/runs") && res.request().method() === "GET");
  await page.goto(`/?project=${id}`);
  await booted;
  await page.locator(`nav button[aria-label="${rail}"]`).click();
}

/** A click on the picture opens it large (Escape closes) and keeps it; hover shows the ×; the × removes it. */
async function clickKeepsThenRemove(page: Page, thumb: Locator, shot: string, beforeEscape?: () => Promise<void>) {
  await expect(thumb).toHaveCount(1);
  await thumb.locator(".ref-open").click();
  const view = page.getByRole("dialog", { name: "Reference" });
  await expect(view.locator("img, video")).toBeVisible();
  await expect(view.getByRole("button", { name: "Close" })).toBeFocused(); // focus moves into the view
  await page.keyboard.press("Tab");
  await expect(view.getByRole("button", { name: "Close" })).toBeFocused(); // and Tab stays inside it
  await view.locator("img, video").click(); // a click on the picture keeps the view open
  await expect(view).toBeVisible();
  await beforeEscape?.();
  await page.waitForTimeout(300); // after the 140 ms fade-in
  await page.screenshot({ path: path.join(shots, shot.replace(".png", "_open.png")) });
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(thumb).toHaveCount(1);
  await expect(thumb.locator(".ref-open")).toBeFocused(); // focus back on the thumbnail
  await thumb.hover();
  await expect(thumb.locator(".ref-remove")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: path.join(shots, shot) });
  await thumb.locator(".ref-remove").click();
  await expect(thumb).toHaveCount(0);
}

test("Image: a click on the reference opens it large; the × removes it", async ({ page }) => {
  await open(page, "Image");
  await page.getByTestId("image-bar").locator("input[type=file]").setInputFiles(PNG);
  await expect(page.getByRole("status").filter({ hasText: /^Reference added\.$/ })).toBeVisible();
  await clickKeepsThenRemove(page, page.locator(".image-ref-chip"), "ref_thumb_image.png");
  await expect(page.getByRole("status").filter({ hasText: /^Reference removed\.$/ })).toBeVisible();
});

test("Library: a click on an added image opens it large; the × removes it", async ({ page }) => {
  await open(page, "Library");
  await page.locator('input[aria-label="Add images"]').setInputFiles(PNG);
  await clickKeepsThenRemove(page, page.locator(".library-ref"), "ref_thumb_library.png");
  await expect(page.getByText("0/8 images")).toBeVisible();
});

test("Canvas inspector: a click on a reference slot opens it large; Escape closes only that; the × removes it", async ({ page }) => {
  await open(page, "Canvas");
  await page.locator('[data-start="t2i"]').click();
  const node = page.locator(".node[data-id]").first();
  await node.getByTestId("node-gear").click();
  const slots = page.getByTestId("insp-refs");
  const chooser = page.waitForEvent("filechooser");
  await slots.locator('[data-ref-role="style"] .insp-ref-empty').click();
  await (await chooser).setFiles(PNG);
  // Delete inside the view must not reach the canvas: the selected node stays.
  await clickKeepsThenRemove(page, slots.locator('[data-ref-role="style"] .insp-ref-thumb'), "ref_thumb_inspector.png", async () => {
    await page.keyboard.press("Delete");
    await page.keyboard.press("Backspace");
    await expect(page.locator(".node[data-id]")).toHaveCount(1);
  });
  await expect(slots.locator('[data-ref-role="style"] .insp-ref-empty')).toBeVisible();
});

test("Image: an uploading reference shows its preview and percent on the chip, not in the status line", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route(/\/vinci-api\/assets$/, async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await open(page, "Image");
  await page.getByTestId("image-bar").locator("input[type=file]").setInputFiles(PNG);
  const pending = page.locator(".image-ref-chip.pending");
  await expect(pending).toBeVisible();
  await expect(pending.locator("img")).toBeVisible();
  await expect(pending.locator(".ref-progress")).toHaveText(/%$/);
  await expect(page.getByRole("status").filter({ hasText: /Uploading/ })).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "ref_thumb_uploading.png") });
  release();
  await expect(pending).toHaveCount(0);
  await expect(page.locator(".image-ref-chip .ref-open img")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /^Reference added\.$/ })).toBeVisible();
});
