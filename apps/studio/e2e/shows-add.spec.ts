import { type Locator, type Page, expect, test } from "@playwright/test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { approveTake, expectDecision, openEditor, showAction } from "./cite";
import { API, lampOil, shots, showKey } from "./lamp-oil";

/**
 * What the director's grids took over from the two old views, Storyboard and Shots (COREPRODUC-971): the last
 * card adds a shot, also in a new scene; ⋯ adds a script's shot list and an episode; the head of the grid renders
 * in batches; the Cut page has the preview files; and the Shows guide goes this way. $0: the models of the demo.
 */

const TIDEWATCH = path.resolve(__dirname, "../../../packages/olf/conformance/tidewatch");
const S03 = "episodes/e02/scenes/s03.yaml";
type World = { dir: string; slug: string; errors: string[] };

/** The Studio on a fresh Tidewatch (E02 with 3 shots, no takes), its console watched. `guide`: the marks of the Shows guide. */
async function tide(page: Page, guide = "done"): Promise<World> {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  await page.addInitScript((marks) => {
    localStorage.setItem("vinci-onboard-v1", "done");
    localStorage.setItem("vinci-shows-activity-open-v1", "0"); // its own spec: shows-activity
    if (marks && !localStorage.getItem("vinci-shows-guide-v1")) localStorage.setItem("vinci-shows-guide-v1", marks);
  }, guide);
  await page.goto("/");
  await expect(page).toHaveURL(/[?&]project=/); // the boot is done: it writes the URL
  const dir = String((await (await page.request.post(`${API}/sample`)).json()).path);
  rmSync(dir, { recursive: true, force: true });
  cpSync(TIDEWATCH, dir, { recursive: true });
  return { dir, slug: `tidewatch-${showKey(dir)}`, errors };
}
const project = async (page: Page, dir: string) => (await page.request.get(`${API}/project`, { params: { path: dir } })).json();
/** Write to the show as another client does (an agent, a second window). */
async function write(page: Page, method: "post" | "patch", route: string, data: Record<string, unknown>) {
  const res = await page.request[method](`${API}${route}`, { data });
  expect(res.ok(), await res.text()).toBe(true);
  return res.json();
}
/** The answers to both batch plans that the next grid of an episode asks for. */
const plans = (page: Page) =>
  Promise.all(["stale", "animate"].map((mode) => page.waitForResponse((res) => res.url().endsWith("/olf/batch") && res.request().postDataJSON().mode === mode)));
/** Load the page again and wait for both batch plans, so a button that must not be there had its time to come. */
async function reloadWithPlans(page: Page) {
  await Promise.all([plans(page), page.reload()]);
  await page.waitForTimeout(200);
}
/** A keyframe of a shot, chosen and approved. */
async function still(page: Page, dir: string, shot: string) {
  await write(page, "post", "/render", { path: dir, shot, kind: "keyframe" });
  await write(page, "patch", "/select", { path: dir, shot, choices: { keyframe: "kf1" } });
  await write(page, "patch", "/take", { path: dir, take: `${shot}/kf1`, status: "approved" });
}
/** $1.20 for each render of a batch, on the page only: the models of the demo are free. */
const priced = (page: Page) =>
  page.route("**/vinci-api/olf/batch", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const jobs = (body.jobs || []).map((job: object) => ({ ...job, total: 1.2 }));
    await route.fulfill({ response: res, json: { ...body, jobs, total: jobs.length * 1.2 } });
  });
/** Hold the next request of a route until `go()`; then the engine answers it, or refuses it with the words of `refusal`. */
async function held(page: Page, route: string, refusal = "") {
  let go = () => undefined as void;
  const free = new Promise<void>((done) => (go = done));
  let next = true;
  await page.route(route, async (one) => {
    if (!next) return one.fallback();
    next = false;
    await free;
    await (refusal ? one.fulfill({ status: 400, json: { detail: refusal } }) : one.continue());
  });
  return { go };
}
const question = (page: Page) => page.getByRole("alertdialog", { name: "Confirm spend" });
const place = (page: Page) => page.evaluate(() => decodeURIComponent(location.hash).split("/").slice(2).join("/"));
/** Another place of the show, in the page as it is: `goto` loads the page again, for the Studio adds `?project=`. */
const move = (page: Page, slug: string, to: string) => page.evaluate((hash) => void (location.hash = hash), `#shows/${slug}/${to}`);
const cards = (page: Page) => page.getByTestId("direct-card");
const notice = (page: Page) => page.getByTestId("shows-notice");

test("the last card adds a shot, also in a new scene with its cast; a refused shot keeps what was written", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await page.goto(`/#shows/${slug}/direct/e02`);
  const add = page.getByTestId("add-shot");
  const box = page.getByTestId("add-shot-dialog");
  const words = page.getByLabel("Shot description");
  await expect(cards(page)).toHaveCount(3);

  // Escape, a press outside and × close it. The words stay, and the focus goes back to the card.
  await add.click();
  await expect(words).toBeFocused();
  await expect(page.getByTestId("add-shot-submit")).toBeDisabled();
  await words.fill("The lamp goes out.");
  await page.keyboard.press("Escape");
  await expect(box).toBeHidden();
  await expect(add).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(box).toBeVisible();
  // Enter right behind Escape opens it again: Chrome tells of the close some ms later.
  await Promise.all([page.keyboard.press("Escape"), page.keyboard.press("Enter")]);
  await expect(box).toBeVisible();
  await expect(words).toHaveValue("The lamp goes out.");
  await page.mouse.click(8, 400);
  await expect(box).toBeHidden();
  await add.click();
  await box.getByRole("button", { name: "Close" }).click();
  await expect(box).toBeHidden();

  // A new scene, with its cast. The engine refuses the shot: the reason is in the dialog, and the scene is kept.
  await add.click();
  await page.getByTestId("add-shot-scene").selectOption("new");
  await page.getByTestId("add-scene-heading").fill("INT. STAIR - NIGHT");
  await page.getByTestId("scene-cast").getByRole("button", { name: "Mira Sol" }).click();
  await page.screenshot({ path: path.join(shots, "add_shot_new_scene.png") });
  const refuse = (url: URL) => url.pathname.endsWith("/olf/shot");
  await page.route(refuse, (route) => (route.request().method() === "POST" ? route.fulfill({ status: 400, json: { detail: "the disk is full" } }) : route.fallback()));
  await page.getByTestId("add-shot-submit").click();
  await expect(box.getByRole("alert")).toHaveText("the disk is full");
  await expect(words).toHaveValue("The lamp goes out.");
  await expect(page.getByTestId("add-shot-scene").locator("option:checked")).toHaveText("2 · INT. STAIR - NIGHT");
  await page.unroute(refuse);
  await page.getByTestId("add-shot-submit").click();

  // The editor of the new shot opens. The scene is there one time, and its shots start from their keyframes.
  await expect(page.getByTestId("shot-page")).toHaveAttribute("data-shot", "e02/s04/sh010");
  await expect(notice(page)).toHaveText("Added sh010 to e02/s04");
  const now = await project(page, dir);
  expect(now.episodes[0].scenes.map((row: { id: string }) => row.id)).toEqual(["e02/s03", "e02/s04"]);
  expect(now.episodes[0].scenes[1].characters).toEqual(["char/mira"]);
  expect(now.shots["e02/s04/sh010"].control).toEqual({ first_frame: "keyframe" });
  // Back: the grid has it, the dialog is closed, and its form is empty.
  await page.goBack();
  await expect(cards(page)).toHaveCount(4);
  await expect(box).toBeHidden();
  await add.click();
  await expect(words).toHaveValue("");
  // With the keyboard only, in the first scene.
  await page.keyboard.type("Tomas nods.");
  await page.getByTestId("add-shot-scene").selectOption({ index: 0 });
  await page.getByTestId("add-shot-submit").press("Enter");
  await expect(page.getByTestId("shot-page")).toHaveAttribute("data-shot", "e02/s03/sh020");
  // That scene does not say how the videos of its shots start, so the shot says it: Animate approved has it.
  await still(page, dir, "e02/s03/sh020");
  await page.goBack();
  await expect(page.getByTestId("batch-animate")).toHaveText("Animate 1 approved · est. $0", { timeout: 10_000 });
  expect(errors.filter((line) => !line.includes("400"))).toEqual([]); // the refusal of this test
});

