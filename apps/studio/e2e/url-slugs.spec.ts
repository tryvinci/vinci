import { expect, test, type Page } from "@playwright/test";
import { cpSync, rmSync } from "node:fs";
import path from "node:path";
import { openShot, showAction, showsWay } from "./cite";
import { showKey } from "./lamp-oil";

// COREPRODUC-698: each show, Shows section, shot page and page tab has its own URL, so a reload, Back
// and a shared link open the same place. Before, the URL named only the page (`#shows`).
const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const SAMPLE = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const hash = (page: Page) => page.evaluate(() => decodeURIComponent(window.location.hash));

test.describe("URL slugs", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => ["vinci-onboard-v1", "vinci-shows-guide-v1"].forEach((key) => localStorage.setItem(key, "done")));
  });

  test("a show, its sections and a shot page: reload, Back and an unknown show", async ({ page }) => {
    await page.goto("/");
    const sample = String((await (await page.request.post("/vinci-api/olf/sample")).json()).path);
    rmSync(sample, { recursive: true, force: true });
    cpSync(SAMPLE, sample, { recursive: true });
    await page.locator('nav button[aria-label="Shows"]').click();
    await showsWay(page, "shows-open-sample");
    // A show opens on its talk, and one with no talk on the field of a new one (COREPRODUC-1060). ⤢ is the way to its wide page.
    await expect.poll(() => hash(page)).toMatch(/^#shows\/tidewatch-[0-9a-f]{8}\/direct\/thread\/new$/);
    const show = (await hash(page)).split("/")[1];
    await page.getByTestId("panel-grow").click();
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02`);

    await openShot(page);
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02/s03/sh014`);
    await page.reload();
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e02/s03/sh014"); // still the shot page
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02/s03/sh014`);
    await page.screenshot({ path: path.join(shots, "url_shot_page_reloaded.png") });

    await showAction(page, "World");
    await expect.poll(() => hash(page)).toMatch(/\/world$/);
    await page.goBack(); // World → the shot → the grid, one step each
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02/s03/sh014`);
    await page.goBack();
    await expect(page.getByTestId("direct-card")).toHaveCount(3);
    await page.goForward();
    await page.goForward();
    await expect.poll(() => hash(page)).toMatch(/\/world$/);

    // A renamed show keeps its link: only the 8 characters at the end pick the show.
    await page.goto(`/#shows/another-title-${show.slice(-8)}/world/style`);
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/world/style`);

    // A place the show does not have (a deleted entry) opens the show at its start, and says so.
    await page.goto(`/#shows/${show}/world/char/nobody`);
    await expect(page.getByTestId("shows-notice")).toContainText("That place is not in this show.");
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02`);

    // A link to the old shot editor opens the page of that shot, also as a step of its own (COREPRODUC-1012).
    await page.goto(`/#shows/${show}/shot/e02/s03/sh015`);
    await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "e02/s03/sh015");
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02/s03/sh015`);

    // A link to one of the old views, Storyboard and Shots, opens the grid of its episode, and one to the old Cut
    // editor the full cut. It is no step of its own: Back goes to the page before it (COREPRODUC-971, 1023).
    for (const [old, at] of [["storyboard", ""], ["shots", ""], ["cut", "cut"]]) {
      await page.evaluate((to) => void (location.hash = to), `#shows/${show}/world/style`);
      await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "world");
      await page.evaluate((to) => void (location.hash = to), `#shows/${show}/${old}/e02`);
      await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02${at && `/${at}`}`);
      await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", at || "grid");
      await page.goBack();
      await expect.poll(() => hash(page)).toBe(`#shows/${show}/world/style`);
    }

    // The show list fails and the show is not in the recent ones: the link stays, to try again.
    await page.evaluate(() => localStorage.removeItem("vinci-shows-recent-v1"));
    await page.route(/\/vinci-api\/olf\/shows(\?.*)?$/, (route) => route.abort("failed")); // `?project=` since COREPRODUC-702
    await page.goto(`/#shows/${show}/direct/e02`);
    await page.reload();
    await expect(page.getByText("Vinci does not answer. This page continues when it is back.")).toBeVisible();
    await expect.poll(() => hash(page)).toBe(`#shows/${show}/direct/e02`);
    await page.unroute(/\/vinci-api\/olf\/shows(\?.*)?$/);
    await expect(page.getByTestId("direct-card")).toHaveCount(3); // by itself, with no reload

    // A show that is not in this project: the open screen says so, and the URL is the page's own.
    await page.goto("/#shows/nobody-deadbeef/cut/e01");
    await expect(page.getByText("That show is not in this project.")).toBeVisible();
    await expect.poll(() => hash(page)).toBe("#shows");
    await page.screenshot({ path: path.join(shots, "url_unknown_show.png") });
  });

  test("an address that names no project opens the show in its own project (COREPRODUC-1042)", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/[?&]project=/);
    const make = async (where: string, data: object) => (await page.request.post(`/vinci-api${where}`, { data })).json();
    const other = String((await make("/projects", { name: `Elsewhere ${Date.now()}` })).id);
    const dir = String((await make("/olf/new", { title: "Far Harbor", project_id: other })).path);
    await page.goto("/?project=default");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("vinci-last-project-v1"))).toBe("default");
    await page.goto(`/#shows/${showKey(dir)}/direct`); // as an agent in a terminal gives it
    await expect(page.getByTestId("crumb-show")).toHaveText("Far Harbor");
    await expect(page).toHaveURL(new RegExp(`[?&]project=${other}`));
    await expect(page.getByText("That show is not in this project.")).toHaveCount(0);
    rmSync(dir, { recursive: true, force: true });
  });

  test("page tabs: Video, Library and the Canvas timeline", async ({ page }) => {
    await page.goto("/#video");
    await page.getByTestId("video-tab-motion-control").click();
    await expect.poll(() => hash(page)).toBe("#video/motion-control");
    await page.reload();
    await expect(page.getByTestId("video-tab-motion-control")).toHaveClass(/on/);
    await page.goBack();
    await expect.poll(() => hash(page)).toBe("#video");
    await expect(page.getByTestId("video-tab-create")).toHaveClass(/on/);

    await page.goto("/#library/styles");
    await expect(page.getByTestId("library-tab-styles")).toHaveClass(/on/);
    await page.getByTestId("library-tab-elements").click();
    await expect.poll(() => hash(page)).toBe("#library/elements");
    await page.getByTestId("library-tab-characters").click();
    await expect.poll(() => hash(page)).toBe("#library"); // the first tab is the page itself
    await page.goto("/?page=library"); // a query names the page too, and a tab click still goes in the URL
    await page.getByTestId("library-tab-styles").click();
    await expect.poll(() => hash(page)).toBe("#library/styles");
    await page.reload();
    await expect(page.getByTestId("library-tab-styles")).toHaveClass(/on/);

    await page.goto("/#canvas/timeline");
    const views = page.getByRole("group", { name: "Canvas view" });
    await expect(views.getByRole("button", { name: "Timeline" })).toHaveClass(/on/);
    await views.getByRole("button", { name: "Canvas" }).click();
    await expect.poll(() => hash(page)).toBe("#canvas");
    await page.screenshot({ path: path.join(shots, "url_canvas.png") });
  });
});
