import { type Page, expect, test } from "@playwright/test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, clips, lampOil, shots } from "./lamp-oil";
import { approveTake, openViewer, pageMenu, showAction } from "./cite";

/**
 * The film of an episode (COREPRODUC-1022): an approved shot is in it, its page **Full cut** has **Export film**, and the
 * dialog says what stops an export, how far it is, and where its files are. Each render and export is a $0 mock.
 */

const S = (n: string) => `e01/s01/sh${n}`;
const STAIR = "e01/s02/sh010"; // Shot 08: a still that waits for a decision, so the film does not have it
const shot = (name: string) => path.join(shots, `film-${name}.png`);
const film = async (page: Page, dir: string) => (await clips(page, dir)).map((clip) => clip.take as string);
/** The file of the episode, with only Shot 01 and Shot 04 (it has a voice) in its cut: an export takes a second. */
function twoClips(dir: string): string {
  const file = path.join(dir, "episodes/e01/episode.yaml");
  const [head, rows] = readFileSync(file, "utf8").split(/^cut:\n/m);
  const lines = rows.split("\n");
  writeFileSync(file, `${head}cut:\n${lines[0]}\n${lines[3]}\n`);
  return file;
}
const write = async (page: Page, url: string, body: Record<string, unknown>) => {
  const res = await page.request.patch(`${API}${url}`, { data: body });
  expect(res.ok(), await res.text()).toBe(true);
};

test("an approved shot goes in the film at its place in the story; one that was approved before joins it with a press", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const before = await film(page, dir);
  await page.goto(`/#shows/${slug}/direct/${STAIR}`);
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf2");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  expect(await film(page, dir)).toEqual([...before.slice(0, 7), `${STAIR}/kf2`, ...before.slice(7)]);
  await page.getByTestId("direct-back").click();
  await expect(page.getByTestId("direct-summary")).toHaveText("12 shots · 11 in the cut · 1 to decide");

  // Shot 09 is approved with no word to the film, as an older version did it. Its card says so, and so does the film.
  const nine = "e01/s02/sh020";
  await write(page, "/take", { path: dir, take: `${nine}/kf2`, status: "approved" });
  await expect(page.locator(`[data-testid="direct-card"][data-shot="${nine}"]`)).toContainText(/Shot 09 · Not.in.the.cut/); // the page sees it by itself
  await page.getByTestId("direct-play-cut").click();
  const left = page.getByTestId("direct-left-out");
  await expect(left).toContainText("Shot 09 is approved, but not in the film.");
  await page.screenshot({ path: shot("left-out") });
  await page.getByTestId("direct-use-approved").click();
  await expect(left).toHaveCount(0);
  expect((await film(page, dir)).slice(7, 9)).toEqual([`${STAIR}/kf2`, `${nine}/kf2`]);

  // Withdraw approval leaves the film as it is.
  await page.goto(`/#shows/${slug}/direct/${nine}`);
  await pageMenu(page, "direct-withdraw");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
  expect(await film(page, dir)).toContain(`${nine}/kf2`);
  expect(errors).toEqual([]);
});

test("Use in film, in ⋯ of a shot, changes a clip that plays an older take, and keeps its trim", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  await write(page, "/cut", { path: dir, episode: "e01", clip: 0, fields: { out: 3 } });
  const res = await page.request.post(`${API}/render`, { data: { path: dir, shot: S("010"), kind: "video" } });
  expect((await res.json()).takes).toEqual([`${S("010")}/v2`]);
  await write(page, "/select", { path: dir, shot: S("010"), choices: { video: "v2" } });
  await write(page, "/take", { path: dir, take: `${S("010")}/v2`, status: "approved", renew: true });
  await page.goto(`/#shows/${slug}/direct/${S("010")}`);
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved · cut unchanged");
  await page.getByTestId("viewer-more").click();
  await page.screenshot({ path: shot("use-in-film") });
  await page.getByTestId("direct-use").click();
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  const [first] = await clips(page, dir);
  expect([first.take, first.out]).toEqual([`${S("010")}/v2`, 3]);
  await page.getByTestId("viewer-more").click();
  await expect(page.getByTestId("direct-stage")).toBeVisible();
  await expect(page.getByTestId("direct-use")).toHaveCount(0); // the film has it
  expect(errors).toEqual([]);
});

