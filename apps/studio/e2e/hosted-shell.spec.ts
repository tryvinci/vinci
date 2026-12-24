import { expect, test, type Page } from "@playwright/test";
import path from "node:path";

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

// The Studio inside a host (Vinci Platform): the doctor's host block names the pages it serves. Bugs fixed
// on 2026-11-12 (live UI check on app.tryvinci.com): a 401 at start showed the local Studio, All tools had
// empty tabs, the canvas offered starters no model could run, the access pill opened a menu at the far side,
// and image cards had a button that copied a vinci:// link. On 2026-11-13 (COREPRODUC-629): the account
// menu showed only the host name, not the signed-in user, and had no Sign out.

const HOST = {
  name: "Vinci Platform",
  currency: "credits",
  pages: ["image", "video", "canvas", "keys"],
  links: [{ title: "Dashboard", href: "/dashboard" }],
  home: { title: "Dashboard", href: "/dashboard" },
};

/** Serve the demo daemon as a host: its doctor gets the host block, and the voice model is gone. */
async function openHosted(page: Page, host: object = HOST) {
  await page.addInitScript(() => {
    localStorage.setItem("vinci-onboard-v1", "done");
    localStorage.setItem("vinci-shows-guide-v1", "done");
  });
  await page.route(/\/vinci-api\/doctor(\?|$)/, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), host } });
  });
  await page.route(/\/vinci-api\/models(\?|$)/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.models = body.models.filter((row: { id: string }) => row.id !== "mock:wav:v1");
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/");
  await expect(page.getByTestId("image-page")).toBeVisible();
}

