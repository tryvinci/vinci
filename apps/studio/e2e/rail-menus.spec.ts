import { expect, test, type Page } from "@playwright/test";

// The rail's account menu and model picks. Bugs fixed on 2026-11-12 (reported in production):
// a clear scrim over the rail took the account menu's clicks, and the Image page replaced a model
// picked in the rail flyout (or picked on the page before a visit to another page) with its default.

async function openImage(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("vinci-onboard-v1", "done");
  });
  const booted = page.waitForResponse((res) => res.url().split("?")[0].endsWith("/vinci-api/runs") && res.request().method() === "GET");
  await page.goto("/");
  await page.locator('nav button[aria-label="Image"]').click();
  await expect(page.getByTestId("image-page")).toBeVisible();
  await booted;
}

/** Demo connects only mock, which has one image model: add a second, a copy of Mock PNG. */
async function addSecondImageModel(page: Page) {
  await page.route(/\/vinci-api\/models(\?|$)/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const png = body.models.find((row: { id: string }) => row.id === "mock:png:v1");
    if (png) body.models.push({ ...png, id: "mock:png:b", display_name: "Mock Still B" });
    await route.fulfill({ response: res, json: body });
  });
}

/** The image model name, of the two, that the chip does not show. */
function other(chip: string): string {
  return chip.includes("Mock Still B") ? "Mock PNG" : "Mock Still B";
}

/** The rail labels whose box cuts the lower part of p, g or y (COREPRODUC-966, since 2026-10-28, 0 reports). */
function cutLabels(page: Page) {
  return page.locator(".rail-label").evaluateAll((labels) =>
    labels.filter((el) => getComputedStyle(el).overflowY !== "visible" && el.scrollHeight > el.clientHeight).map((el) => el.textContent),
  );
}