test("a new keyframe leaves the video of the film as it is, and Use in film puts the still in its place", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const make = async (kind: string) => (await (await page.request.post(`${API}/render`, { data: { path: dir, shot: STAIR, kind } })).json()).takes[0].split("/").pop() as string;
  await write(page, "/take", { path: dir, take: `${STAIR}/kf2`, status: "approved", cut: true });
  await write(page, "/select", { path: dir, shot: STAIR, choices: { keyframe: "kf2" } });
  const at = (await film(page, dir)).indexOf(`${STAIR}/kf2`);
  const video = await make("video"); // a draft, and the film plays it
  await write(page, "/cut", { path: dir, episode: "e01", clip: at, fields: { take: `${STAIR}/${video}` } });
  // The shot changes, so its next video starts from a new keyframe, and the page asks for a decision about that one.
  const scene = path.join(dir, "episodes/e01/scenes/s02.yaml");
  writeFileSync(scene, readFileSync(scene, "utf8").replace(/(id: e01\/s02\/sh010\n(?:.*\n)*?\s+description: )/, "$1At dawn. "));
  const still = await make("keyframe");
  await page.goto(`/#shows/${slug}/direct/${STAIR}`);
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText(`✓ Approved ${still}`);
  expect((await film(page, dir))[at]).toBe(`${STAIR}/${video}`);
  // The director rejects that video: now the still is the picture of the shot, and a press puts it in the film.
  await write(page, "/take", { path: dir, take: `${STAIR}/${video}`, status: "rejected" });
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved · cut unchanged");
  await pageMenu(page, "direct-use");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  expect((await film(page, dir))[at]).toBe(`${STAIR}/${still}`);
  expect(errors).toEqual([]);
});

test("a film that cannot take the approved shot keeps the approval, and says why in the words of the page", async ({ page }) => {
  const { dir, slug } = await lampOil(page);
  const file = path.join(dir, "episodes/e01/episode.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(`take: ${S("020")}/v2`, `take: ${S("020")}/v7`)); // a clip whose take is gone
  await page.goto(`/#shows/${slug}/direct/${STAIR}`);
  await approveTake(page);
  await expect(page.getByTestId("direct-alert")).toContainText("Approved kf2, but it is not in the film: ");
  await expect(page.getByTestId("direct-alert")).toContainText("Shot 02 · v7");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
});

test("Export film: what to make, how far it is, and a file to save with the name of the show", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const file = twoClips(dir);
  await page.goto(`/#shows/${slug}/direct/e01/cut`);
  await page.getByTestId("direct-export").click();
  const box = page.getByTestId("export-dialog");
  await expect(box).toContainText("E01 · 2 clips · 0:07.0");
  await expect(page.getByTestId("export-film")).toBeChecked();
  await expect(page.getByTestId("export-tall")).not.toBeChecked();
  await expect(page.getByTestId("export-files")).toHaveCount(0); // no export yet
  // Nothing to make: the button is off.
  await page.getByTestId("export-film").uncheck();
  await expect(page.getByTestId("export-run")).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("export-film").check();
  await page.getByTestId("export-tall").check();
  // While it runs the button counts, and the window can close: the page says then that it is done.
  let go = () => {};
  const hold = new Promise<void>((done) => (go = done));
  await page.route("**/vinci-api/olf/export", async (route) => (await hold, route.continue()), { times: 1 });
  await page.getByTestId("export-run").click();
  await expect(page.getByTestId("export-run")).toHaveText(/^(Rendering|Exporting)… \d+:\d\d$/);
  // It looks off, also with the mouse still on it.
  await expect.poll(() => page.getByTestId("export-run").evaluate((el) => getComputedStyle(el).getPropertyValue("--tint") === getComputedStyle(el).getPropertyValue("--btn-off"))).toBe(true);
  await expect(page.getByTestId("export-status")).toContainText("You can close this window.");
  await page.screenshot({ path: shot("export-runs") });
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(page.getByTestId("direct-export")).toHaveText(/… \d+:\d\d$/);
  go();
  await expect(page.getByTestId("shows-notice")).toContainText("Exported 3 files for E01 · 7.0 s", { timeout: 60_000 });
  await expect(page.getByTestId("direct-export")).toHaveText("Export film");

  // The files, from ⋯ of the page too. Save is the next step now.
  await showAction(page, "Export film");
  const files = page.getByTestId("export-files").locator("li");
  await expect(files).toHaveText([/^Film\s*just now/, /^Tall copy\s*just now/, /^Subtitles\s*just now/]);
  await expect(page.getByTestId("export-run")).toHaveText("Export again");
  await page.screenshot({ path: shot("export-files") });
  const saved = page.waitForEvent("download");
  await files.first().getByTestId("export-save").click();
  const download = await saved;
  expect(download.suggestedFilename()).toBe("Lamp Oil.mp4");
  expect(readFileSync(await download.path()).subarray(4, 8).toString()).toBe("ftyp");
  const words = page.waitForEvent("download");
  await files.last().getByTestId("export-save").click();
  expect((await words).suggestedFilename()).toBe("Lamp Oil subtitles.srt");

  // The film changes: its file is still here, and says that it is from before.
  await write(page, "/cut", { path: dir, episode: "e01", clip: 0, fields: { out: 3 } });
  expect(readFileSync(file, "utf8")).toContain("out: 3");
  await page.reload();
  await showAction(page, "Export film");
  await expect(files.first()).toContainText("before the last change of the film");
  await expect(page.getByTestId("export-run")).toHaveText("Export film");
  expect(errors).toEqual([]);
});

