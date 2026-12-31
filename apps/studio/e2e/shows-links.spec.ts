import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { boot, say } from "./planned-show";

/**
 * A link of the agent to a place in the app (COREPRODUC-1089): the director presses it and does not look for the way. Another
 * page of the Studio has the way back to the talk.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const WORDS = "These are stand-ins. For real ones: [Connect a provider](#keys). [See the shots](#show/e01), or [see the whole world](#show/world). Not a place: [this](#nowhere).";

for (const [name, width, height] of [["a computer", 1440, 900], ["a phone", 390, 700]] as const)
  test.describe(name, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 500 });
    test("the agent's links open pages and places, and a page leads back to the talk", async ({ page }) => {
      const world = await boot(page);
      say(world, "interim: false", WORDS);
      const link = page.getByTestId("message-link");
      const back = page.getByTestId("talk-back");
      await expect(link).toHaveText(["Connect a provider", "See the shots", "see the whole world"]);
      const talk = page.url();

      await link.first().click();
      await expect(page).toHaveURL(/#keys$/);
      await expect(page.getByRole("heading", { name: "Connect", exact: true })).toBeVisible();
      await expect(back).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: path.join(shots, `link_connect_${width}.png`) });
      await page.reload(); // a sign-in can load the page again
      await back.click();
      await expect(page).toHaveURL(talk);
      await expect(link).toHaveCount(3);

      // A film that the agent exported: the browser saves it, and the page stays.
      mkdirSync(path.join(world.dir, "exports/e01"), { recursive: true });
      writeFileSync(path.join(world.dir, "exports/e01/e01-16x9.mp4"), "a film");
      say(world, "interim: false", "[Save the film](#show/exports/e01/e01-16x9.mp4)");
      const saved = page.waitForEvent("download");
      await link.filter({ hasText: "Save the film" }).click();
      expect((await saved).suggestedFilename()).toMatch(/ e01-16x9\.mp4$/);
      await expect(page).toHaveURL(talk);

      await link.nth(2).click();
      await expect(page).toHaveURL(/#shows\/[^/]+\/world\/th-/); // the talk stays
      await page.goBack();
      await link.nth(1).click();
      await expect(page).toHaveURL(/#shows\/[^/]+\/direct\/e01\/th-/);

      // A page that the person opens in another way has no way back to an old talk.
      await page.evaluate(() => (location.hash = "#keys"));
      await expect(page.getByRole("heading", { name: "Connect", exact: true })).toBeVisible();
      await expect(back).toHaveCount(0);
      expect(world.errors).toEqual([]);
    });
  });