test("⋯ adds the shot list of a script and an episode; an empty episode and an empty show say how to start", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await page.goto(`/#shows/${slug}/direct/e02`);
  // New episode: its season is named, and its empty grid opens with the two ways to add shots.
  await showAction(page, "New episode");
  const episode = page.getByTestId("new-episode-dialog");
  await expect(episode).toContainText("It joins Season 1 · First Light.");
  await page.getByTestId("new-episode-title").fill("The Third Light");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "The Third Light" })).toBeFocused();
  await expect(page.getByTestId("direct-summary")).toHaveText("No shots yet");
  await expect(page.getByTestId("direct-play-cut")).toHaveCount(0); // nothing to cut
  expect(await place(page)).toBe("direct/e03");
  expect(readFileSync(path.join(dir, "seasons/01.yaml"), "utf8")).toContain("episodes: [e02, e03]");
  await page.screenshot({ path: path.join(shots, "add_empty_episode.png") });

  // Shot list from script: two scenes, three shots. A second press while it writes adds nothing twice.
  const box = page.getByTestId("script-import");
  await page.getByTestId("direct-no-shots").getByRole("button", { name: "Shot list from script" }).click();
  await expect(box.getByTestId("script-text")).toBeFocused(); // a paste goes into the box
  // A file picker that the person closes sends "cancel" too, from its field: the dialog stays.
  await box.locator('input[type="file"]').dispatchEvent("cancel");
  await box.getByTestId("script-text").fill("INT. LAMP ROOM - NIGHT\n\nMira lifts the lamp.\n\nTomas waits.\n\nEXT. PIER - NIGHT\n\nA boat bumps the posts.\n");
  await expect(box.getByTestId("script-add")).toHaveText("Add 2 scenes · 3 shots to E03");
  await page.screenshot({ path: path.join(shots, "add_script.png") });
  await box.getByTestId("script-add").dblclick();
  await expect(box).toBeHidden();
  await expect(notice(page)).toHaveText("Added 2 scenes to E03");
  await expect(cards(page)).toHaveCount(3);
  await expect(page.getByTestId("direct-no-shots")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "The Third Light" })).toBeFocused(); // the button that opened the dialog is gone

  // The grid of the season has the card New episode; Back from the new one returns to it.
  await page.getByTestId("crumb-season").click();
  await expect(page.getByTestId("grid-card")).toHaveCount(2);
  await page.getByTestId("new-episode").click();
  await page.getByTestId("new-episode-title").fill("The Fourth Light");
  await Promise.all([plans(page), page.getByTestId("new-episode-add").click()]); // both answered, before its file goes below
  await expect(page.getByRole("heading", { name: "The Fourth Light" })).toBeVisible();
  await page.goBack();
  await expect(page.getByTestId("grid-card")).toHaveCount(3);

  // A show with no episode opens on its empty grid.
  rmSync(path.join(dir, "episodes"), { recursive: true });
  writeFileSync(path.join(dir, "seasons/01.yaml"), "id: season/01\ntitle: First Light\nepisodes: []\n");
  await page.goto(`/#shows/${slug}`);
  await page.reload();
  await expect(page.getByTestId("shows-page")).toContainText("No episodes yet");
  await expect(page.getByTestId("grid-card")).toHaveCount(0);
  await page.getByTestId("new-episode").click();
  await expect(episode).toContainText("It joins Season 1 · First Light.");
  await page.getByTestId("new-episode-title").fill("The First Light");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("direct-no-shots")).toBeVisible();
  expect(errors).toEqual([]);
});

test("a show with errors: nothing can be added, and each control says why", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const file = path.join(dir, S03);
  writeFileSync(file, readFileSync(file, "utf8").replace("location: loc/lighthouse", "location: loc/attic"));
  await page.goto(`/#shows/${slug}/direct/e02`);
  await expect(page.getByTestId("shows-banner")).toContainText("Render stays off");
  const add = page.getByTestId("add-shot");
  await expect(add).toBeDisabled();
  await expect(add).toHaveAttribute("title", "This show has errors. Fix them on the Issues page to add or render shots.");
  await expect(page.getByTestId("batch-actions")).toHaveCount(0);
  await page.getByTestId("show-more").click();
  const script = page.getByTestId("script-open");
  await expect(script).toHaveAttribute("aria-disabled", "true");
  await expect(script).toContainText("Fix them on the Issues page");
  await script.click({ force: true });
  await expect(page.getByTestId("script-import")).toBeHidden();
  expect(errors).toEqual([]);
});

