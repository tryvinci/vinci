import { type Page, expect } from "@playwright/test";

/** A narrow page has the viewer in a drawer: open it (a wide page has no bar). */
export async function openViewer(page: Page) {
  const picture = page.getByTestId("player-picture");
  const bar = page.locator('.olf-stage-bar[aria-expanded="false"]');
  await expect(picture.or(bar).first()).toBeVisible();
  if (await bar.count()) await bar.click();
  await expect(picture).toBeVisible();
  await page.locator(".olf-stage").evaluate(async (el) => void (await Promise.allSettled(el.getAnimations().map((one) => one.finished)))); // the drawer slides in
}

/** Open the picture's menu: a right-click, or a hold with touch. */
export async function pictureMenu(page: Page, touch = false) {
  await openViewer(page);
  const picture = page.getByTestId("player-picture");
  if (touch) {
    await picture.scrollIntoViewIfNeeded();
    const box = (await picture.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
    await expect(page.getByTestId("picture-menu")).toBeVisible();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await cdp.detach();
  } else await picture.click({ button: "right" });
  await expect(page.getByTestId("picture-menu")).toBeVisible();
}

/** Cite from the picture's menu: the frame on screen, or open a range (`cite-range-open`). */
export async function citeFrom(page: Page, item = "cite-frame", touch = false) {
  await pictureMenu(page, touch);
  await page.getByTestId(item)[touch ? "tap" : "click"]();
  await expect(page.getByTestId("picture-menu")).toHaveCount(0);
}

/** Close the drawer of a narrow page: the conversation is under it. */
export async function closeViewer(page: Page) {
  const close = page.getByTestId("takes-close");
  if ((await page.locator(".olf-review[data-narrow]").count()) && (await close.count())) await close.click();
}

/** Open the page's own ⋯ menu and press one of its items. */
export async function pageMenu(page: Page, item: string) {
  await page.getByTestId("viewer-more").click();
  await page.getByTestId(item).click();
}

/** Open each thread of the page: with more than one, they are rows at the start. */
export async function unfoldThreads(page: Page) {
  await expect(page.getByTestId("thread").first()).toBeVisible();
  const folded = page.locator('[data-testid="thread-row"][aria-expanded="false"]');
  for (let n = await folded.count(); n > 0; n -= 1) await folded.first().click();
}

/**
 * Press an item of the show's actions: in ⋯ of the top bar on a director page, a button of the bar on the
 * editor's pages (`Close show`, `Reload`).
 */
export async function showAction(page: Page, name: string) {
  const more = page.getByTestId("show-more");
  const plain = page.locator(".top-actions").getByRole("button", { name, exact: true });
  await expect(more.or(plain).first()).toBeVisible();
  if (await more.count()) {
    await more.click();
    await page.getByRole("menuitem", { name, exact: true }).click();
  } else await plain.click();
}

/** The editor of a shot with no approved take, as a person opens it: its card on the grid, then Open editor. */
export async function openEditor(page: Page, id = "e02/s03/sh014"): Promise<void> {
  await page.locator(`[data-testid="direct-card"][data-shot="${id}"]`).click();
  await page.getByTestId("direct-open-editor").click();
}

/** Approve the take on screen: in ⋯ of a wide page, with the drawer's button on a narrow one. */
export async function approveTake(page: Page) {
  const button = page.getByTestId("direct-approve");
  if (await button.count()) await button.click();
  else await pageMenu(page, "direct-approve-menu");
}

/** What ⋯ of a wide shot page says about the decision: "Approve", "Keep v2" or "Use v1", or why it is off. */
export async function expectDecision(page: Page, words: string | RegExp) {
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-approve-menu")).toContainText(words);
  await page.keyboard.press("Escape");
}
