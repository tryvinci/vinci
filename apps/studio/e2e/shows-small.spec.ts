import { type Page, expect, test } from "@playwright/test";
import { rmSync } from "node:fs";
import path from "node:path";
import { API, ask, lampOil, shots } from "./lamp-oil";
import { approveTake, citeFrom, closeViewer, openViewer, pageMenu, website } from "./cite";

/**
 * Small faults of the Studio, each seen before and fixed (COREPRODUC-877, 878, 882, 885, 900, 903):
 * the cost report, the names on a shot page, a missing file on the Shot page, the decision slot, the top bar and a drawn box.
 */

/** A drag in 6 steps from a point of the page, by a mouse or (CDP) a finger. */
async function drag(page: Page, [x, y]: number[], [dx, dy]: number[], touch = false) {
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const send = (type: string, i: number) => cdp!.send("Input.dispatchTouchEvent", { type: type as "touchMove", touchPoints: type === "touchEnd" ? [] : [{ x: x + (dx * i) / 6, y: y + (dy * i) / 6 }] });
  if (cdp) await send("touchStart", 0);
  else await page.mouse.move(x, y), await page.mouse.down();
  for (let i = 1; i <= 6; i += 1) await (cdp ? send("touchMove", i) : page.mouse.move(x + (dx * i) / 6, y + (dy * i) / 6));
  await (cdp ? send("touchEnd", 6) : page.mouse.up());
}

/**
 * Draw a box on the picture of Shot 01, move it by its middle and size it by its last corner: it follows, stays
 * on the picture, and the note that goes out has the last one (COREPRODUC-900).
 */
async function changeBox(page: Page, slug: string, dir: string, touch: boolean) {
  await page.goto(`/#shows/${slug}/direct/e01/s01/sh010`);
  await openViewer(page);
  await expect.poll(() => page.locator(".olf-player-pic video").evaluateAll((all) => all.some((el) => (el as HTMLVideoElement).readyState >= 2))).toBe(true);
  const view = (await page.getByTestId("player-picture").boundingBox())!;
  const [mid, unit] = [[view.x + view.width / 2, view.y + view.height / 2], view.height / 10];
  await drag(page, [mid[0] - 2 * unit, mid[1] - 2 * unit], [3 * unit, 2 * unit], touch);
  const [box, cites] = [page.getByTestId("box-edit"), page.getByTestId("composer-cite")];
  await expect(cites).toHaveCount(1);
  const place = async () => (await box.boundingBox())!;
  const picture = (await box.locator("..").boundingBox())!; // without the bars of the viewer
  const near = (got: number[], want: number[]) => got.forEach((value, i) => expect(Math.abs(value - want[i]), `${got} for ${want}`).toBeLessThan(2.5));
  const before = await place();
  await drag(page, [before.x + before.width / 2, before.y + before.height / 2], [unit, 2 * unit], touch); // move: down too, on touch
  const at = await place();
  near([at.x, at.y, at.width, at.height], [before.x + unit, before.y + 2 * unit, before.width, before.height]);
  await drag(page, [at.x + at.width, at.y + at.height], [unit, unit], touch); // the last corner
  const big = await place();
  near([big.x, big.y, big.width, big.height], [at.x, at.y, at.width + unit, at.height + unit]);
  await expect(cites).toHaveCount(1); // no new box, no point
  await page.screenshot({ path: path.join(shots, `small_box_${touch ? "phone" : "desktop"}.png`) });
  return { box, cites, place, near, unit, picture };
}
const sent = async (page: Page, dir: string) => (await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json()).threads[0].messages[0].cites.map((cite: any) => cite.mark);

