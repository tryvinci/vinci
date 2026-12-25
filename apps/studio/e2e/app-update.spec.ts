import { expect, test, type Page } from "@playwright/test";

// The Update button of the Mac and Windows apps (COREPRODUC-967). The daemon of a browser Studio has no
// `/update`, so these tests answer for the daemon of an app; tests/test_updates.py tests the real routes.

type Step = "current" | "available" | "downloading" | "ready";

/** Answer `/update…` like the daemon of an app at version 0.3.0. `posts` gets each press. */
async function openApp(page: Page, step: Step, refuse: Record<string, { status: number; detail: string }> = {}) {
  const now = { current: "0.3.0", version: step === "current" ? "" : "0.4.0", notes: "https://github.com/tryvinci/vinci/releases/tag/v0.4.0", step, percent: 0, error: "" };
  const posts: string[] = [];
  await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
  await page.route("**/vinci-api/routes", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { paths: { ...(await res.json()).paths, "/update": {} } } });
  });
  await page.route(/\/vinci-api\/update/, async (route) => {
    const press = route.request().method() === "POST" ? new URL(route.request().url()).pathname.split("/").pop() || "" : "";
    if (press) posts.push(`${press} ${route.request().postData()}`);
    if (refuse[press]) return route.fulfill({ status: refuse[press].status, json: { detail: refuse[press].detail } });
    if (press === "download") Object.assign(now, { step: "downloading", percent: 42, error: "" });
    await route.fulfill({ json: now });
  });
  await page.goto("/#settings");
  await expect(page.getByTestId("app-version")).toContainText("Vinci Studio 0.3.0.");
  return { now, posts, rail: page.getByTestId("rail-update"), box: page.getByTestId("update-box"), settings: page.getByTestId("app-version") };
}

test("an update: download it, then restart the app", async ({ page }) => {
  const refuse: Parameters<typeof openApp>[2] = { install: { status: 409, detail: "Vinci still works on something." } };
  const { now, posts, rail, box, settings } = await openApp(page, "available", refuse);
  await expect(settings).toContainText("Version 0.4.0 is available.");
  await rail.press("Enter"); // the dev indicator of Next.js can cover the lower left corner
  await expect(rail).toHaveText("42%");
  await rail.press("Enter"); // a second press does nothing
  now.percent = 100;
  await expect(rail).toHaveText("Checking");
  await expect(settings).toContainText("Checking version 0.4.0.");
  now.step = "ready";
  await expect(rail).toHaveText("Restart");
  await expect(settings).toContainText("Version 0.4.0 is ready.");
  await rail.press("Enter");
  await expect(box.getByRole("link", { name: "What's new" })).toHaveAttribute("href", /releases\/tag\/v0\.4\.0$/);
  await expect(page.getByTestId("update-go")).toBeFocused();
  // A run is in progress: say what a restart does to it, and ask again.
  await page.keyboard.press("Enter");
  await expect(box.getByRole("alert")).toHaveText("Vinci still works on something.");
  await page.keyboard.press("Escape");
  await rail.press("Enter");
  await expect(box.getByRole("alert")).toHaveCount(0); // a new start, because the run can have an end now
  await page.getByTestId("update-go").click();
  delete refuse.install;
  await page.getByRole("button", { name: "Restart anyway" }).click();
  await expect(page.getByTestId("update-go")).toHaveText("Restarting…");
  expect(posts).toEqual(["download {}", 'install {"anyway":false}', 'install {"anyway":false}', 'install {"anyway":true}']);
});

test("a refused and a stopped download say why, and can try again", async ({ page }) => {
  const refuse: Parameters<typeof openApp>[2] = { download: { status: 403, detail: "Move it to Applications." } };
  const { now, rail, box, settings } = await openApp(page, "available", refuse);
  await rail.press("Enter");
  await expect(box).toContainText("Move it to Applications."); // at once, because the person pressed
  await expect(rail).toHaveText("Retry");
  delete refuse.download;
  await page.getByTestId("update-go").click(); // Try again
  await expect(rail).toHaveText("42%");
  Object.assign(now, { step: "available", error: "The download stopped." });
  await expect(rail).toHaveText("Retry");
  await expect(box).toBeHidden(); // later, it does not take the page from the person
  await expect(settings).toContainText("The download stopped.");
  await settings.getByRole("button", { name: "Try again" }).click();
  await expect(rail).toHaveText("42%");
});

test("Settings looks for a new version when the person asks", async ({ page }) => {
  const refuse: Parameters<typeof openApp>[2] = { check: { status: 502, detail: "GitHub did not answer." } };
  const { now, rail, settings } = await openApp(page, "current", refuse);
  await expect(rail).toHaveCount(0);
  const check = settings.getByRole("button", { name: "Check for updates" });
  await check.click();
  await expect(settings).toContainText("GitHub did not answer.");
  delete refuse.check;
  await check.click();
  await expect(settings).toContainText("This is the newest version.");
  Object.assign(now, { step: "available", version: "0.4.0" });
  await check.click();
  await expect(settings).toContainText("Version 0.4.0 is available.");
  await expect(rail).toHaveText("Update");
});

test("the Studio in a browser has no Update button", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (req) => req.url().includes("/vinci-api/update") && asked.push(req.url()));
  await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
  const booted = page.waitForResponse((res) => res.url().endsWith("/vinci-api/routes"));
  await page.goto("/#settings");
  await booted;
  await expect(page.getByTestId("output-destination-settings")).toBeVisible();
  await expect(page.getByTestId("app-version")).toHaveCount(0);
  await expect(page.getByTestId("rail-update")).toHaveCount(0);
  expect(asked).toEqual([]);
});