test("the head renders approved keyframes and stale takes, one price question for each batch, and the cards stay in place", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const [first, second] = ["e02/s03/sh014", "e02/s03/sh015"];
  await page.goto(`/#shows/${slug}/direct/e02`);
  const batch = page.getByTestId("batch-actions");
  const animate = page.getByTestId("batch-animate");
  const stale = page.getByTestId("batch-stale");
  const top = async () => (await cards(page).first().boundingBox())!.y;
  await expect(cards(page)).toHaveCount(3);
  const rest = await top();
  await expect(batch).toHaveCount(0); // nothing to render

  await still(page, dir, first);
  await still(page, dir, second);
  await showAction(page, "Reload");
  await expect(animate).toHaveText("Animate 2 approved · est. $0");
  await expect(animate).toHaveAttribute("title", `${first} video: animate kf1\n${second} video: animate kf1`);
  await expect(stale).toHaveCount(0);
  expect(await top()).toBe(rest);
  await page.screenshot({ path: path.join(shots, "batch_animate.png") });

  // With a price: one question for the whole batch, in the place of the buttons. Cancel renders nothing.
  await priced(page);
  await showAction(page, "Reload");
  await expect(animate).toHaveText("Animate 2 approved · est. $2.40");
  await animate.click();
  await expect(batch).toContainText("Spend $2.40 on 2 renders?");
  await expect(animate).toHaveCount(0);
  await batch.getByRole("button", { name: "Cancel" }).click();
  await expect(animate).toBeVisible();
  await page.unroute("**/vinci-api/olf/batch");
  await showAction(page, "Reload");
  await expect(animate).toHaveText("Animate 2 approved · est. $0");
  expect(Object.keys((await project(page, dir)).takes).filter((id) => id.endsWith("/v1"))).toEqual([]);

  await animate.click();
  await expect(notice(page)).toHaveText("Rendered 2 takes for E02 · $0", { timeout: 60_000 });
  await expect(batch).toHaveCount(0);

  // The words of a shot change on disk: its keyframe renders again from the grid.
  const file = path.join(dir, S03);
  writeFileSync(file, readFileSync(file, "utf8").replace("toward the door.", "toward the open door."));
  await showAction(page, "Reload");
  await expect(stale).toHaveText("Re-render 1 stale");
  await expect(cards(page).first()).toContainText("Stale");
  await stale.click();
  await expect(notice(page)).toHaveText("Rendered 1 take for E02 · $0", { timeout: 60_000 });
  await expect(stale).toHaveCount(0);
  await page.getByTestId("shows-notice-dismiss").click(); // the notice is above the cards until a person closes it
  expect(await top()).toBe(rest);
  expect(errors).toEqual([]);
});

test("after Re-render stale, the grid and the shot's page ask for the new keyframe, and one button renders its video (COREPRODUC-981)", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const shot = "e02/s03/sh014";
  const card = cards(page).first();
  const [batch, stale] = [page.getByTestId("batch-actions"), page.getByTestId("batch-stale")];
  const summary = page.getByTestId("direct-summary");
  // An approved keyframe and its approved video; then the words of the shot change.
  await still(page, dir, shot);
  await write(page, "post", "/render", { path: dir, shot, kind: "video" });
  await write(page, "patch", "/select", { path: dir, shot, choices: { video: "v1" } });
  await write(page, "patch", "/take", { path: dir, take: `${shot}/v1`, status: "approved" });
  const file = path.join(dir, S03);
  writeFileSync(file, readFileSync(file, "utf8").replace("toward the door.", "toward the open door."));
  await page.goto(`/#shows/${slug}/direct/e02`);
  await expect(card).toContainText("Stale");
  await expect(summary).toHaveText("3 shots · 0 in the cut · Nothing to decide"); // the other two have no take yet
  await stale.click();
  await expect(notice(page)).toHaveText("Rendered 1 take for E02 · $0", { timeout: 60_000 });
  await expect(card.getByTestId("direct-state")).toHaveText("Unapproved take");
  await expect(card).not.toContainText("Stale");
  await expect(summary).toHaveText("3 shots · 0 in the cut · 1 to decide");
  await expect(batch).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "stale_keyframe_grid.png") });

  // The shot's page opens on it, beside the old video, and the approval says its name.
  await card.click();
  const takes = page.getByTestId("direct-take");
  await expect(takes).toHaveCount(2);
  await expect(takes.first()).toHaveAttribute("data-take", `${shot}/kf2`);
  await expect(takes.first()).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: path.join(shots, "stale_keyframe_shot.png") });
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf2");
  await expect(takes).toHaveCount(2);

  // With the approval taken back no button makes a video from that picture.
  await page.getByTestId("viewer-more").click();
  await page.getByTestId("direct-withdraw").click();
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Unapproved take");
  await page.getByTestId("direct-back").click();
  await expect(card.getByTestId("direct-state")).toHaveText("Unapproved take");
  await expect(batch).toHaveCount(0);
  await card.click();
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf2");

  // Now the old video is what is stale. Both batches of the engine have its render; the grid has one button.
  await page.getByTestId("direct-back").click();
  await expect(card).toContainText("Stale");
  await expect(stale).toHaveText("Re-render 1 stale");
  await expect(stale).toHaveAttribute("title", `${shot} video: v1 is stale`);
  await expect(page.getByTestId("batch-animate")).toHaveCount(0);
  const [mark, box] = [page.locator(".top-crumb").getByText("stale", { exact: true }), page.getByTestId("stale-banner")];
  await page.goto(`/#shows/${slug}/shot/${shot}`); // the editor
  await expect(mark).toBeVisible();
  await expect(box).toContainText("changed after v1 was rendered.");
  await expect(box).not.toContainText("Also stale"); // kf2 has the place of kf1
  await page.goto(`/#shows/${slug}/direct/e02`);
  await stale.click();
  await expect(card.getByTestId("direct-state")).toHaveText("Unapproved take", { timeout: 60_000 });
  await expect(batch).toHaveCount(0);
  expect((await project(page, dir)).takes[`${shot}/v2`].inputs.first_frame).toBe(`${shot}/kf2`);
  await card.click();
  await expect(takes.first()).toHaveAttribute("data-take", `${shot}/v2`);
  await expect(takes).toHaveCount(2); // v2 and v1: the keyframe has its video

  // The editor asks for nothing either: it counted each old take, so it said "stale" for good (COREPRODUC-983).
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved v2");
  await page.goto(`/#shows/${slug}/shot/${shot}`);
  const strip = page.getByTestId("strip-take");
  await expect(strip).toHaveCount(2);
  await expect(page.getByTestId("take-actions")).toContainText("v2");
  await expect(mark).toHaveCount(0);
  await expect(box).toHaveCount(0);
  // Each small picture has a frame; in WebKit they were black (COREPRODUC-988).
  await expect.poll(() => strip.locator("video").evaluateAll((all) => all.map((el) => (el as HTMLVideoElement).readyState >= 2))).toEqual([true, true]);
  await page.screenshot({ path: path.join(shots, "stale_editor_done.png") });
  await strip.filter({ hasText: "v1" }).click(); // an old take on screen still says why
  await expect(box).toContainText("changed after v1 was rendered.");
  await expect(box).not.toContainText("Also stale");
  await expect(mark).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a stale shot gets another keyframe after a rejection, and its approval counts beside a video that nobody approved (COREPRODUC-981)", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const shot = "e02/s03/sh014";
  const card = cards(page).first();
  const [stale, state] = [page.getByTestId("batch-stale"), card.getByTestId("direct-state")];
  /** Reject a take, as the editor does. */
  const reject = (name: string) => write(page, "patch", "/take", { path: dir, take: `${shot}/${name}`, status: "rejected" });
  await still(page, dir, shot);
  await write(page, "post", "/render", { path: dir, shot, kind: "video" });
  const file = path.join(dir, S03);
  writeFileSync(file, readFileSync(file, "utf8").replace("toward the door.", "toward the open door."));
  await reject("kf1"); // the chosen keyframe, and the only one
  await page.goto(`/#shows/${slug}/direct/e02`);
  await expect(card).toContainText("Unapproved take · Stale");
  await stale.click();
  await expect(card).not.toContainText("Stale", { timeout: 60_000 });
  await expect(state).toHaveText("Unapproved take");
  await expect(stale).toHaveCount(0);

  // The new one is rejected too: the shot needs a third one, and no video starts from a rejected picture.
  await reject("kf2");
  await expect(stale).toHaveAttribute("title", `${shot} keyframe: kf1 is stale`);
  await stale.click();
  await expect(stale).toHaveCount(0, { timeout: 60_000 });
  await card.click();
  const takes = page.getByTestId("direct-take");
  await expect(takes.first()).toHaveAttribute("data-take", `${shot}/kf3`);
  await expect(takes).toHaveCount(2); // kf3 and v1

  // The approval says that it is done, and a second Enter writes nothing.
  const writes: string[] = [];
  page.on("request", (req) => req.method() === "PATCH" && writes.push(new URL(req.url()).pathname.split("/").pop() || ""));
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf3");
  await expect(page.getByTestId("direct-shot-state")).toHaveText("Approved");
  const sent = writes.length;
  await page.keyboard.press("Enter");
  await page.getByTestId("direct-back").click();
  await expect(card).toContainText("Shot 01 · Stale"); // no "Unapproved take"
  await expect(page.getByTestId("direct-summary")).toContainText("Nothing to decide");
  await expect(stale).toHaveAttribute("title", `${shot} video: v1 is stale`);
  expect(writes.length).toBe(sent);
  expect(errors).toEqual([]);
});

