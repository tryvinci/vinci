import { type Page, type Route, expect, test } from "@playwright/test";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, lampOil, shots } from "./lamp-oil";
import { approveTake, openViewer, pictureMenu, showAction, website } from "./cite";

/**
 * What the final review of the director view found (COREPRODUC-927): Withdraw approval, one frame back
 * from the end, a take without its file, an empty cut, a daemon that goes away, menus by keyboard, and
 * the places where Approve must fit (a phone held sideways, 200 % zoom).
 */

const S1 = "e01/s01/sh010";
const shot = (name: string) => path.join(shots, `repairs-${name}.png`);
const inView = (page: Page, id: string) =>
  page.getByTestId(id).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return box.top >= 0 && box.left >= 0 && box.bottom <= window.innerHeight + 0.5 && box.right <= window.innerWidth + 0.5;
  });
/** Give a shot an older draft, so its page has a take strip and an Approve button. */
function draft(dir: string, status = "draft") {
  const v1 = path.join(dir, "takes", `${S1}/v1.yaml`);
  writeFileSync(v1.replace("v1.yaml", "v9.yaml"), readFileSync(v1, "utf8").replace("sh010/v1", "sh010/v9").replace(/status: \w+/, `status: ${status}`).replace("2026-11-27", "2026-12-09"));
}
/** The daemon does not answer: the Studio's proxy says so. The route list can still come from the browser's cache. */
const down = (page: Page, cached: boolean) =>
  page.route("**/vinci-api/**", (route) => (cached && route.request().url().endsWith("/routes") ? route.fallback() : route.fulfill({ status: 503, json: { detail: "Vinci does not answer. Check that it runs, then try again." } })));
const up = (page: Page) => page.unrouteAll({ behavior: "ignoreErrors" });
const open = (page: Page, slug: string, place = "") => page.goto(`/#shows/${slug}/direct/${place || "e01"}`);
/** The daemon does its work, and its answer stops half way. */
const half = async (route: Route) => {
  const body = await (await route.fetch()).text();
  await route.fulfill({ contentType: "application/json", body: body.slice(0, body.length / 2) });
};

test("Withdraw approval in the ⋯ menu: the take is a draft again, and Approve brings it back", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await open(page, slug, S1);
  const more = page.getByTestId("viewer-more");
  const withdraw = page.getByTestId("direct-withdraw");
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  // A failed one says so in the place of the decision, and the take stays approved.
  await page.route("**/vinci-api/olf/take", (route) => route.fulfill({ status: 500, json: { detail: "disk full" } }), { times: 1 });
  await more.click();
  await withdraw.click();
  await expect(page.getByTestId("direct-alert")).toHaveText("Could not withdraw the approval of v1 · s01/sh010: disk full");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  await page.getByTestId("direct-alert-dismiss").click();
  await more.click();
  await expect(withdraw).toHaveAttribute("aria-disabled", "false");
  await expect(page.getByTestId("direct-approve-menu")).toHaveCount(0); // it is approved: no entry that does nothing
  await page.screenshot({ path: shot("withdraw") });
  await withdraw.click();
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
  await expect(more).toBeFocused();
  const status = () => readFileSync(path.join(dir, "takes", `${S1}/v1.yaml`), "utf8").match(/^status: (\w+)/m)?.[1];
  expect(status()).toBe("draft");
  await more.click();
  await expect(page.getByTestId("direct-approve-menu")).toBeVisible();
  await expect(withdraw).toHaveCount(0);
  await page.keyboard.press("Escape");
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  expect(status()).toBe("approved");
  expect(errors.filter((line) => !/status of 500/.test(line))).toEqual([]);
});

test("a menu by keyboard: End, Home, and Tab closes it", async ({ page }) => {
  const { slug } = await lampOil(page);
  await open(page, slug, S1);
  await page.getByTestId("viewer-more").press("Enter");
  await expect(page.getByTestId("grade-open")).toBeVisible(); // the cut is read
  await page.keyboard.press("End");
  await expect(page.getByTestId("direct-stage")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.getByTestId("grade-open")).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("direct-withdraw")).toHaveCount(0);
});

test("one frame back from the end is the frame before the last one", async ({ page }) => {
  const { slug } = await lampOil(page);
  await open(page, slug, S1);
  const time = () => page.getByTestId("cut-time").getAttribute("data-time").then(Number);
  await page.getByTestId("player-picture").press("End");
  const end = await time();
  await page.keyboard.press("ArrowLeft");
  const one = await time();
  expect(Math.round((end - one) * 24)).toBeGreaterThanOrEqual(1);
  await page.keyboard.press("ArrowLeft");
  expect((one - (await time())) * 24).toBeCloseTo(1, 1);
});

