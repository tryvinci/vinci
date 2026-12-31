import { type Page, expect, test } from "@playwright/test";
import path from "node:path";
import { boot, post } from "./planned-show";

/**
 * The model and the effort of a talk, as in T3 Code (COREPRODUC-1089), and a talk with no frame around it. The engine's half
 * is in tests/test_olf_models.py. The fake Claude Code of e2e/fake-adapters has models; no real agent runs.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

const button = (page: Page) => page.getByTestId("agent-menu");
const menu = async (page: Page) => (await button(page).click(), page.locator(".olf-agent-pick .float-menu"));
const model = (page: Page, id: string) => page.locator(`[data-testid="model-option"][data-model="${id}"]`);
const effort = (page: Page, id: string) => page.locator(`[data-testid="effort-option"][data-effort="${id}"]`);

/** A show whose talk has the agent's own model: a new talk has the last choice, and that can be one of another test. */
async function start(page: Page) {
  const world = await boot(page);
  const talk = { agent: "claude_code", path: world.dir, thread: world.thread };
  await page.request.get(`/vinci-api/olf/agents/model?${new URLSearchParams(talk)}`);
  await post(page, "/olf/agents/model", { ...talk, model: "default", effort: "default" });
  return world;
}

/** Send a note, and what the agent answers. */
async function asked(page: Page, answer: string) {
  await page.getByTestId("composer-text").fill("name your model");
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message").last()).toContainText(answer);
  await expect(page.getByTestId("agent-turn")).toHaveCount(0);
}

for (const width of [1440, 390, 320])
  test(`a talk has its model and its effort, ${width} px`, async ({ page }) => {
    const world = await start(page);
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    // The talk has no frame: its words start at the edge of the page.
    const talk = page.locator(".olf-threads");
    await expect(talk).toBeVisible();
    expect(await talk.evaluate((el) => [getComputedStyle(el).borderTopWidth, getComputedStyle(el).paddingLeft, getComputedStyle(el, "::before").content])).toEqual(["0px", "0px", "none"]);
    if (width < 500) expect(await page.locator(".olf-composer").evaluate((el) => [el.getBoundingClientRect().left, innerWidth - el.getBoundingClientRect().right])).toEqual([12, 12]);

    await menu(page);
    await page.locator('[data-testid="agent-option"][data-agent="claude_code"]').click();
    await expect(page.getByTestId("model-chosen")).toHaveText("Big 3"); // what its "Default (recommended)" stands for
    await expect(button(page)).toHaveAccessibleName("Agent: Claude Code, Big 3");
    expect(await page.getByTestId("model-chosen").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true); // all of its name
    await asked(page, "model default and effort default");

    // A model leaves the menu open for its effort, and an effort closes it.
    const open = await menu(page);
    // The agents are one line; it scrolls to the last one, which an arrow key also reaches.
    const line = page.getByTestId("agent-line");
    expect(new Set(await line.getByRole("menuitemradio").evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)))).size).toBe(1);
    const last = page.getByTestId("agent-option").last();
    if (await line.evaluate((el) => el.scrollWidth > el.clientWidth + 1)) await expect(line).toHaveAttribute("data-after", "");
    await last.focus();
    await expect(line).not.toHaveAttribute("data-after", "");
    await expect(last).toBeInViewport({ ratio: 0.95 });
    await expect(model(page, "default")).toHaveAttribute("aria-checked", "true");
    await model(page, "big").click();
    await expect(page.getByTestId("effort-option")).toHaveText(["Default", "Low", "High", "Max"]);
    const box = (await open.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path.join(shots, `model_menu_${width}.png`) });
    await effort(page, "max").click();
    await expect(open).toHaveCount(0);
    await expect(button(page)).toHaveAccessibleName("Agent: Claude Code, Big 3, Max effort");
    await expect(button(page)).toBeFocused();
    await asked(page, "model big and effort max");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

    // It stays after the page loads again, and a model with no efforts has none.
    await page.reload();
    await expect(button(page)).toHaveAccessibleName("Agent: Claude Code, Big 3, Max effort");
    await menu(page);
    await model(page, "small").click();
    await expect(page.getByTestId("effort-option")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await asked(page, "model small");
    expect(world.errors).toEqual([]);
  });

test("a new talk shows the last choice, and works with it", async ({ page }) => {
  const world = await start(page);
  const fresh = async () => {
    await page.evaluate((hash) => void (location.hash = hash), `#shows${world.at}new`);
    await expect(page.getByTestId("thread-message")).toHaveCount(0);
  };
  await menu(page);
  await page.locator('[data-testid="agent-option"][data-agent="claude_code"]').click();
  // Bug fixed before release (COREPRODUC-1089): a choice on the page of a new talk stayed there for the next new one, and the button showed it while the last choice worked.
  await fresh();
  await menu(page);
  await model(page, "small").click();
  await expect(page.getByTestId("model-chosen")).toHaveText("Small 3");
  await page.keyboard.press("Escape");
  await asked(page, "model small");
  await menu(page);
  await model(page, "big").click();
  await effort(page, "max").click();
  await fresh();
  await expect(button(page)).toHaveAccessibleName("Agent: Claude Code, Big 3, Max effort");
  await asked(page, "model big and effort max");
  await expect(button(page)).toHaveAccessibleName("Agent: Claude Code, Big 3, Max effort");
  expect(world.errors).toEqual([]);
});

test("an agent that is not signed in says why, and is asked again when the menu opens", async ({ page }) => {
  const asked: string[] = [];
  await page.route("**/olf/agents/model?*", (route) => {
    asked.push(new URL(route.request().url()).searchParams.get("again") || "");
    return route.fulfill({ json: { model: "", effort: "", models: [], efforts: [], error: "Authentication required" } });
  });
  const world = await boot(page);
  await expect(page.getByTestId("agent-chosen")).toHaveText("Cursor Agent");
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(asked).not.toContain("true");
  await page.setViewportSize({ width: 390, height: 844 });
  await menu(page);
  // The chosen agent shows, all of it and before the edge that fades.
  const [chosen, line] = await Promise.all(['[data-testid="agent-option"][aria-checked="true"]', '[data-testid="agent-line"]'].map((one) => page.locator(one).evaluate((el) => el.getBoundingClientRect().toJSON())));
  expect(chosen.right).toBeLessThanOrEqual(line.right);
  expect(chosen.left).toBeGreaterThanOrEqual(line.left);
  await expect(page.getByTestId("model-error")).toHaveText("No models to choose: Authentication required");
  await expect.poll(() => asked.at(-1)).toBe("true");
  expect(world.errors).toEqual([]);
});

test("a choice that the engine does not keep goes back, with its reason", async ({ page }) => {
  await start(page);
  await menu(page);
  await page.locator('[data-testid="agent-option"][data-agent="claude_code"]').click();
  await expect(page.getByTestId("model-chosen")).toHaveText("Big 3");
  await page.route("**/olf/agents/model", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 502, json: { detail: "it did not say its models: gone" } }) : route.continue()));
  await menu(page);
  await model(page, "small").click();
  await expect(page.getByTestId("model-error")).toContainText("it did not say its models: gone");
  await expect(model(page, "default")).toHaveAttribute("aria-checked", "true");
  // The arrows go through the agents, the models and the efforts.
  await model(page, "default").focus();
  await page.keyboard.press("ArrowDown");
  await expect(model(page, "big")).toBeFocused();
});