test("a stale video with no keyframe to start from gets one first, and a good video asks for none (COREPRODUC-981, COREPRODUC-982)", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const shot = "e02/s03/sh014";
  const card = cards(page).first();
  const [stale, state] = [page.getByTestId("batch-stale"), card.getByTestId("direct-state")];
  const status = (name: string, value: string) => write(page, "patch", "/take", { path: dir, take: `${shot}/${name}`, status: value });
  // An agent renders the video in one step: the engine draws kf1 first, and nobody chooses it.
  await write(page, "post", "/render", { path: dir, shot, kind: "video" });
  await status("v1", "approved");
  await status("kf1", "rejected");
  await page.goto(`/#shows/${slug}/direct/e02`);
  await expect(page.getByTestId("direct-summary")).toContainText("Nothing to decide");
  await reloadWithPlans(page);
  await expect(card).not.toContainText(/Stale|Unapproved/);
  await expect(page.getByTestId("batch-actions")).toHaveCount(0); // the video is good without its keyframe

  // A new length: only the video is stale.
  await write(page, "patch", "/shot", { path: dir, shot, fields: { duration: 3 } });
  await expect(card).toContainText("Shot 01 · Stale");
  await expect(stale).toHaveAttribute("title", `${shot} keyframe: v1 is stale`);
  await status("kf1", "draft");
  await page.reload();
  await expect(stale).toHaveAttribute("title", `${shot} keyframe: v1 is stale`); // nobody chose kf1, and v1 has it already
  await stale.click();
  await expect(state).toHaveText("Unapproved take", { timeout: 60_000 });
  await expect(stale).toHaveCount(0);

  // An agent approves the new one and does not choose it: the card still asks, and the page has the choice.
  await status("kf2", "approved");
  await page.reload();
  await expect(state).toHaveText("Unapproved take");
  await card.click();
  await expect(page.getByTestId("direct-take").first()).toHaveAttribute("data-take", `${shot}/kf2`);
  await expectDecision(page, "Use kf2");
  await approveTake(page);
  await expect(page.getByTestId("direct-done")).toHaveText("✓ Approved kf2");
  await page.getByTestId("direct-back").click();
  await expect(card).toContainText("Shot 01 · Stale");
  await expect(stale).toHaveAttribute("title", `${shot} video: v1 is stale`);

  // New words, and the video at once from the old keyframe, as in the editor. Only keyframes are stale now, and beside
  // a good video no page of the director shows one: a button would sell a picture that nobody sees.
  await write(page, "patch", "/shot", { path: dir, shot, fields: { description: "Mira looks up from the key, afraid." } });
  await write(page, "post", "/render", { path: dir, shot, kind: "video" });
  await status("v2", "approved");
  await reloadWithPlans(page);
  await expect(card).not.toContainText(/Stale|Unapproved/);
  await expect(page.getByTestId("batch-actions")).toHaveCount(0);
  // The editor opens on that video and asks for nothing. Its Keyframe step has the stale keyframe on screen.
  await page.goto(`/#shows/${slug}/shot/${shot}`);
  await expect(page.getByTestId("take-actions")).toContainText("v2");
  const [mark, box] = [page.locator(".top-crumb").getByText("stale", { exact: true }), page.getByTestId("stale-banner")];
  await expect(mark).toHaveCount(0);
  await expect(box).toHaveCount(0);
  await page.getByTestId("shot-step-keyframe").click();
  await expect(box).toContainText("Stale: the shot's description changed after kf2 was rendered.");
  expect(errors).toEqual([]);
});