test("what stops an export is there before the press, with the way to its shot; a failed one says why", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  // A line with no voice stops nothing, but the dialog says it (COREPRODUC-1042).
  await page.goto(`/#shows/${slug}/direct/e01/cut`);
  await page.getByTestId("direct-export").click();
  const unsaid = page.getByTestId("export-unsaid");
  await expect(unsaid).toHaveText("Shot 12 has a line with no voice yet. Only the subtitles have the words.");
  await expect(page.getByTestId("export-run")).toHaveAttribute("aria-disabled", "false");
  await page.screenshot({ path: shot("export-unsaid") });
  await page.getByTestId("export-subtitles").uncheck();
  await expect(unsaid).toHaveText("Shot 12 has a line with no voice yet. Nobody says the words.");
  await page.getByTestId("export-sound").uncheck();
  await expect(unsaid).toHaveCount(0);
  twoClips(dir);
  const { takes } = await (await page.request.get(`${API}/project`, { params: { path: dir } })).json();
  rmSync(path.join(dir, takes[`${S("040")}/a1`].file));
  await page.reload();
  await page.getByTestId("direct-export").click();
  await expect(page.getByTestId("export-mute")).toHaveText("Shot 04 has no voice to play. Render it, or turn Sound off.");
  await expect(page.getByTestId("export-run")).toHaveAttribute("aria-disabled", "true");
  await page.getByTestId("export-sound").uncheck();
  await expect(page.getByTestId("export-mute")).toHaveCount(0);
  await expect(page.getByTestId("export-run")).toHaveAttribute("aria-disabled", "false");
  rmSync(path.join(dir, takes[`${S("040")}/v1`].file));
  await page.reload();
  await page.getByTestId("direct-export").click();
  await expect(page.getByTestId("export-lost")).toHaveText("Shot 04 has no file. Render it again first.");
  await expect(page.getByTestId("export-run")).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: shot("export-lost") });
  await page.getByTestId("export-lost").getByTestId("export-shot").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", S("040"));
  await expect(page.getByTestId("export-dialog")).toBeHidden();

  // An episode with no film: Export film says how to get one, and has the preview files (COREPRODUC-1023).
  const file = path.join(dir, "episodes/e01/episode.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace(/^cut:\n(?:[ -].*\n)+/m, ""));
  await page.goto(`/#shows/${slug}/direct/e01`);
  await page.reload();
  await page.getByTestId("show-more").click();
  await page.getByTestId("film-export").click();
  await expect(page.getByTestId("export-none")).toHaveText("No film yet. Approve a shot, and it goes in the film.");
  await expect(page.getByTestId("export-run")).toHaveCount(0);
  await expect(page.getByTestId("export-previews").getByRole("listitem")).toHaveCount(3);
  await page.screenshot({ path: shot("export-none") });
  await page.keyboard.press("Escape");

  // The engine refuses: the dialog has the reason, with the number of the shot, and the button works again.
  writeFileSync(file, readFileSync(file, "utf8").trimEnd() + `\ncut:\n  - { take: ${S("010")}/v1 }\n`);
  await page.goto(`/#shows/${slug}/direct/e01/cut`);
  await page.reload();
  await page.getByTestId("direct-export").click();
  await page.route("**/vinci-api/olf/export", (route) => route.fulfill({ status: 400, json: { detail: `${S("010")}/v1: no license owner` } }), { times: 1 });
  await page.getByTestId("export-run").click();
  await expect(page.getByTestId("export-dialog").getByRole("alert")).toHaveText("Shot 01 · v1: no license owner");
  await expect(page.getByTestId("shows-notice")).toHaveCount(0); // said one time
  await page.getByTestId("export-run").click();
  await expect(page.getByTestId("export-status")).toHaveText("The film is ready.", { timeout: 60_000 });
  expect(errors.filter((line) => !/status of 40[04]/.test(line))).toEqual([]);
});

