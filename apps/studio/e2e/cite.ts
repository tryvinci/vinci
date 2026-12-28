import { type Locator, type Page, expect } from "@playwright/test";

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

/** One place of the show has a plainer name in ⋯ of a director page than on the editor's pages (COREPRODUC-1022). */
const IN_MENU: Record<string, string> = { "Close show": "All shows" };

/**
 * Press an item of the show's actions: in ⋯ of the top bar on a director page, a button of the bar on the
 * editor's pages (`Close show`, `Reload`). A director page has no Reload: it follows the files by itself.
 */
export async function showAction(page: Page, name: string) {
  const more = page.getByTestId("show-more");
  const plain = page.locator(".top-actions").getByRole("button", { name, exact: true });
  await expect(more.or(plain).first()).toBeVisible();
  if (await more.count()) {
    await more.click();
    await page.getByRole("menuitem", { name: IN_MENU[name] || name, exact: true }).click();
  } else await plain.click();
}

/** The page of a shot, as a person opens it: its card on the grid. */
export async function openShot(page: Page, id = "e02/s03/sh014"): Promise<void> {
  await page.locator(`[data-testid="direct-card"][data-shot="${id}"]`).click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", id);
}

/**
 * Each page as a website has it, by the local switch: only the old views (Storyboard and Shots) and the shot editor.
 * The local Studio has the grid and the shot page in place of them (COREPRODUC-971, 1012).
 */
export const website = (page: Page) => page.addInitScript(() => localStorage.setItem("vinci-shows-direct-v1", "0"));

/**
 * The bible of the open show, which only a website has: the local Studio has World in its place (COREPRODUC-1024). The
 * page stays a website until its storage says other words.
 */
export async function openBible(page: Page): Promise<void> {
  await expect(page).toHaveURL(/#shows\/[^/]+\/./); // the show is open: its address stays over the reload
  await page.evaluate(() => localStorage.setItem("vinci-shows-direct-v1", "0"));
  await page.reload();
  await page.getByTestId("shows-section-bible").click();
}

/** The shot editor of a website, from the card of the shot on the Storyboard. */
export async function openEditor(page: Page, id = "e02/s03/sh014"): Promise<Locator> {
  await page.locator(`[data-testid="shot-card"][data-shot="${id}"]`).click();
  const editor = page.getByTestId("shot-page");
  await expect(editor).toHaveAttribute("data-shot", id);
  return editor;
}

/** The 3D stage of the shot on screen, from ⋯ of its page. */
export async function openStage(page: Page): Promise<Locator> {
  await pageMenu(page, "direct-stage");
  const stage = page.getByTestId("shot-stage");
  await expect(stage).toBeVisible();
  return stage;
}

/** Approve the take on screen: in ⋯ of a wide page, with the drawer's button on a narrow one. */
export async function approveTake(page: Page) {
  const button = page.getByTestId("direct-approve");
  if (await button.count()) await button.click();
  else await pageMenu(page, "direct-approve-menu");
}

/** What ⋯ of a wide shot page says about the decision: "Approve", "Keep v2" or "Use v1", or why it is off; "": it asks for none. */
export async function expectDecision(page: Page, words: string | RegExp) {
  await page.getByTestId("viewer-more").click();
  if (words) await expect(page.getByTestId("direct-approve-menu")).toContainText(words);
  else {
    await expect(page.getByTestId("direct-stage")).toBeVisible();
    await expect(page.getByTestId("direct-approve-menu")).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
}

/**
 * A way of the page Shows: in its ⋯ menu, or on the page itself when there are no shows. A website draws the page with no
 * shows until its list is there, so this tries again.
 */
export async function showsWay(page: Page, id: "shows-open-sample" | "shows-import" | "shows-open-folder" | "shows-guide-open"): Promise<void> {
  const [way, more] = [page.getByTestId(id), page.getByTestId("shows-more")];
  await expect(async () => {
    if (!(await way.isVisible())) await more.click({ timeout: 1000 });
    await way.click({ timeout: 1000 });
  }).toPass();
}

/** Open a folder with its path, from the page Shows. */
export async function openFolder(page: Page, dir: string): Promise<void> {
  if (!(await page.getByTestId("shows-path").isVisible())) await showsWay(page, "shows-open-folder");
  await page.getByTestId("shows-path").fill(dir);
  await page.locator(".shows-path").getByRole("button", { name: "Open folder" }).click();
}
