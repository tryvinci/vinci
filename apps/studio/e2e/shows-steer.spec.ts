import { expect, test } from "@playwright/test";
import path from "node:path";
import { boot, threads } from "./planned-show";

/**
 * A message while the agent works (COREPRODUC-1089): the agent reads it before its next step, in the same turn, and the page
 * says so until then. The engine's half is in tests/test_olf_steer.py.
 *
 * The fake agent of e2e/fake-cli is both kinds: as Claude Code it takes a message while it works, as Codex and OpenCode do, and
 * as Cursor Agent it reads it in the answer of a tool. No real agent and no paid model runs.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

for (const [agent, name, width] of [["claude_code", "Claude Code", 1440], ["cursor_agent", "Cursor Agent", 390]] as const) {
  test(`${name} reads a message while it works, ${width} px`, async ({ page }) => {
    const world = await boot(page);
    await page.setViewportSize({ width, height: 844 });
    const talk = page.getByTestId("thread-message");
    const turn = page.getByTestId("agent-turn");
    const field = page.getByTestId("composer-text");
    await page.getByTestId("agent-menu").click();
    await page.locator(`[data-testid="agent-option"][data-agent="${agent}"]`).click();
    const before = await talk.count();
    await field.fill("Check each shot, with care");
    await page.getByTestId("composer-send").click();
    await expect(turn).toContainText(`${name} is working · Reading the show`);
    await expect(page.getByTestId("unread")).toHaveCount(0); // it works on this one
    await field.fill("Only Shot 03, please.");
    await page.getByTestId("composer-send").click();
    // It is there at once, and not read yet: the agent goes on with its step.
    await expect(talk).toHaveCount(before + 2);
    await expect(talk.last().getByTestId("unread")).toHaveText("· not read yet");
    await expect(page.getByTestId("unread")).toHaveCount(1);
    await expect(turn).toContainText(`${name} is working`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.screenshot({ path: path.join(shots, `steer_unread_${width}.png`) });
    // Read, and done: the answer is about it, and both notes have one answer.
    await expect(talk.last()).toContainText("You wrote: Only Shot 03, please.");
    await expect(talk).toHaveCount(before + 3);
    await expect(page.getByTestId("unread")).toHaveCount(0);
    await expect(turn).toHaveCount(0);
    const now = await threads(page, world);
    expect(now.threads[0].messages.slice(-3).map((row: { by: { role: string } }) => row.by.role)).toEqual(["director", "director", "agent"]);
    await page.screenshot({ path: path.join(shots, `steer_read_${width}.png`) });
    expect(world.errors).toEqual([]);
  });
}