test("a batch renders what its question said, and no shot twice", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const [first, second, third] = ["e02/s03/sh014", "e02/s03/sh015", "e02/s03/sh016"];
  const videos = async () => Object.keys((await project(page, dir)).takes).filter((id) => /\/v\d+$/.test(id));
  const animate = page.getByTestId("batch-animate");
  const ask = question(page);
  await priced(page);
  await still(page, dir, first);
  await page.goto(`/#shows/${slug}/direct/e02`);
  // With the keyboard: the question has the focus, and not Confirm, so a key that is still down pays nothing.
  await animate.press("Enter");
  await expect(ask).toBeFocused();
  await expect(ask).toHaveAccessibleDescription("Spend $1.20 on 1 render?");
  await page.keyboard.press("Enter");
  await ask.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(animate).toBeFocused();
  expect(await videos()).toEqual([]);

  // Another keyframe is approved while the question is open. The page plans again; the question stays as it was.
  await animate.click();
  const planned = page.waitForResponse(async (res) => res.url().endsWith("/olf/batch") && (await res.json()).jobs?.length === 2);
  await still(page, dir, second);
  await planned;
  await expect(ask).toHaveAccessibleDescription("Spend $1.20 on 1 render?");
  await ask.getByRole("button", { name: "Confirm" }).click();
  await expect(notice(page)).toHaveText("Rendered 1 take for E02 · $0", { timeout: 60_000 });
  expect(await videos()).toEqual([`${first}/v1`]);

  // Two are asked, and while the first one renders, another client renders the second one.
  await still(page, dir, third);
  await expect(animate).toHaveText("Animate 2 approved · est. $2.40", { timeout: 10_000 });
  await animate.click();
  await expect(ask).toHaveAccessibleDescription("Spend $2.40 on 2 renders?");
  const hold = await held(page, "**/vinci-api/olf/render");
  await ask.getByRole("button", { name: "Confirm" }).click();
  await expect(notice(page)).toHaveText(/^Rendering 1 of 2: /);
  await write(page, "post", "/render", { path: dir, shot: third, kind: "video" });
  hold.go();
  await expect(notice(page)).toHaveText("Rendered 1 take for E02 · $0 · 1 left out: it changed in the meantime", { timeout: 60_000 });
  expect((await videos()).sort()).toEqual([`${first}/v1`, `${second}/v1`, `${third}/v1`]);

  // Nothing of the batch is left: it says so, and renders nothing.
  writeFileSync(path.join(dir, S03), readFileSync(path.join(dir, S03), "utf8").replace("toward the door.", "toward the open door."));
  await showAction(page, "Reload");
  await page.getByTestId("batch-stale").click();
  await expect(ask).toHaveAccessibleDescription(/ on 1 render\?$/);
  writeFileSync(path.join(dir, S03), readFileSync(path.join(dir, S03), "utf8").replace("toward the open door.", "toward the door."));
  await ask.getByRole("button", { name: "Confirm" }).click();
  await expect(notice(page)).toHaveText("Nothing rendered: E02 changed in the meantime.");
  await expect(page.getByTestId("batch-actions")).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" }); // a new plan can still be on its way
  expect(errors).toEqual([]);
});

for (const other of [false, true])
  test(`a batch ${other ? "renders a shot while the editor renders the same one of another show" : "leaves out a shot that its editor renders at that moment"}`, async ({ page }) => {
    const { dir, slug, errors } = await tide(page);
    const [first, second] = ["e02/s03/sh014", "e02/s03/sh015"];
    for (const shot of [first, second]) await still(page, dir, shot);
    const copy = `${dir}-2`; // two shows can have the same shot IDs
    rmSync(copy, { recursive: true, force: true });
    if (other) cpSync(dir, copy, { recursive: true });
    await page.goto(`/#shows/${slug}/direct/e02`);
    const batch = await held(page, "**/vinci-api/olf/render");
    await page.getByTestId("batch-animate").click();
    await expect(notice(page)).toHaveText(/^Rendering 1 of 2: /);
    const render = page.getByTestId("render-video");
    const editorOf = async (shot: string) => {
      await move(page, other ? `tidewatch-${showKey(copy)}` : slug, `shot/${shot}`);
      await expect(page.getByTestId("shot-page")).toHaveAttribute("data-shot", shot);
      await page.getByTestId("shot-step-video").click();
      await expect(render).toBeVisible();
    };
    await editorOf(first);
    await expect(render).toHaveText(other ? /^Render/ : "Rendering…"); // the batch renders the shot of its own show
    await expect(render).toBeEnabled({ enabled: other });
    await editorOf(second);
    const editor = await held(page, "**/vinci-api/olf/render"); // the newer route gets the request first
    await render.click();
    await expect(render).toHaveText("Rendering…");
    batch.go();
    await expect(notice(page)).toHaveText(other ? "Rendered 2 takes for E02 · $0" : "Rendered 1 take for E02 · $0 · 1 left out: it changed in the meantime", { timeout: 60_000 });
    await expect(render).toHaveText("Rendering…"); // the batch does not end the mark of the editor's own render
    editor.go();
    await expect(notice(page)).toHaveText(/^Rendered v1 for /, { timeout: 60_000 });
    const videos = async (show: string) => Object.keys((await project(page, show)).takes).filter((id) => /\/v\d+$/.test(id)).sort();
    expect(await videos(dir)).toEqual([`${first}/v1`, `${second}/v1`]);
    if (other) expect(await videos(copy)).toEqual([`${second}/v1`]);
    rmSync(copy, { recursive: true, force: true });
    expect(errors).toEqual([]);
  });

test("the batch buttons are of this visit and this episode; a shot that leaves the show gives way to its grid", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  const shot = "e02/s03/sh014";
  await write(page, "post", "/episode", { path: dir, title: "The Third Light", season: "season/01" });
  const { scene } = await write(page, "post", "/scene", { path: dir, episode: "e03", heading: "EXT. PIER - DAY" });
  await write(page, "post", "/shot", { path: dir, scene, description: "A boat bumps the posts." });
  await still(page, dir, shot);
  await page.goto(`/#shows/${slug}/direct/e02`);
  const animate = page.getByTestId("batch-animate");
  await expect(animate).toHaveText("Animate 1 approved · est. $0");

  // The plans take a while from here on. Another episode never shows the ones of this episode.
  let go = () => undefined as void;
  const free = new Promise<void>((done) => (go = done));
  await page.route("**/vinci-api/olf/batch", async (route) => (await free, route.continue()));
  await move(page, slug, "direct/e03");
  await expect(cards(page)).toHaveCount(1);
  await expect(animate).toHaveCount(0);
  // And the grid never shows the ones of an earlier visit: the editor rendered the video since then.
  await move(page, slug, `shot/${shot}`);
  await page.getByTestId("shot-step-video").click();
  await page.getByTestId("render-video").click();
  await expect(notice(page)).toContainText("Rendered v1", { timeout: 60_000 });
  await move(page, slug, "direct/e02");
  await expect(cards(page)).toHaveCount(3);
  await expect(animate).toHaveCount(0);
  const planned = page.waitForResponse("**/vinci-api/olf/batch");
  go();
  await planned;
  await expect(animate).toHaveCount(0);

  // The file of a shot is deleted while its editor is open: the load after its render opens the grid.
  await page.route("**/vinci-api/olf/render", async (route) => {
    const res = await route.fetch();
    rmSync(path.join(dir, "episodes/e02/scenes/s03/sh016.yaml"));
    await route.fulfill({ response: res });
  });
  await move(page, slug, "shot/e02/s03/sh016");
  await page.getByTestId("render-keyframe").click();
  await expect(cards(page)).toHaveCount(2);
  expect(await place(page)).toBe("direct/e02");
  expect(errors).toEqual([]);
});

