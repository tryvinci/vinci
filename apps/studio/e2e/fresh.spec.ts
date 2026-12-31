import { expect, test } from "@playwright/test";
import { boot } from "./planned-show";

/** An open page takes a new version of Vinci by itself (COREPRODUC-1117): a phone keeps its page open while the computer updates. */
test("a new version on the computer: the page loads again when the person does not write, and keeps their words", async ({ page }) => {
  let build = '"one"';
  await page.route(/\/$/, (route) => (route.request().method() === "HEAD" ? route.fulfill({ status: build ? 200 : 502, headers: build ? { etag: build } : {} }) : route.fallback()));
  const world = await boot(page);
  const look = () => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
  const stays = async () => {
    await page.evaluate(() => void ((window as { mark?: boolean }).mark = true));
    await look();
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => (window as { mark?: boolean }).mark)).toBe(true);
  };
  await stays(); // the same version
  build = "";
  await stays(); // the computer starts again
  build = '"two"';
  await page.evaluate(() => void window.dispatchEvent(new Event("beforeunload"))); // a download: the page stays
  const field = page.getByTestId("composer-text");
  await field.fill("Only Shot 03");
  await stays(); // the person writes
  await field.blur();
  const loaded = page.waitForEvent("load");
  await look();
  await loaded;
  await expect(field).toHaveValue("Only Shot 03");
  await stays(); // once
  expect(world.errors).toEqual([]);
});