test("a take without its file has one message, and nothing to cite", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  const { takes } = await (await page.request.get(`${API}/project`, { params: { path: dir } })).json();
  rmSync(path.join(dir, takes[`${S1}/v1`].file));
  await open(page, slug, S1);
  await expect(page.getByTestId("direct-decide")).toHaveText("This take has no file. Ask for a new one in a note.");
  expect(await page.getByTestId("direct-decide").locator(".muted").evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true); // all its words
  await pictureMenu(page);
  for (const item of ["cite-point", "cite-frame", "cite-range-open"]) await expect(page.getByTestId(item), item).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: shot("no-file") });
});

test("at the end of a video, the line of the playhead makes no scroll bar (COREPRODUC-981)", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await open(page, slug, S1);
  const ruler = (await page.getByTestId("cut-ruler").boundingBox())!;
  await page.mouse.move(ruler.x + 40, ruler.y + 6);
  await page.mouse.down();
  await page.mouse.move(ruler.x + ruler.width + 30, ruler.y + 6, { steps: 4 }); // past the end
  await page.mouse.up();
  await expect(page.locator(".olf-playhead")).toHaveAttribute("style", "left: 100%;");
  expect(await page.getByTestId("cut-timeline").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(errors).toEqual([]);
});

test("an episode with no film: its page says so, and one press puts the approved shots in it (COREPRODUC-1022)", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  const file = path.join(dir, "episodes/e01/episode.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^cut:\n(?:[ -].*\n)+/m, ""));
  await open(page, slug);
  await expect(page.getByTestId("direct-play-cut")).toHaveText("Full cut");
  await page.getByTestId("direct-play-cut").click();
  await expect(page).toHaveURL(/\/direct\/e01\/cut$/);
  await expect(page.getByTestId("direct-cut-empty")).toContainText("No film yet. 10 shots are approved.");
  await page.screenshot({ path: shot("no-film") });
  await page.getByTestId("direct-use-approved").click();
  await expect(page.getByTestId("cut-play")).toBeVisible();
  await expect(page.getByTestId("direct-left-out")).toHaveCount(0);
  const { clips } = await (await page.request.get(`${API}/cut`, { params: { path: dir, episode: "e01" } })).json();
  expect(clips).toHaveLength(10);
  expect(clips.map((clip: { shot: string }) => clip.shot)).toEqual(clips.map((clip: { shot: string }) => clip.shot).sort()); // in the order of the story
});

test("the daemon goes away while an agent works: the notes say so until it is back", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  const thread = await ask(page, dir, `${S1}/v1`, "slow, please");
  expect((await page.request.post(`${API}/threads/agent`, { data: { path: dir, thread, agent: "cursor_agent" } })).ok()).toBe(true);
  await open(page, slug, S1);
  const step = page.getByTestId("agent-step").first();
  await expect(step).toBeVisible();
  await down(page, true);
  await expect(page.getByTestId("threads-error")).toContainText("Vinci does not answer");
  await expect(step).toHaveText(" · Connection lost");
  await page.screenshot({ path: shot("connection-lost") });
  await up(page);
  await expect(page.getByTestId("threads-error")).toHaveCount(0);
  await expect(step).not.toContainText("Connection lost");
  await page.request.delete(`${API}/threads/agent`, { data: { path: dir, thread } });
});

test("the folder of an open show goes away: the notes say that, and not that Vinci does not answer (COREPRODUC-1037)", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  await open(page, slug, S1);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  renameSync(dir, `${dir}-away`);
  await expect(page.getByTestId("threads-error")).toHaveText(`This show is not on this computer: there is no folder ${dir}`); // after two reads
  renameSync(`${dir}-away`, dir);
  await expect(page.getByTestId("threads-error")).toHaveCount(0);
});