test.describe("Rail menus", () => {
  // 2026-12-21: one Settings button holds Connect, Agents, Appearance and the rest (the footer and avatar menu left).
  test("the Settings button opens its sections", async ({ page }) => {
    await openImage(page);
    // Open it from the keyboard: in `next dev` the Next.js dev indicator covers the bottom-left button.
    await page.getByTestId("rail-settings").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".top h1")).toHaveText("Settings/General");
    const nav = page.locator(".settings-nav");
    await nav.getByRole("button", { name: "Connect" }).click();
    await expect(page.locator(".top h1")).toHaveText("Settings/Connect");
    await expect(page.getByTestId("rail-settings")).toHaveClass(/\bon\b/);
    await nav.getByRole("button", { name: "Appearance" }).click();
    await page.getByTestId("theme-toggle").getByRole("button", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "graphite");
    await page.getByTestId("theme-toggle").getByRole("button", { name: "Light" }).click();
    // COREPRODUC-777: Agents points an agent at the daemon's /mcp; claude.ai cannot reach it.
    await nav.getByRole("button", { name: "Agents" }).click();
    const card = page.getByTestId("agent-connect");
    await expect(card.locator('[data-agent="Claude Code"] pre')).toHaveText(/^claude mcp add --transport http vinci http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    await expect(card.locator('[data-agent="claude.ai"]')).toHaveCount(0);
  });

  test("a model picked in the Image flyout stays on the Image page", async ({ page }) => {
    await addSecondImageModel(page);
    await openImage(page);
    const chip = page.getByTestId("image-model-chip");
    const want = other((await chip.textContent()) || "");
    await page.locator('nav button[aria-label="Video"]').click();
    await expect(page.getByTestId("video-page")).toBeVisible();
    await page.locator('nav button[aria-label="Image"]').hover();
    const flyout = page.locator('.rail-entry:has(> button[aria-label="Image"]) .rail-flyout');
    await flyout.locator("button.flyout-row", { hasText: want }).click();
    await expect(page.getByTestId("image-page")).toBeVisible();
    await expect(chip).toContainText(want);
  });

  test("a model picked on the Image page stays after a visit to Video", async ({ page }) => {
    await addSecondImageModel(page);
    await openImage(page);
    const chip = page.getByTestId("image-model-chip");
    const want = other((await chip.textContent()) || "");
    await chip.click();
    await page.getByTestId("image-model-picker").getByRole("option", { name: new RegExp(want) }).click();
    await expect(chip).toContainText(want);
    await page.locator('nav button[aria-label="Video"]').click();
    await expect(page.getByTestId("video-page")).toBeVisible();
    await page.locator('nav button[aria-label="Image"]').click();
    await expect(page.getByTestId("image-page")).toBeVisible();
    await expect(chip).toContainText(want);
  });

  // Live UI check fixes (2026-11-12, app.tryvinci.com): the labels pushed the rail items down as it
  // widened, so a click hit the item below. Since the flat-glass theme (2026-11-15) the rail does not
  // widen at all: labels sit under the icons, so hover moves neither the items nor the page.
  // COREPRODUC-966 (first occurrence 2026-11-16): with the keyboard in the rail the labels grew, Image and
  // Video moved, and the upper half of the hidden group names showed.
  test("rail and page stay put on hover and with the keyboard", async ({ page }) => {
    await openImage(page);
    const rail = page.locator("nav#studio-rail");
    const places = () =>
      rail.evaluate((nav) =>
        [...nav.querySelectorAll(".rail-entry > button, :scope > button, .rail-label")].map((el) => {
          const { left, top, width } = el.getBoundingClientRect();
          return [left, top, width].map(Math.round).join();
        }),
      );
    const width = () => rail.evaluate((nav) => nav.getBoundingClientRect().width);
    const pageLeft = () => page.locator(".main").evaluate((el) => Math.round(el.getBoundingClientRect().left));
    await page.mouse.move(900, 450);
    await expect.poll(width).toBeLessThan(100);
    const before = [await width(), await places(), await pageLeft()];
    await rail.hover({ position: { x: 20, y: 300 } });
    await expect(rail.locator(".rail-label").first()).toBeVisible();
    expect([await width(), await places(), await pageLeft()]).toEqual(before);
    expect(await cutLabels(page)).toEqual([]);
    await page.mouse.move(900, 450);
    await page.keyboard.press("Tab");
    await expect(rail.locator("button:focus-visible")).toHaveCount(1);
    expect([await width(), await places(), await pageLeft()]).toEqual(before);
    await expect(rail.locator(".rail-section").first()).toBeHidden();
  });

  test("a rail click shuts its flyout until the pointer leaves", async ({ page }) => {
    await openImage(page);
    const video = page.locator('nav button[aria-label="Video"]');
    const flyout = page.locator('.rail-entry:has(> button[aria-label="Video"]) .rail-flyout');
    await video.hover();
    await expect(flyout).toBeVisible();
    await video.click();
    await expect(page.getByTestId("video-page")).toBeVisible();
    await expect(flyout).toBeHidden();
    await page.mouse.move(900, 450);
    await video.hover();
    await expect(flyout).toBeVisible();
  });

  // The search is the one list of all pages (COREPRODUC-1026). Two old faults that a review found, 0 reports: the arrow
  // keys took the mark out of sight, and "edit" found two tools of that category before the page Edit.
  test("the search: the mark stays in sight with the arrow keys, a still mouse marks nothing, and a name comes first", async ({ page }) => {
    await openImage(page);
    await page.getByTestId("search-open").click();
    const rows = page.locator(".command-list button");
    const last = rows.nth((await rows.count()) - 1);
    const { x, y, width, height } = (await page.locator(".command-list").boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2); // it stands over a row in the middle
    await expect(rows.first()).toHaveClass("on");
    await page.keyboard.press("ArrowUp"); // from the first row to the last one: the list moves under the mouse
    await expect(last).toBeInViewport({ ratio: 0.98 });
    await page.waitForTimeout(300); // a browser sends a mouse event of its own after a scroll
    await expect(last).toHaveClass("on");
    await page.keyboard.press("ArrowDown");
    await expect(rows.first()).toBeInViewport({ ratio: 0.98 });
    await page.waitForTimeout(300);
    await expect(rows.first()).toHaveClass("on");
    await page.mouse.move(x + width / 2, y + height / 2 + 4); // a mouse that moves marks its row
    await expect(rows.first()).not.toHaveClass("on");
    await page.keyboard.type("edit");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#edit$/);
  });

  // Bug fixed (first occurrence 2026-11-13, 1 report): on a phone each flyout was a glass card.
  test("on a phone the drawer lists the other features as plain rows", async ({ page }) => {
    await openImage(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator(".rail-menu").click();
    const drawer = page.locator("nav#studio-rail");
    await expect(drawer.getByRole("button", { name: "Upscale Still" })).toBeVisible();
    await expect(drawer.getByRole("button", { name: "Create Image" })).toBeHidden();
    await expect(drawer.locator(".rail-flyout").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(await cutLabels(page)).toEqual([]);
  });
});