test.describe("Hosted shell", () => {
  test("a 401 at start shows the session notice, not the local Studio", async ({ page }) => {
    await page.route(/\/vinci-api\/init$/, (route) =>
      route.fulfill({ status: 401, json: { detail: "Your session ended. Sign in again." } }),
    );
    await page.goto("/");
    await expect(page.getByTestId("session-ended")).toContainText("Your session ended");
    await expect(page.getByRole("button", { name: "Sign in again" })).toBeVisible();
    await expect(page.locator("nav#studio-rail")).toHaveCount(0);
  });

  test("Settings > Account shows the host's signed-in user and a Sign out link", async ({ page }) => {
    const photo = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#e85"/></svg>');
    await openHosted(page, {
      ...HOST,
      links: [...HOST.links, { title: "Sign out", href: "/sign-out" }],
      user: { name: "Ada Lovelace", email: "ada@example.com", image: photo },
    });
    // Keyboard, not a click: in `next dev` the Next.js dev indicator covers the bottom-left Settings button.
    await page.getByTestId("rail-settings").focus();
    await page.keyboard.press("Enter");
    await page.locator(".settings-nav").getByRole("button", { name: "Account" }).click();
    const account = page.getByTestId("settings-account");
    await expect(account).toContainText("Ada Lovelace");
    await expect(account).toContainText("ada@example.com");
    await expect.poll(() => account.locator(".avatar-face img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const signOut = account.getByRole("link", { name: "Sign out" });
    await expect(signOut).toHaveAttribute("href", "/sign-out");
    await expect(signOut).toHaveAttribute("target", "_top");
  });

  // Bug fixed (first occurrence 2026-11-19, user report): before /doctor answered, the rail showed every
  // local page (Explore, Library, Skills, Find, Cost report), the title "Home" and the account "Local" for a moment.
  test("before /doctor answers, the rail shows no page the host may not serve", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = () => {};
    const doctorAsked = new Promise<void>((resolve) => (asked = resolve));
    await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
    await page.route(/\/vinci-api\/doctor(\?|$)/, async (route) => {
      asked();
      await held;
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), host: HOST } });
    });
    await page.goto("/");
    await doctorAsked;
    const rail = page.locator("nav#studio-rail");
    await expect(rail).toBeVisible();
    for (const name of ["Explore", "Image", "Library", "Skills", "Find", "Cost report"]) {
      await expect(rail.locator(`button[aria-label="${name}"]`)).toHaveCount(0);
    }
    await expect(page.locator(".top h1")).toHaveText("");
    await expect(rail.getByTestId("rail-settings")).toHaveCount(0);
    release();
    await expect(rail.locator('button[aria-label="Image"]')).toBeVisible();
    await expect(page.locator(".top h1")).toHaveText("Image");
    for (const name of ["Explore", "Library", "Skills", "Find", "Cost report"]) {
      await expect(rail.locator(`button[aria-label="${name}"]`)).toHaveCount(0);
    }
  });

  test("All tools shows only tabs with tools the host serves", async ({ page }) => {
    await openHosted(page);
    await page.getByRole("button", { name: "All tools" }).click();
    const tabs = (await page.locator(".all-tools-tabs button").allTextContents()).map((tab) => tab.trim());
    expect(tabs).toContain("Image");
    for (const empty of ["Audio", "Edit", "Library", "Templates"]) expect(tabs).not.toContain(empty);
  });

  test("the canvas offers only runnable starters, and its access pill opens Connect", async ({ page }) => {
    await openHosted(page);
    await page.locator('nav button[aria-label="Canvas"]').click();
    await expect(page.locator('.first-node-card[data-start="t2i"]')).toBeVisible();
    await expect(page.locator('.first-node-card[data-start="tts"]')).toHaveCount(0);
    await page.locator("button.access-pill").click();
    await expect(page.locator(".top h1")).toHaveText("Settings/Connect");
  });

  // Bug fixed (first occurrence 2026-11-13, 1 report, phone screenshot): each flyout in the phone drawer
  // was a glass card with a "Features" heading on its edge, and "Create Image" repeated "Image".
  test("on a phone the drawer has no flyout cards and no repeated rows", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openHosted(page);
    await page.locator(".rail-menu").click();
    const drawer = page.locator("nav#studio-rail");
    await expect(drawer.getByRole("button", { name: "Video" })).toBeVisible();
    await expect(drawer.locator(".rail-flyout-h:visible")).toHaveCount(0);
    await expect(drawer.locator(".flyout-row:visible")).toHaveCount(0);
    await expect(drawer.locator(".rail-flyout").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  // COREPRODUC-777: Settings > Agents shows a "Connect an agent" card with the page origin's /mcp, no key step.
  test("Agents shows the agent setup with this origin's /mcp", async ({ page, context, baseURL }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openHosted(page, { ...HOST, keys: ["wavespeed"] });
    await page.getByTestId("rail-settings").focus();
    await page.keyboard.press("Enter");
    await page.locator(".settings-nav").getByRole("button", { name: "Agents" }).click();
    const card = page.getByTestId("agent-connect");
    const url = `${new URL(baseURL || "").origin}/mcp`;
    await expect(card.locator('[data-agent="Claude Code"] pre')).toHaveText(`claude mcp add --transport http vinci ${url}`);
    await expect(card.locator('[data-agent="claude.ai"] pre')).toHaveText(url);
    await expect(card).toContainText("no key");
    await card.locator('[data-agent="Cursor"]').getByRole("button", { name: "Copy" }).click();
    await expect(card.getByRole("status")).toHaveText("Copied the Cursor setup.");
    expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual({ mcpServers: { vinci: { url } } });
  });

  // COREPRODUC-816 (first report 2026-12-02): the host had DELETE /olf/shows/{id}, but no Studio screen
  // called it, so an old Lamp Oil sample could not make room for the new one. The fake host lists two
  // shows; Pilot's delete fails, as a host refusal would.
  test("a host's show card deletes the show on a second click", async ({ page }) => {
    const shows = [
      { path: "show:aaa111", title: "Lamp Oil", updated_at: new Date().toISOString() },
      { path: "show:bbb222", title: "Pilot", updated_at: new Date().toISOString() },
    ];
    const deleted: string[] = [];
    let release = () => {};
    const held = new Promise<void>((done) => (release = done)); // Lamp Oil's DELETE answers only when the test says
    await page.addInitScript(() => {
      localStorage.setItem("vinci-shows-recent-v1", JSON.stringify(["show:aaa111", "show:bbb222"]));
      localStorage.setItem("vinci-shows-closed-v1", "1"); // no show opens by itself
      localStorage.setItem("vinci-theme", "paper"); // Shows opens dark; the colour below is of the light theme
    });
    await page.route(/\/vinci-api\/(routes|openapi\.json)$/, async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, paths: { ...body.paths, "/olf/shows/{show_id}": { delete: {} } } } });
    });
    await page.route(/\/vinci-api\/olf\/shows(\/[^/?]+)?(\?|$)/, async (route) => {
      if (route.request().method() !== "DELETE") return route.fulfill({ json: { shows } });
      const id = new URL(route.request().url()).pathname.split("/").pop() || "";
      deleted.push(id);
      if (id === "bbb222") return route.fulfill({ status: 404, json: { detail: "That show is not in your Studio." } });
      await held;
      shows.splice(shows.findIndex((row) => row.path === `show:${id}`), 1);
      return route.fulfill({ json: { deleted: true, purged_after_days: 14 } });
    });
    const booted = page.waitForResponse((res) => res.url().includes("/vinci-api/runs") && res.request().method() === "GET");
    await openHosted(page, { ...HOST, pages: [...HOST.pages, "shows"] });
    await booted;
    await page.locator('nav button[aria-label="Shows"]').click();
    const grid = page.getByTestId("shows-grid");
    await expect(grid.locator(".show-card")).toHaveCount(2);
    const lamp = grid.locator(".show-card-wrap", { hasText: "Lamp Oil" }).getByTestId("shows-delete");
    await expect(lamp).toHaveText("Delete");
    await lamp.click(); // the first click only arms it
    await expect(lamp).toHaveText("Delete show");
    await expect(lamp).toHaveClass(/olf-danger/);
    await expect(lamp).toHaveCSS("color", "rgb(168, 64, 47)"); // --danger (light), after its colour transition
    expect(deleted).toEqual([]);
    await page.screenshot({ path: path.join(shots, "shows-delete-armed.png") });
    await lamp.click();
    // While the delete is in flight, no card opens (CodeRabbit on #844): it could open the show being deleted.
    await expect(lamp).toHaveText("Deleting…");
    await expect(grid.locator(".show-card").first()).toBeDisabled();
    release();
    await expect(grid.locator(".show-card")).toHaveCount(1);
    await expect(grid.locator(".show-card")).toBeEnabled();
    await expect(page.getByTestId("shows-status")).toHaveText("Deleted Lamp Oil.");
    expect(deleted).toEqual(["aaa111"]);
    // It leaves the recent list too, so the next visit does not try to open it.
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("vinci-shows-recent-v1") || "[]"))).toEqual(["show:bbb222"]);
    await page.screenshot({ path: path.join(shots, "shows-delete-done.png") });
    // A click elsewhere disarms it; a refused delete keeps the card and says why.
    const pilot = grid.getByTestId("shows-delete");
    const heading = page.getByRole("heading", { name: /Your shows/ });
    await pilot.click();
    await expect(pilot).toHaveText("Delete show");
    await heading.dispatchEvent("pointerdown"); // a press with no blur, as in Safari (CodeRabbit on #844)
    await expect(pilot).toHaveText("Delete");
    await pilot.click();
    await expect(pilot).toHaveText("Delete show");
    await heading.click();
    await expect(pilot).toHaveText("Delete");
    await pilot.click();
    await pilot.click();
    await expect(page.getByTestId("shows-error")).toContainText("That show is not in your Studio.");
    await expect(page.getByTestId("shows-status")).toHaveCount(0); // not the last delete's line
    await expect(grid.locator(".show-card")).toHaveCount(1);
    expect(deleted).toEqual(["aaa111", "bbb222"]);
    await page.screenshot({ path: path.join(shots, "shows-delete-refused.png") });
  });
});