test("a website: a price question goes away with its episode", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await page.addInitScript(() => localStorage.setItem("vinci-shows-direct-v1", "0"));
  await write(page, "post", "/episode", { path: dir, title: "The Third Light", season: "season/01" });
  await still(page, dir, "e02/s03/sh014");
  await priced(page);
  await page.goto(`/#shows/${slug}/storyboard/e02`);
  await page.getByTestId("batch-animate").click();
  await expect(question(page)).toContainText("Spend $1.20 on 1 render?");
  await move(page, slug, "storyboard/e03");
  await expect(page.getByTestId("batch-animate")).toHaveText("Animate approved · est. $0");
  await expect(question(page)).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" }); // the plans of E03 are still on their way
  expect(errors).toEqual([]);
});

test("a done write closes its dialog, also when the show does not load after it; a person who went on is not pulled back", async ({ page }) => {
  const { dir, slug, errors } = await tide(page);
  await page.goto(`/#shows/${slug}/direct/e02`);
  const add = page.getByTestId("add-shot");
  const box = page.getByTestId("add-shot-dialog");
  const words = page.getByLabel("Shot description");
  const load = (url: URL) => url.pathname.endsWith("/olf/project");
  // The shot is in the files, and the show does not load: the notice says both.
  await add.click();
  await words.fill("The lamp goes out.");
  await page.route(load, (route) => route.fulfill({ status: 500, json: { detail: "the disk is busy" } }));
  await page.getByTestId("add-shot-submit").click();
  await expect(box).toBeHidden();
  await expect(notice(page)).toHaveText("Saved, but the show did not reload: the disk is busy");
  expect(await place(page)).toBe("direct/e02");
  await page.unroute(load);
  await showAction(page, "Reload");
  await expect(cards(page)).toHaveCount(4);

  // The page loads the show by itself just then, and that load replaces the one of the write: the editor opens all the same.
  let loads = 0;
  let second = () => undefined as void;
  const newer = new Promise<void>((done) => (second = done));
  await page.route(load, async (route) => {
    if (++loads === 1) await newer;
    else second();
    await route.continue();
  });
  await add.click();
  await expect(words).toHaveValue("");
  await words.fill("Mira waits.");
  await page.getByTestId("add-shot-submit").click();
  await expect(page.getByTestId("shot-page")).toHaveAttribute("data-shot", "e02/s03/sh030");
  await expect(notice(page)).toHaveText("Added sh030 to e02/s03");
  await page.unroute(load);

  // Escape while it writes, then the bible: the page stays there.
  await page.goBack();
  const slow = await held(page, "**/vinci-api/olf/shot");
  await add.click();
  await words.fill("Mira sits.");
  await page.getByTestId("add-shot-submit").click();
  await page.keyboard.press("Escape");
  await showAction(page, "Bible");
  await expect.poll(() => place(page)).toMatch(/^bible/);
  slow.go();
  await expect(notice(page)).toHaveText("Added sh040 to e02/s03");
  expect(await place(page)).toMatch(/^bible/);

  // Escape while it writes, then the same dialog of another episode: it stays open with its words.
  await write(page, "post", "/episode", { path: dir, title: "The Third Light", season: "season/01" });
  await page.goBack();
  const loaded = page.waitForResponse((res) => load(new URL(res.url()))); // the 6 cards are there before it too
  await showAction(page, "Reload");
  await loaded;
  await expect(cards(page)).toHaveCount(6);
  const late = await held(page, "**/vinci-api/olf/shot");
  await add.click();
  await words.fill("Mira stands.");
  await page.getByTestId("add-shot-submit").click();
  await page.keyboard.press("Escape");
  await move(page, slug, "direct/e03");
  await expect(page.getByTestId("direct-no-shots")).toBeVisible();
  await add.click();
  await words.fill("A boat bumps the posts.");
  late.go();
  await expect(notice(page)).toHaveText("Added sh050 to e02/s03");
  expect(await place(page)).toBe("direct/e03");
  await expect(box).toBeVisible();
  await expect(words).toHaveValue("A boat bumps the posts.");

  // The same, and back in the first episode with a new form: it stays too. A refused shot: the notice says why.
  for (const refusal of ["", "the disk is full"]) {
    await page.keyboard.press("Escape");
    await move(page, slug, "direct/e02");
    await expect(cards(page)).toHaveCount(refusal ? 8 : 7);
    const again = await held(page, "**/vinci-api/olf/shot", refusal);
    await add.click();
    await words.fill("Mira runs.");
    await page.getByTestId("add-shot-submit").click();
    await page.keyboard.press("Escape");
    await move(page, slug, "direct/e03");
    await expect(page.getByTestId("direct-no-shots")).toBeVisible();
    if (!refusal) await move(page, slug, "direct/e02");
    await add.click();
    await words.fill("Tomas waits.");
    again.go();
    await expect(notice(page)).toHaveText(refusal ? `The shot was not added: ${refusal}` : "Added sh060 to e02/s03");
    expect(await place(page)).toBe(refusal ? "direct/e03" : "direct/e02");
    await expect(box).toBeVisible();
    await expect(words).toHaveValue("Tomas waits.");
  }

  // The same for a new episode, by way of the bible, which has no such dialog.
  await page.keyboard.press("Escape");
  await page.getByTestId("crumb-season").click();
  const slower = await held(page, "**/vinci-api/olf/episode");
  const title = page.getByTestId("new-episode-title");
  await page.getByTestId("new-episode").click();
  await title.fill("The Fourth Light");
  await page.getByTestId("new-episode-add").click();
  await page.keyboard.press("Escape");
  await showAction(page, "Bible");
  await expect.poll(() => place(page)).toMatch(/^bible/);
  await page.goBack();
  await page.getByTestId("new-episode").click();
  await title.fill("The Fifth Light");
  slower.go();
  await expect(notice(page)).toHaveText("Added episode E04 · The Fourth Light");
  await expect(title).toHaveValue("The Fifth Light");
  await expect(page.getByTestId("grid-card")).toHaveCount(3);

  // Another season has a form of its own.
  const one = path.join(dir, "seasons/01.yaml");
  writeFileSync(path.join(dir, "seasons/02.yaml"), "id: season/02\ntitle: Low Tide\nepisodes: [e04]\n");
  writeFileSync(one, readFileSync(one, "utf8").replace(", e04]", "]")); // last: two cards then say that both files are read
  await page.keyboard.press("Escape");
  await showAction(page, "Reload");
  await expect(page.getByTestId("grid-card")).toHaveCount(2);
  await move(page, slug, "season/02");
  await expect(page.getByTestId("grid-card")).toHaveCount(1);
  await page.getByTestId("new-episode").click();
  await expect(title).toHaveValue("");
  expect(errors.filter((line) => !/ (500|400) /.test(line))).toEqual([]); // the show that did not load, the refused shot
});