test.describe("Small faults of the Studio", () => {
  test("a show opens on its last talk with the project and Activity beside it, and a long note never pushes the page wide (COREPRODUC-953, 1060)", async ({ page }) => {
    const { dir, slug, errors } = await lampOil(page);
    await page.addInitScript(() => localStorage.removeItem("vinci-shows-activity-open-v2")); // as on a first visit: open
    await page.setViewportSize({ width: 1440, height: 900 });
    const thread = await ask(page, dir, "e01/s01/sh020/v2", "Mira walks on top of the stone wall in this shot, and she must walk on the dirt path beside it, up to the gate where Tomas waits");
    await page.goto(`/?first#shows/${slug}`); // a new query: one full load of the page, so the script above runs
    await expect(page).toHaveURL(new RegExp(`/direct/thread/${thread}$`));
    await expect(page.getByTestId("talk")).toContainText("Mira walks on top of the stone wall");
    await expect(page.getByTestId("plan").getByTestId("direct-card").first()).toBeVisible(); // its shots, in the panel
    const panel = page.getByTestId("activity");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".olf-activity-glow img")).toHaveCount(1); // the light behind the glass
    await page.screenshot({ path: path.join(shots, "small_start.png") });
    // Usage test of 2026-12-24: the name of the note in "Reply to …" made the text field wider than its column.
    await page.goto(`/#shows/${slug}/direct/e01/s01/sh020/${thread}`);
    await expect(page.getByTestId("composer-text")).toBeVisible();
    await expect(panel).toBeVisible();
    const [list, viewer] = [(await panel.boundingBox())!, (await page.getByTestId("takes").boundingBox())!];
    const field = (await page.locator(".olf-composer").boundingBox())!;
    expect(field.x).toBeGreaterThanOrEqual(list.x + list.width);
    expect(field.x + field.width).toBeLessThanOrEqual(viewer.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    await page.screenshot({ path: path.join(shots, "small_long_note.png") });
    expect(errors).toEqual([]);
  });

  test("a link of an agent to a shot opens it here, a long thread at its newest words, and Activity is beside the start page of a new show (COREPRODUC-1042)", async ({ page }) => {
    const { dir, slug, errors } = await lampOil(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/#shows/${slug}/direct/thread/new`);
    // Another port than the one of this page, as the Mac app had it.
    const link = `http://127.0.0.1:4311/#shows/${slug.split("-").pop()}/direct/e01/s01/sh040`;
    await page.getByTestId("composer-text").fill(`Which shot is the weakest?\n!${JSON.stringify({ tool: "reply", text: `It is [Shot 04](${link}).` })}\n!{"quiet": true}`);
    await page.getByTestId("composer-send").click();
    const said = page.getByTestId("thread-message").getByRole("link", { name: "Shot 04" });
    await expect(said).toBeVisible();
    await page.screenshot({ path: path.join(shots, "small_link.png") });
    await said.click();
    await expect(page).toHaveURL(/direct\/e01\/s01\/sh040\/th-/); // in the panel, and the talk stays
    await expect(page.locator(".olf-direct")).toContainText("Shot 04");
    await expect(said).toBeVisible();
    const [send, activity, toggle] = ["composer-send", "activity", "activity-button"].map((id) => page.getByTestId(id));
    // Before, it opened at its first words, so the buttons of a proposal were below the view.
    await ask(page, dir, "e01/s01/sh040/v1", Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long note.`).join("\n\n"));
    await toggle.click();
    await activity.getByTestId("activity-row").filter({ hasText: "Line 1 of" }).click();
    await expect(page.getByTestId("talk")).toContainText("Line 30 of a long note.");
    await expect.poll(() => page.getByTestId("talk").evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight))).toBe(0);
    await page.screenshot({ path: path.join(shots, "small_long_thread.png") });
    await toggle.click();
    await page.goto("/#shows/new");
    await expect(send).toBeVisible();
    await toggle.click();
    await expect(activity).toBeVisible();
    await page.waitForTimeout(400); // it slides in
    const [field, list] = [(await page.locator(".olf-start .olf-composer").boundingBox())!, (await activity.boundingBox())!];
    expect(list.x + list.width).toBeLessThan(field.x);
    await page.screenshot({ path: path.join(shots, "small_start_activity.png") });
    expect(errors).toEqual([]);
  });

  test("the cost report has a row for each provider, the largest first, and says when there is no spend (COREPRODUC-877)", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
    let totals: Record<string, number> = { elevenlabs: 0.02, wavespeed: 1.25, mock: 0 };
    await page.route("**/vinci-api/cost/report", (route) => route.fulfill({ json: { by: "provider", currency: "USD", totals, jobs: 3 } }));
    await page.goto("/#cost");
    await expect(page.getByTestId("cost-table").locator("tr")).toHaveText([/^WaveSpeed\s*\$1\.250$/i, /^ElevenLabs\s*\$0\.020$/i]);
    await page.screenshot({ path: path.join(shots, "small_cost.png") });
    totals = { mock: 0 }; // demo renders are free
    await page.reload();
    await expect(page.getByTestId("cost-empty")).toHaveText("No spend yet.");
    await page.screenshot({ path: path.join(shots, "small_cost_empty.png") });
  });

  test("the Shot page never asks for a file that the engine reports missing (COREPRODUC-882)", async ({ page }) => {
    await website(page); // the shot editor
    const { dir, slug, errors } = await lampOil(page);
    const asked: string[] = [];
    page.on("request", (req) => req.url().includes("/olf/file") && asked.push(decodeURIComponent(req.url())));
    rmSync(path.join(dir, "takes/e01/s02/sh010/kf2.jpg"));
    await page.goto(`/#shows/${slug}/shot/e01/s02/sh010`);
    await page.getByRole("button", { name: /Keyframe/ }).first().click();
    await expect(page.getByTestId("shot-preview")).toHaveText("No file for kf2");
    await expect(page.getByTestId("strip-take")).not.toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "small_shot_missing.png") });
    expect(asked.filter((url) => url.includes("s02/sh010/kf2.jpg"))).toEqual([]); // the show cards ask for other shows' s01/sh010/kf2.jpg
    expect(errors).toEqual([]);
  });

  test("a shot names its people, place and things above its title, and Back returns to it (COREPRODUC-878, 1024)", async ({ page }) => {
    const { slug, errors } = await lampOil(page);
    const shot = `#shows/${slug}/direct/e01/s01/sh020`;
    await page.goto(`/${shot}`);
    const names = page.getByTestId("shot-name");
    await expect(names).not.toHaveCount(0);
    await page.screenshot({ path: path.join(shots, "small_shot_names.png") });
    for (const name of await names.allInnerTexts()) {
      await names.getByText(name, { exact: true }).click();
      await expect(page).toHaveURL(/#shows\/[^/]+\/world\//);
      await expect(page.getByTestId("world-entry").getByRole("heading", { name })).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${shot}$`));
    }
    expect(errors).toEqual([]);
  });

  test("the show's name ends with an ellipsis when the top bar has no room, and its title has it all (COREPRODUC-903)", async ({ page }) => {
    const { dir, slug, errors } = await lampOil(page);
    const name = "Lamp Oil and the Keeper of the Last Light on the Northern Coast";
    await page.route("**/vinci-api/cost/report", (route) => route.fulfill({ json: { by: "provider", currency: "USD", totals: { wavespeed: 123.45 }, jobs: 3 } })); // an amount takes room too
    for (const [title, view] of [["Lamp Oil", "direct/e01/cut"], [name, "world/style"], [name, "direct/e01/cut"]]) {
      await page.route("**/vinci-api/olf/project?*", async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...(await res.json()), title } });
      });
      for (const width of [1501, 1440, 1280, 1241, 1200, 961, 861, 761, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/#shows/${slug}/${view}`);
        await page.reload();
        const words = page.getByTestId("crumb-show");
        if (width === 390 && view.includes("e01")) { await expect(words).toBeHidden(); continue; } // a phone has the episode in its place
        await expect(words).toHaveText(title);
        await expect(words).toHaveAttribute("title", title);
        // The box of the name is all on screen, inside its crumb: what does not fit is an ellipsis.
        const [end, room, shown, all] = await words.evaluate((el) => [el.getBoundingClientRect().right, el.parentElement!.getBoundingClientRect().right, el.clientWidth, el.scrollWidth]);
        expect(end, `${title} at ${width}`).toBeLessThanOrEqual(room + 0.5);
        expect(shown, `${title} at ${width}`).toBeGreaterThan(36);
        if (title !== name && width !== 390) expect(shown, `${view} at ${width}`).toBeGreaterThanOrEqual(all); // a short name has its room
        if (width === 1280 || width === 1440) await page.locator(".top").first().screenshot({ path: path.join(shots, `small_name_${view.split("/")[0]}_${title.length}_${width}.png`) });
      }
      await page.unroute("**/vinci-api/olf/project?*");
    }
    expect(dir).toBeTruthy();
    expect(errors).toEqual([]);
  });

  test("a drawn box moves and changes its size before the note is sent, by mouse and keyboard; a range leaves the ruler's times free (COREPRODUC-900)", async ({ page }) => {
    const { dir, slug, errors } = await lampOil(page);
    const { box, cites, place, near, unit, picture } = await changeBox(page, slug, dir, false);
    // Far past the edge: the box stays on the picture with its size.
    const big = await place();
    await drag(page, [big.x + big.width / 2, big.y + big.height / 2], [picture.width, 0]);
    const edge = await place();
    near([edge.x + edge.width, edge.width], [picture.x + picture.width, big.width]);
    // The arrows move it by 1 % of the picture, Shift with an arrow changes its size; the playhead stays.
    const time = await page.getByTestId("cut-time").getAttribute("data-time");
    await box.focus();
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("ArrowLeft");
    for (let i = 0; i < 5; i += 1) await page.keyboard.press("Shift+ArrowUp");
    const last = await place();
    near([last.x, last.height], [edge.x - picture.width * 0.05, edge.height - picture.height * 0.05]);
    await expect(page.getByTestId("cut-time")).toHaveAttribute("data-time", time!);
    // A press in the box still pins a point there.
    await page.mouse.click(last.x + last.width / 2, last.y + last.height / 2);
    await expect(cites).toHaveCount(2);
    await page.getByTestId("composer-text").press("End");
    await page.keyboard.type("Warmer");
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("thread")).toHaveCount(1);
    await expect(box).toHaveCount(0); // a sent box does not change
    const [mark, point] = await sent(page, dir);
    expect(point.kind).toBe("point");
    near([mark.x, mark.y, mark.w, mark.h].map((value, i) => value * (i % 2 ? picture.height : picture.width)), [last.x - picture.x, last.y - picture.y, last.width, last.height]);
    // The range: its handles start below the ruler, so no time is covered.
    await citeFrom(page, "cite-range-open");
    const [ruler, handle] = [(await page.getByTestId("cut-ruler").boundingBox())!, (await page.getByTestId("range-start").boundingBox())!];
    expect(handle.y).toBeGreaterThanOrEqual(ruler.y + ruler.height - 4);
    await page.getByTestId("cut-timeline").screenshot({ path: path.join(shots, "small_range.png") });
    expect(unit).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test.describe("phones", () => {
    test.use({ hasTouch: true, viewport: { width: 844, height: 390 } });

    test("a finger moves a drawn box and changes its size (COREPRODUC-900)", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const { dir, slug, errors } = await lampOil(page);
      const { place, near, picture } = await changeBox(page, slug, dir, true);
      const last = await place();
      await closeViewer(page);
      await page.getByTestId("composer-send").tap();
      await expect(page.getByTestId("thread")).toHaveCount(1);
      const [mark] = await sent(page, dir);
      near([mark.w * picture.width, mark.h * picture.height], [last.width, last.height]);
      expect(errors).toEqual([]);
    });

    test("a failed approve says why, and a good one does not move the page (COREPRODUC-885)", async ({ page }) => {
      const { dir, slug, errors } = await lampOil(page);
      for (const size of [{ width: 844, height: 390 }, { width: 390, height: 844 }, { width: 320, height: 700 }]) {
        await page.request.post(`${API}/render`, { data: { path: dir, shot: "e01/s01/sh010", kind: "video" } }); // a new draft
        await page.setViewportSize(size);
        const wide = size.width === 844; // Shot 08 is a still: Approve is beside the other controls
        await page.goto(`/#shows/${slug}/direct/e01/${wide ? "s02" : "s01"}/sh010`);
        await page.reload();
        const [approve, play, alert] = ["direct-approve", "cut-play", "direct-alert"].map((id) => page.getByTestId(id));
        await openViewer(page);
        await expect(approve).toHaveCount(wide ? 0 : 1); // a wide page has it in ⋯
        await expect(page.locator(".olf-player-pic .olf-cut-layer")).toBeVisible();
        const place = () => (wide ? null : approve.boundingBox());
        const [approveBox, playBox] = [await place(), await play.boundingBox()];
        await page.route("**/vinci-api/olf/take", (route) => route.fulfill({ status: 500, json: { detail: "disk full" } }), { times: 1 });
        await approveTake(page);
        await expect(alert).toContainText("disk full");
        // All of its words are on screen, and no button moved.
        expect(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight), `${size.width}`).toBe(true);
        const box = (await alert.boundingBox())!;
        expect(box.x >= 0 && box.x + box.width <= size.width).toBe(true);
        expect([await place(), await play.boundingBox()]).toEqual([approveBox, playBox]);
        await page.screenshot({ path: path.join(shots, `small_alert_${size.width}.png`) });
        await page.getByTestId("direct-alert-dismiss").tap();
        await approveTake(page);
        await expect(page.getByTestId("direct-done")).toHaveText(/^✓ Approved (v|kf)\d$/);
        await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
        await page.screenshot({ path: path.join(shots, `small_approved_${size.width}.png`) });
        expect((await play.boundingBox())!.y, `${size.width}`).toBe(playBox!.y);
      }
      expect(errors.filter((line) => !/status of 500/.test(line))).toEqual([]);
    });
  });
});
