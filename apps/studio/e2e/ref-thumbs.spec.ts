import { expect, test, type Locator, type Page } from "@playwright/test";
import path from "node:path";

// An added picture stays on a click; its corner × removes it (a click on the picture removed it before).
const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const PNG = {
  name: "ref.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
};

/**
 * Open the Studio on a rail page of a new project, after boot (a click before boot ends is undone).
 * A new project per test: the board lives on the shared daemon, so another spec's nodes would hide
 * the Canvas start cards.
 */
async function open(page: Page, rail: "Canvas" | "Image" | "Library") {
  await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
  const made = await page.request.post("/vinci-api/projects", { data: { name: `e2e ${test.info().title.slice(0, 60)}` } });
  const { id } = (await made.json()) as { id: string };
  const booted = page.waitForResponse((res) => res.url().includes("/vinci-api/runs") && res.request().method() === "GET");
  await page.goto(`/?project=${id}`);
  await booted;
  await page.locator(`nav button[aria-label="${rail}"]`).click();
}

/** A click on the picture keeps it; hover shows the ×; the × removes it. */
async function clickKeepsThenRemove(page: Page, thumb: Locator, shot: string) {
  await expect(thumb).toHaveCount(1);
  await thumb.locator("img").click();
  await expect(thumb).toHaveCount(1);
  await thumb.hover();
  await expect(thumb.locator(".ref-remove")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: path.join(shots, shot) });
  await thumb.locator(".ref-remove").click();
  await expect(thumb).toHaveCount(0);
}

test("Image: a click on the reference keeps it; the × removes it", async ({ page }) => {
  await open(page, "Image");
  await page.getByTestId("image-bar").locator("input[type=file]").setInputFiles(PNG);
  await expect(page.getByRole("status").filter({ hasText: /^Reference added\.$/ })).toBeVisible();
  await clickKeepsThenRemove(page, page.locator(".image-ref-chip"), "ref_thumb_image.png");
  await expect(page.getByRole("status").filter({ hasText: /^Reference removed\.$/ })).toBeVisible();
});

test("Library: a click on an added image keeps it; the × removes it", async ({ page }) => {
  await open(page, "Library");
  await page.locator('input[aria-label="Add images"]').setInputFiles(PNG);
  await clickKeepsThenRemove(page, page.locator(".library-ref"), "ref_thumb_library.png");
  await expect(page.getByText("0/8 images")).toBeVisible();
});

test("Canvas inspector: a click on a reference slot keeps it; the × removes it", async ({ page }) => {
  await open(page, "Canvas");
  await page.locator('[data-start="t2i"]').click();
  const node = page.locator(".node[data-id]").first();
  await node.getByTestId("node-gear").click();
  const slots = page.getByTestId("insp-refs");
  const chooser = page.waitForEvent("filechooser");
  await slots.locator('[data-ref-role="style"] .insp-ref-empty').click();
  await (await chooser).setFiles(PNG);
  await clickKeepsThenRemove(page, slots.locator('[data-ref-role="style"] .insp-ref-thumb'), "ref_thumb_inspector.png");
  await expect(slots.locator('[data-ref-role="style"] .insp-ref-empty')).toBeVisible();
});