test("a shot staged in 3D shows its layout on the card; the Cut page has the preview files, the grid has not", async ({ page }) => {
  const { dir, slug, errors } = await lampOil(page);
  const { shot } = await write(page, "post", "/shot", { path: dir, scene: "e01/s02", description: "Tomas opens the lamp room.", framing: "wide" });
  const frame = readFileSync(path.join(TIDEWATCH, "bible/locations/lighthouse/establishing.png")).toString("base64");
  await write(page, "post", "/storyboard", { path: dir, shot, data: frame });
  await page.goto(`/#shows/${slug}/direct/e01`);
  const card = page.locator(`[data-testid="direct-card"][data-shot="${shot}"]`);
  await expect(card).toContainText("No takes");
  await expect(card.locator("img")).toHaveAttribute("src", /storyboard/);
  await expect.poll(() => card.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByTestId("cut-previs")).toHaveCount(0);

  await showAction(page, "Cut");
  const files = page.getByTestId("cut-previs");
  await expect(files.getByRole("button")).toHaveText(["E-conte sheet", "Animatic", "Mock render"]);
  await files.getByRole("button", { name: "E-conte sheet" }).click();
  const link = page.getByTestId("previs-files").getByRole("link", { name: "previs/e01/e01-sheet.pdf" });
  await expect(link).toBeVisible({ timeout: 60_000 });
  expect((await page.request.get(String(await link.getAttribute("href")))).headers()["content-type"]).toBe("application/pdf");
  await files.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, "cut_preview_files.png") });
  expect(errors).toEqual([]);
});

/** The guide's ring is 4 px around its target, and its card covers no part of it. */
async function ringOn(page: Page, target: Locator) {
  await expect
    .poll(async () => {
      const [ring, el, card] = [await page.getByTestId("shows-guide-ring").boundingBox(), await target.boundingBox(), await page.getByTestId("shows-guide").boundingBox()];
      if (!ring || !el || !card) return "not on the page";
      if (Math.abs(ring.x + 4 - el.x) > 1 || Math.abs(ring.y + 4 - el.y) > 1) return `the ring is at ${Math.round(ring.x)}, ${Math.round(ring.y)}, the target at ${Math.round(el.x)}, ${Math.round(el.y)}`;
      return card.x < el.x + el.width && el.x < card.x + card.width && card.y < el.y + el.height && el.y < card.y + card.height ? "the card covers it" : "ok";
    })
    .toBe("ok");
}