test("the rail button Shows goes from a page of a show back to all shows", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  const rail = page.locator('nav button[aria-label="Shows"]');
  for (const place of ["direct/e01", `direct/${S("010")}`, "cut/e01"]) {
    await page.goto(`/#shows/${slug}/${place}`);
    await expect(page.locator(".top-crumb, .olf-crumbs").first()).toContainText("Lamp Oil");
    await rail.click();
    await expect(page, place).toHaveURL(/#shows$/);
    await expect(page.getByTestId("shows-grid")).toBeVisible();
  }
  // From another page of the Studio it opens Shows, and does not close the show that comes back.
  await page.goto(`/#shows/${slug}/direct/e01`);
  await expect(page.getByTestId("direct-card")).toHaveCount(12);
  await page.locator('nav button[aria-label="Library"]').click();
  await expect(page).toHaveURL(/#library/);
  await rail.click();
  await expect(page.getByTestId("direct-card")).toHaveCount(12);
  expect(errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the way to the export and its dialog fit the screen, and each control takes a thumb", async ({ page }) => {
    const { dir, slug, errors } = await lampOil(page);
    twoClips(dir);
    await page.goto(`/#shows/${slug}/direct/e01/cut`);
    await openViewer(page);
    await page.getByTestId("direct-export").tap();
    await page.getByTestId("export-run").tap();
    await expect(page.getByTestId("export-status")).toHaveText("The film is ready.", { timeout: 60_000 });
    await page.getByTestId("export-dialog").locator("summary").tap();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 700 });
      const box = (await page.getByTestId("export-dialog").boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 700, `${width}`).toBe(true);
      expect(await page.getByTestId("export-dialog").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      for (const one of await page.getByTestId("export-dialog").locator("label, summary, button, a").all()) {
        const size = (await one.boundingBox())!;
        expect(size.height, `${width} ${await one.innerText()}`).toBeGreaterThanOrEqual(43.9);
      }
      await page.screenshot({ path: shot(`phone-${width}`) });
    }
    expect(errors).toEqual([]);
  });
});

test("a shot that joins the film never has the voices and the subtitle of the next clip, also while the sounds load", async ({ page }) => {
  const { slug, errors } = await lampOil(page);
  const first = page.waitForResponse(/\/olf\/sounds\?.*episode=e01/);
  await page.goto(`/#shows/${slug}/direct/${STAIR}`);
  await first;
  const lane = page.getByTestId("sound-lane");
  await expect(lane).toHaveText("No sound in this shot");
  // The sounds of the new film are held: the page has only the old ones, where the place of this shot is the one of Shot 10.
  let load = () => {};
  const hold = new Promise<void>((done) => (load = done));
  const asked = page.waitForRequest(/\/olf\/sounds\?.*episode=e01/);
  await page.route(/\/olf\/sounds\?.*episode=e01/, async (route) => (await hold, route.continue()));
  await approveTake(page);
  await asked;
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  await expect(lane).toHaveText("No sound in this shot");
  await expect(page.locator(".olf-player-pic")).not.toContainText("What if it goes out?");
  const loaded = page.waitForResponse(/\/olf\/sounds\?.*episode=e01/);
  load();
  await loaded;
  await expect(lane).toHaveText("No sound in this shot");
  expect(errors).toEqual([]);
});
