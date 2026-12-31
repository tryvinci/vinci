import { type Page, devices, expect, test } from "@playwright/test";
import path from "node:path";
import { boot } from "./planned-show";

/**
 * A phone gives its height to the talk (COREPRODUC-1117): low bars, one line for the title, and a message field that is one
 * row until a person writes in it, as in T3 Code.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const { defaultBrowserType: _browser, ...phone } = devices["Pixel 7"];
test.use({ ...phone, viewport: { width: 390, height: 700 } }); // what a phone's browser leaves of its screen

const high = (page: Page, one: string) => page.locator(one).evaluate((el) => Math.round(el.getBoundingClientRect().height));

for (const width of [390, 320])
  test(`the talk has most of the page, ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const world = await boot(page);
    const [form, field, model] = [page.getByTestId("composer"), page.getByTestId("composer-text"), page.getByTestId("agent-menu")];
    await expect(form).toHaveAttribute("data-rests", "true");
    expect(await high(page, ".olf-composer")).toBeLessThanOrEqual(48);
    expect(await high(page, ".olf-talk")).toBeGreaterThanOrEqual(525);
    // The title and the state of the talk are in the top bar, beside the name of the show, with one menu for both.
    const bar = page.locator(".top-shows");
    await expect(bar.getByRole("heading", { level: 1 })).toContainText("A lighthouse keeper");
    await expect(bar.getByTestId("thread-state")).toBeVisible();
    expect(await high(page, ".top")).toBeLessThanOrEqual(52);
    await expect(page.getByTestId("thread-more")).toHaveCount(0);
    await page.getByTestId("show-more").tap();
    for (const entry of ["thread-settle", "thread-rename", "all-shows"]) await expect(page.getByTestId(entry)).toBeInViewport({ ratio: 1 });
    await page.getByTestId("thread-rename").tap();
    await page.locator(".olf-thread-rename").fill("The keeper");
    await page.keyboard.press("Enter");
    await expect(bar.getByRole("heading", { level: 1 })).toHaveText("The keeper");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(shots, `room_rests_${width}.png`) });

    // Each part of the row is as large as a finger needs, and a press on the agent does not move it.
    for (const part of [model, page.getByTestId("composer-clip")]) expect((await part.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const before = await model.boundingBox();
    await model.tap();
    await expect(page.getByRole("menu")).toBeInViewport({ ratio: 1 });
    expect(await model.boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");

    // The row has the order of the open field: files, words, agent, mode, microphone, Send.
    const lefts = await Promise.all(["composer-clip", "composer-text", "agent-menu", "mode-menu", "composer-mic", "composer-send"].map(async (one) => (await page.getByTestId(one).boundingBox())?.x));
    expect(lefts.filter((x) => x !== undefined)).toEqual(lefts.filter((x) => x !== undefined).sort((a, b) => a! - b!));
    expect(lefts.length - lefts.filter((x) => x === undefined).length).toBeGreaterThanOrEqual(5);
    const kept = () => page.getByTestId("composer-send").boundingBox();
    const send = await kept();
    // A person writes: the field opens, the last words of the talk stay in view, and Send is there.
    await field.tap();
    await expect(form).not.toHaveAttribute("data-rests");
    expect(await kept()).toEqual(send); // its controls did not move
    await expect.poll(() => page.locator(".olf-talk").evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBeLessThanOrEqual(1);
    await field.fill("Only Shot 03, please.");
    await page.locator(".olf-panel-head h1").tap();
    await page.waitForTimeout(300);
    await expect(page.getByTestId("composer-send")).toBeVisible(); // words that wait keep it open
    await field.fill("");
    await page.locator(".olf-panel-head h1").tap();
    await expect(form).toHaveAttribute("data-rests", "true");
    expect(world.errors).toEqual([]);
  });