test("the Shows guide goes from the grid to a shot's editor and back, up to the Cut", async ({ page }) => {
  test.setTimeout(120_000);
  const { slug, errors } = await tide(page, "");
  const guide = page.getByTestId("shows-guide");
  const step = async (n: string, title: string) => {
    await expect(guide).toHaveAttribute("data-step", n);
    await expect(guide.locator("h3")).toHaveText(title);
  };
  // The open screen: the ring is around both ways to start (the card covered the second one, COREPRODUC-970).
  await page.goto("/#shows");
  await step("1", "Start a show");
  await ringOn(page, page.locator('[data-guide="shows-start"]'));
  await page.goto(`/#shows/${slug}/direct/e02`);
  // The bible is in ⋯: the ring goes to ⋯, then to its row in the open menu.
  await step("3", "Open the bible");
  await ringOn(page, page.getByTestId("show-more"));
  await page.getByTestId("show-more").click();
  await ringOn(page, page.getByTestId("shows-tab-bible"));
  await page.screenshot({ path: path.join(shots, "guide_menu.png") });
  await page.getByTestId("shows-tab-bible").click();
  await step("4", "The character sheet");
  await page.getByTestId("shows-guide-next").click();
  await step("5", "Open a shot");
  await ringOn(page, page.getByTestId("shows-section-direct"));
  await page.getByTestId("shows-section-direct").click();
  await ringOn(page, cards(page).first());
  await cards(page).first().click();
  // The page of a shot with no take sends the person to its editor.
  await step("5", "Open the editor");
  await ringOn(page, page.getByTestId("direct-open-editor"));
  await page.getByTestId("direct-open-editor").click();
  await step("6", "Stage the shot in 3D");
  await page.getByTestId("render-keyframe").click(); // a person can go past the stage
  await step("8", "Approve a keyframe");
  // On the director's page: Approve is in ⋯ of the picture. The approved still renders from the grid.
  await page.getByTestId("shot-back").click();
  await step("8", "Approve a keyframe");
  await approveTake(page);
  await step("9", "Render the video");
  await page.getByTestId("crumb-episode").click();
  await page.getByTestId("batch-animate").click();
  await expect(notice(page)).toHaveText("Rendered 1 take for E02 · $0", { timeout: 60_000 });
  await cards(page).first().click();
  await step("10", "Approve the video");
  await approveTake(page);
  await step("11", "Open the Cut");
  await showAction(page, "Cut");
  await step("done", "Your first shot is done");
  await ringOn(page, page.getByTestId("cut-use-approved"));
  await page.getByTestId("shows-guide-close").click();
  await expect(guide).toHaveCount(0);
  // ⋯ of a grid opens it again.
  await page.getByTestId("shows-tab-direct").click();
  await showAction(page, "Guide");
  await step("3", "Open the bible");
  expect(errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the dialogs fit the screen, a shot list shows its words, and the guide covers no way to add", async ({ page }) => {
    const { slug, errors } = await tide(page, "show bible");
    await page.goto(`/#shows/${slug}/direct/e02`);
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    await showAction(page, "New episode");
    await page.getByTestId("new-episode-title").fill("The Third Light");
    await page.getByTestId("new-episode-add").tap();
    // The first shot: the ring is on Add shot, and the card is neither on it nor under the top bar.
    await expect(page.getByTestId("shows-guide").locator("h3")).toHaveText("Add your first shot");
    await ringOn(page, page.getByTestId("add-shot"));
    const bar = (await page.locator(".top").boundingBox())!;
    expect((await page.getByTestId("shows-guide").boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height);
    await page.screenshot({ path: path.join(shots, "add_phone_guide.png") });

    await page.getByTestId("add-shot").tap();
    const box = page.getByTestId("add-shot-dialog");
    for (const field of await box.locator("input, select, textarea, footer button").all()) expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await box.boundingBox())!.width).toBeLessThanOrEqual(390);
    await box.getByRole("button", { name: "Cancel" }).tap();

    await page.getByTestId("direct-no-shots").getByRole("button", { name: "Shot list from script" }).tap();
    const line = "Mira climbs the iron stair to the lamp room with the oil can in both hands.";
    await page.getByTestId("script-text").fill(`INT. STAIR - NIGHT\n\n${line}\n`);
    const words = page.getByTestId("script-shot").first().locator(".script-desc");
    await expect(words).toHaveText(line);
    expect(await words.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0); // it had three letters of it before
    await page.screenshot({ path: path.join(shots, "add_phone_script.png") });
    expect(await sideways()).toBe(0);
    await page.getByTestId("script-add").tap();
    await expect(cards(page)).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("the batches are a row under the title, and the editor's back button names the shot", async ({ page }) => {
    const { dir, slug, errors } = await tide(page);
    await still(page, dir, "e02/s03/sh014");
    await page.goto(`/#shows/${slug}/direct/e02`);
    const animate = (await page.getByTestId("batch-animate").boundingBox())!;
    const play = (await page.getByTestId("direct-play-cut").boundingBox())!;
    expect(animate.y).toBeGreaterThanOrEqual(play.y + play.height);
    expect(animate.height).toBeGreaterThanOrEqual(44);
    await openEditor(page, "e02/s03/sh015"); // Open editor is under the words of the empty shot, with the viewer closed
    await expect(page.getByTestId("shot-back")).toHaveText("‹ Shot 02");
    await page.getByTestId("shot-back").tap();
    expect(await place(page)).toBe("direct/e02/s03/sh015");

    // A take that needs a new render says so on the narrow card too, after the state of its shot.
    await write(page, "post", "/render", { path: dir, shot: "e02/s03/sh014", kind: "video" });
    const file = path.join(dir, S03);
    writeFileSync(file, readFileSync(file, "utf8").replace("toward the door.", "toward the open door."));
    await page.goto(`/#shows/${slug}/direct/e02`);
    const facts = cards(page).first().locator(".olf-gcard-facts");
    await expect(facts).toHaveText("Shot 01 · Unapproved take · Stale");
    await expect(facts.getByText("Stale")).toBeVisible();
    expect(await facts.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1); // all of it: no line is cut
    await page.screenshot({ path: path.join(shots, "batch_phone_stale.png") });
    expect(errors).toEqual([]);
  });

  test("the guide's card leaves its control free: a row of the open menu, and the stage on each size of phone", async ({ page }) => {
    const { slug, errors } = await tide(page, "show");
    const card = page.getByTestId("shows-guide");
    const menu = page.getByRole("menu");
    /** The page has scrolled to the target: the ring stands still. */
    const settled = async () => {
      let last = "";
      await expect.poll(async () => last === (last = JSON.stringify(await page.getByTestId("shows-guide-ring").boundingBox())) && last !== "null", { intervals: [150] }).toBe(true);
    };
    /** A press in the middle of a control reaches it: it is on the screen, with nothing over it. */
    const free = (control: Locator) =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });

    // The card is under the open menu. A small phone has no room there: the card waits until the menu closes.
    await page.goto(`/#shows/${slug}/direct/e02`);
    await page.getByTestId("show-more").tap();
    await ringOn(page, page.getByTestId("shows-tab-bible"));
    const [open, under] = [(await menu.boundingBox())!, (await card.boundingBox())!];
    expect(under.y).toBeGreaterThanOrEqual(open.y + open.height);
    await page.setViewportSize({ width: 375, height: 553 });
    await expect(card).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(card).toBeVisible();
    await page.getByTestId("show-more").tap();
    await page.getByTestId("shows-tab-bible").tap();
    await page.getByTestId("shows-guide-next").tap();
    await page.getByTestId("shows-section-direct").tap();

    // The build card of the stage is too tall for a place beside the card: the page scrolls it, or its button, to the top.
    await openEditor(page);
    for (const [width, height] of [[390, 844], [390, 664], [375, 553], [320, 568], [667, 375]]) {
      await page.setViewportSize({ width, height });
      await page.reload();
      await page.getByTestId("shot-step-stage").tap();
      await expect(card.locator("h3")).toHaveText("Stage the shot in 3D");
      await expect(page.getByTestId("scene-lab-empty")).toBeVisible();
      await settled();
      const build = page.getByRole("button", { name: "Auto-stage this shot" });
      expect([await free(build), await free(page.getByTestId("shows-guide-close"))], `${width} × ${height}`).toEqual([true, true]);
      await page.screenshot({ path: path.join(shots, `guide_stage_${width}x${height}.png`) });
      if (height === 664) {
        // The person scrolls back up: the card has no room under the stage now, and stays at the bottom of the window.
        await page.locator(".shows-main").evaluate((el) => el.scrollBy(0, -120));
        await settled();
        expect(await free(build)).toBe(true);
      }
      if (height === 375) {
        // The person scrolls far past the stage: the card stays on the screen, with its buttons.
        await page.mouse.move(200, 118); // over the page, not over the card
        await page.mouse.wheel(0, 3000);
        await expect(page.getByTestId("scene-lab-empty")).not.toBeInViewport();
        await settled();
        const [bar, box] = [(await page.locator(".top").boundingBox())!, (await card.boundingBox())!];
        expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
      }
    }

    // The page of a person with no shows does not scroll far. A low window has no tip in the card, so the card fits there.
    const { id } = await (await page.request.post("/vinci-api/projects", { data: { name: "e2e guide" } })).json();
    for (const [width, height] of [[320, 568], [667, 375]]) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await page.goto(`/?project=${id}#shows`);
      await expect(card.locator("h3")).toHaveText("Start a show");
      await settled();
      expect([await free(page.getByTestId("shows-new")), await free(page.getByTestId("shows-open-sample"))], `${width} × ${height}`).toEqual([true, true]);
      await page.screenshot({ path: path.join(shots, `guide_open_${width}x${height}.png`) });
    }
    expect(errors).toEqual([]);
  });
});