test("an answer of the daemon that stops half way is an error, and the page stays (COREPRODUC-980)", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await page.route(/\/olf\/(cut|threads|agents|sounds)(\?|$)/, half);
  await open(page, slug, S1);
  await expect(page.getByTestId("threads-error")).toContainText("Vinci does not answer"); // after two reads
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
  await open(page, slug, "e01/cut");
  await expect(page.getByText("Could not load the cut: The answer stopped half way. Try again.")).toBeVisible();
  await page.screenshot({ path: shot("half-answer") });
  await up(page);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("cut-clip").first()).toBeVisible();
  await expect(page.getByTestId("threads-error")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a render whose answer stops half way shows its take, with no word to do it again (COREPRODUC-980)", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await page.route("**/olf/render", (route) => (route.request().postDataJSON().dry_run ? route.continue() : half(route))); // the price is there
  // A new length: the video is stale, and the page has its one next step.
  await page.request.patch(`${API}/shot`, { data: { path: dir, shot: S1, fields: { duration: 3 } } });
  await open(page, slug, S1);
  const render = page.getByTestId("render-video");
  await expect(render).toHaveAttribute("aria-disabled", "false");
  // The page loads the show, and so do the notes when they see that it changed: the newer load replaces the first one.
  const loads: (() => void)[] = [];
  await page.route("**/olf/project?**", async (route) => (await new Promise<void>((done) => loads.push(done)), route.continue()));
  await render.click();
  await expect(page.getByTestId("shows-notice")).toHaveText("The answer stopped half way. Reload to see what is there now.", { timeout: 60_000 });
  await expect.poll(() => loads.length, { timeout: 30_000 }).toBe(2);
  loads[0]();
  await page.waitForTimeout(500);
  await expect(render).toHaveAttribute("aria-disabled", "true"); // until its take is on the page
  loads[1]();
  await expect(page.locator(`[data-testid="direct-take"][data-take="${S1}/v2"]`)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("next-step")).toHaveCount(0); // v2 waits for the director
  await page.screenshot({ path: shot("half-render") });
  expect(errors).toEqual([]);
});

test("a website: a done render says so when the show does not load after it (COREPRODUC-980)", async ({ page }) => {
  await website(page); // the shot editor can render a shot that asks for nothing
  const { slug, errors } = await lampOil(page);
  await page.goto(`/#shows/${slug}/shot/${S1}`);
  const render = page.getByTestId("render-video");
  await expect(render).toBeEnabled();
  await page.route("**/olf/project?**", half);
  await render.click();
  const words = "but the show did not reload: The answer stopped half way. Reload to see what is there now.";
  const notice = page.getByTestId("shows-notice");
  await expect(notice).toHaveText(`Rendered v2 for ${S1} · $0, ${words}`, { timeout: 60_000 }); // "Try again" here would pay twice
  await page.screenshot({ path: shot("half-reload") });

  // The same when the show loads, and only the details of the shot stop half way.
  await page.unroute("**/olf/project?**");
  await page.reload();
  await expect(render).toBeEnabled();
  await page.route("**/olf/shot?**", half);
  const details = page.waitForResponse(/\/olf\/shot\?/, { timeout: 60_000 });
  await render.click();
  await details;
  await page.waitForTimeout(300); // time to replace the words
  await expect(notice).toHaveText(`Rendered v3 for ${S1} · $0`);
  expect(errors).toEqual([]);
});

test("a half answer about a typed script asks for no reload, which would lose it (COREPRODUC-980)", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await page.route("**/olf/script/preview", half);
  await open(page, slug);
  await showAction(page, "Shot list from script");
  const box = page.getByTestId("script-import");
  await box.getByTestId("script-text").fill("INT. LAMP ROOM - NIGHT\n\nMira lifts the lamp.\n");
  await expect(box.getByText("The answer stopped half way. Try again.")).toBeVisible();
  expect(errors).toEqual([]);
});

for (const cached of [true, false])
  test(`a reload while the daemon is down keeps the place${cached ? " (the route list is in the cache)" : ""}`, async ({ page }) => {
    const { slug } = await lampOil(page);
    await open(page, slug, S1);
    await expect(page.getByTestId("direct-shot-state")).toBeVisible();
    await down(page, cached);
    await page.reload();
    await expect(page.getByText("This page continues when it is back")).toBeVisible();
    await expect(page.getByTestId("shows-off")).toHaveCount(0);
    await page.waitForTimeout(4000); // at least one more ask
    await page.screenshot({ path: shot(`down${cached ? "-cached" : ""}`) });
    expect(page.url()).toContain(`/direct/${S1}`);
    await up(page);
    await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v1");
    expect(page.url()).toContain(`/direct/${S1}`);
    await expect(page.getByText("Vinci does not answer")).toHaveCount(0); // also in the top bar
  });

test("a window at the limit of the narrow layout keeps one layout, and the top bar has one row (COREPRODUC-953)", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  await open(page, slug, S1);
  const review = page.locator(".olf-review");
  // 784 to 811 px: the narrow layout has less padding, and a page that measured itself changed the layout without end.
  for (const width of [900, 812, 811, 800, 784, 783, 761]) {
    await page.setViewportSize({ width, height: 800 });
    if (width < 784) await expect(review).toHaveAttribute("data-narrow", "true");
    else await expect(review).not.toHaveAttribute("data-narrow");
    const changes = await review.evaluate(async (el) => {
      let count = 0;
      const watch = new MutationObserver((list) => (count += list.length));
      watch.observe(el, { attributes: true, attributeFilter: ["data-narrow"] });
      await new Promise((done) => setTimeout(done, 300));
      watch.disconnect();
      return count;
    });
    expect(changes, `${width} px`).toBe(0);
    expect(await page.locator(".top").evaluate((el) => el.offsetHeight), `the top bar at ${width} px`).toBeLessThan(60);
    await page.getByTestId("viewer-more").click(); // a button takes a press
    await page.keyboard.press("Escape");
  }
  await page.screenshot({ path: shot("narrow-761") });
  expect(errors).toEqual([]);
});

for (const [name, width, height, touch] of [["phone-side", 844, 390, true], ["phone-side-large", 932, 430, true], ["zoom-200", 640, 400, false], ["phone", 390, 844, true], ["phone-mid", 375, 667, true], ["phone-low", 360, 640, true], ["phone-small", 320, 640, true]] as const)
  test.describe(name, () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: { width, height } });
    test("Approve and the takes fit the window", async ({ page }) => {
      const { dir, slug } = await lampOil(page);
      draft(dir);
      await open(page, slug, S1);
      await openViewer(page);
      const id = width > 800 ? "direct-approve-menu" : "direct-approve"; // a wide page has it in ⋯
      if (width > 800) await page.getByTestId("viewer-more").click();
      await expect(page.getByTestId(id)).toBeVisible();
      await page.waitForTimeout(600);
      await page.screenshot({ path: shot(name) });
      if (height < 561 && width < 760) await page.getByTestId(id).scrollIntoViewIfNeeded(); // low and narrow: the viewer scrolls
      expect(await inView(page, id)).toBe(true);
      if (width > 800) await page.keyboard.press("Escape");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByTestId("direct-take").first().scrollIntoViewIfNeeded(); // in a low window the viewer scrolls to the takes
      expect(await page.getByTestId("direct-take").first().evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight)).toBe(true);
      if (!touch || height < 561) return;
      // Touch, and not a low window: the buttons of the top bar are 44 px too.
      for (const button of await page.locator(".top button:visible, .top a:visible").all()) {
        const box = (await button.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.9);
      }
      // A long state is readable, also in its small place.
      await page.getByTestId("direct-take").last().tap();
      await page.getByTestId("direct-approve").tap();
      const state = page.getByTestId("direct-shot-state");
      await expect(state).toHaveText(/^Approved v1 · v\d newer$/);
      expect(await state.evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: shot(`${name}-state`) });
    });
    if (width > 600) return;
    test("a failed Approve covers no control, and Activity gives the focus back", async ({ page }) => {
      const { dir, slug } = await lampOil(page);
      draft(dir);
      await open(page, slug, S1);
      await page.route("**/vinci-api/olf/take", (route) => route.fulfill({ status: 500, json: { detail: "The disk is full, so the show file was not saved" } }));
      await openViewer(page);
      const places = () => page.locator(".olf-cut-transport button:visible").evaluateAll((all) => all.filter((one) => one.dataset.testid !== "direct-alert-dismiss").map((one) => Math.round(one.getBoundingClientRect().top)));
      await expect(page.getByTestId("direct-approve")).toBeVisible();
      await page.waitForTimeout(500);
      const before = await places();
      await page.getByTestId("direct-approve").tap();
      const alert = page.getByTestId("direct-alert");
      await expect(alert).toContainText("disk is full");
      await page.screenshot({ path: shot(`${name}-failed`) });
      for (const id of ["direct-approve", "direct-alert", "direct-alert-dismiss"]) expect(await inView(page, id), id).toBe(true);
      const on = await alert.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const buttons = [...document.querySelectorAll(".olf-cut-transport button, [role=slider]")].filter((one) => !el.contains(one) && !one.closest("[data-testid=direct-alert-dismiss]"));
        return buttons.filter((one) => {
          const at = one.getBoundingClientRect();
          return at.width > 0 && at.left < box.right && at.right > box.left && at.top < box.bottom && at.bottom > box.top;
        }).length;
      });
      expect(on).toBe(0);
      expect(await places()).toEqual(before); // no button moves under the thumb
      await page.getByTestId("direct-alert-dismiss").tap();
      await page.getByTestId("activity-button").tap();
      await expect(page.getByTestId("activity")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("activity")).toHaveCount(0);
      await expect(page.getByTestId("activity-button")).toBeFocused();
    });
  });
