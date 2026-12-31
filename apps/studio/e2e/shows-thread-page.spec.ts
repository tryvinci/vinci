import { type Page, expect, test } from "@playwright/test";
import { appendFileSync, cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { copyLampOil, shots, showKey } from "./lamp-oil";
import { approveTake, citeFrom, openViewer } from "./cite";
import { pageErrors } from "./page-errors";

/**
 * The talk of a show in the middle of the page, with the project in a panel beside it (COREPRODUC-872, 1060), and the
 * unapproved takes that it touched, one press away in that panel (COREPRODUC-874). Each test has a Studio project of its
 * own with a copy of Lamp Oil in two episodes. The agents are the fake ones of e2e/fake-cli: no real agent and no paid
 * model runs.
 */

/** The takes that wait: Shot 01 and Shot 03 of the first episode, Shot 02 of the second one. */
const [LAMP, PATH_, SEA] = ["e01/s01/sh010/v1", "e01/s01/sh030/v2", "e02/s01/sh020/v2"];
const shotOf = (take: string) => take.slice(0, take.lastIndexOf("/"));

type World = { errors: string[]; project: string; dir: string; slug: string };

const post = async (page: Page, route: string, data: Record<string, unknown>) => {
  const res = await page.request.post(`/vinci-api${route}`, { data });
  expect(res.ok(), `${route}: ${await res.text()}`).toBe(true);
  return res.json();
};

/** Lamp Oil in `dir` with its media, a second episode (a copy of the first) and three takes that wait. */
async function twoEpisodes(dir: string): Promise<void> {
  await copyLampOil(dir);
  const edit = (file: string, from: RegExp | string, to: string) => writeFileSync(path.join(dir, file), readFileSync(path.join(dir, file), "utf8").replace(from, to));
  for (const part of ["episodes", "takes"]) {
    cpSync(path.join(dir, part, "e01"), path.join(dir, part, "e02"), { recursive: true });
    for (const file of readdirSync(path.join(dir, part, "e02"), { recursive: true, encoding: "utf8" })) {
      if (file.endsWith(".yaml")) edit(path.join(part, "e02", file), /\be01\b/g, "e02");
    }
  }
  edit("seasons/01.yaml", "[e01]", "[e01, e02]");
  for (const take of [LAMP, PATH_, SEA]) edit(`takes/${take}.yaml`, "status: approved", "status: draft");
}

/** The Studio in a new project with the show, and the console watched. */
async function boot(page: Page): Promise<World> {
  const errors = pageErrors(page);
  const project = String((await post(page, "/projects", { name: `Threads ${Date.now()}` })).id);
  await page.addInitScript(() => {
    for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
    localStorage.setItem("vinci-shows-agent", "cursor_agent");
  });
  const dir = String((await post(page, "/olf/new", { title: "Lamp Oil", project_id: project })).path);
  await twoEpisodes(dir);
  return { errors, project, dir, slug: `lamp-oil-${showKey(dir)}` };
}

/** Go to a place of the show, and wait until the Studio's boot is over (Next.js writes its own URL back while it starts). */
async function visit(page: Page, world: World, place: string): Promise<void> {
  const ready = page.waitForResponse((res) => res.url().includes("/runs?project="));
  await page.goto(`/?project=${world.project}`);
  await ready;
  await page.goto(`/?project=${world.project}#shows/${world.slug}/direct/${place}`);
}

const cite = (take: string) => ({ take, kind: "video", time: 1, until: 1.04 });
/** Write a note that cites these takes. `agent`: the fake agent answers it. Returns its thread. */
async function note(page: Page, world: World, text: string, takes: string[] = [], agent = false): Promise<string> {
  const parts = [`${text} `, ...takes.map((_, i) => ({ cite: i + 1 }))];
  const { thread } = await post(page, "/olf/threads", { path: world.dir, parts, cites: takes.map(cite) });
  if (agent) await post(page, "/olf/threads/agent", { path: world.dir, thread, agent: "cursor_agent" });
  return thread;
}
/** A thread on three shots in two episodes: its note cites Shot 01, and each of its two helpers cites one more. */
async function team(page: Page, world: World): Promise<string> {
  const thread = await note(page, world, "Match the dusk light over these shots", [LAMP], true);
  for (const [text, take] of [["Check the light on the path", PATH_], ["Check the color of the sea", SEA]]) {
    const helper = await note(page, world, text, [take]);
    appendFileSync(path.join(world.dir, "threads", `${helper}.yaml`), `started_by: {thread: ${thread}, agent: cursor_agent}\n`);
    await post(page, "/olf/threads/agent", { path: world.dir, thread: helper, agent: "cursor_agent" });
  }
  return thread;
}
/** The director's approval of a take, as the shot page writes it. */
const approve = async (page: Page, world: World, take: string) => {
  const res = await page.request.patch("/vinci-api/olf/take", { data: { path: world.dir, take, status: "approved" } });
  expect(res.ok(), await res.text()).toBe(true);
};

const rows = (page: Page) => page.getByTestId("takes-row");
/** The bar of the drawer: a narrow page of a talk has none. */
const toggle = (page: Page) => page.getByTestId("takes-toggle");
/** The button of the unapproved takes, in the head of the talk. */
const count = (page: Page) => page.getByTestId("takes-count");
/** The talk in the middle of the page. */
const talkOf = (page: Page, thread: string) => page.locator(`[data-testid="threads"][data-thread="${thread}"]`);
/** Open the page of a talk, with the takes that it touched in the panel. */
async function openTakes(page: Page, world: World, thread: string): Promise<void> {
  await visit(page, world, `thread/${thread}`);
  await expect(talkOf(page, thread)).toBeVisible();
  await count(page).click();
  await expect(count(page)).toHaveAttribute("aria-expanded", "true");
}
/** The viewer has its picture. */
const framed = async (page: Page) => {
  await openViewer(page);
  await expect.poll(() => page.locator(".olf-player-pic .olf-cut-layer").first().evaluate((el) => (el instanceof HTMLVideoElement ? el.readyState >= 2 : (el as HTMLImageElement).naturalWidth > 0))).toBe(true);
};
const wide = (page: Page) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.querySelector(".shows-main")?.scrollWidth || 0) - innerWidth);

test("a thread on three shots in two episodes: Activity opens its talk beside the project, its takes are one press away, and one approval takes one away", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await team(page, world);
  await visit(page, world, "e01");
  const row = page.locator(`[data-row="${id}"]`);
  await expect(row).toContainText("3 shots");
  await row.getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  await expect(talkOf(page, id)).toBeVisible();
  await expect(page.getByTestId("activity")).toBeVisible(); // it stays beside the thread
  await expect(page.getByTestId("project-episodes").getByTestId("grid-card")).toHaveCount(2); // the project
  await expect(rows(page)).toHaveCount(0);
  await expect(count(page)).toHaveAccessibleName("3 unapproved takes");
  await count(page).click();
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).nth(2)).toContainText("E02 · Shot 02");
  await framed(page);
  await expect(page.locator(".olf-player video")).toHaveCount(1); // only the chosen row loads its video
  await page.screenshot({ path: path.join(shots, "thread_page.png") });

  // The next row by keyboard: its own video, and its episode's address stays the thread's.
  await rows(page).first().focus();
  await page.keyboard.press("End");
  await expect(rows(page).nth(2)).toBeFocused();
  await expect(page.getByTestId("takes")).toContainText("E02 · Shot 02 · v2");
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));

  // Approve Shot 01 on its shot page: it leaves the panel.
  await rows(page).first().click();
  await page.getByTestId("takes-open-shot").click();
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(LAMP)}/${id}$`));
  await framed(page);
  await approveTake(page);
  await expect(page.getByTestId("direct-shot-state")).toContainText("Approved");
  await page.goBack();
  await expect(rows(page)).toHaveCount(2); // the takes are still in the panel
  await expect(page.locator(`[data-testid="takes-row"][data-shot="${shotOf(LAMP)}"]`)).toHaveCount(0);
  // The arrow goes back to the project, and the talk stays.
  await page.getByTestId("direct-back").click();
  await expect(page.getByTestId("project-episodes")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  expect(world.errors).toEqual([]);
});

test("a note that loads after its page takes no focus from an open menu or from the text field (COREPRODUC-973)", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  await note(page, world, "The lamp is too dark", [LAMP]);
  const id = await note(page, world, "Make the path longer", [LAMP]);
  const thread = talkOf(page, id);
  /** Open the shot for the second note, with the notes held back. Returns what lets them load. */
  const open = async () => {
    let load = () => undefined as void;
    const free = new Promise<void>((done) => (load = done));
    await page.route("**/vinci-api/olf/threads?*", async (route) => {
      await free;
      await route.fallback();
    });
    await visit(page, world, `${shotOf(LAMP)}/${id}`);
    await framed(page);
    await expect(thread).toHaveCount(0);
    return async () => {
      load();
      await expect(thread).toContainText("Make the path longer");
      await page.waitForTimeout(300); // it took the focus some frames after that
    };
  };

  // Nothing is in use: the picture has the focus, and keeps it.
  await (await open())();
  await expect(page.getByTestId("player-picture")).toBeFocused();

  // Words that the person types go on in the text field: outside of it, C cites a frame, R opens a range and the rest is lost.
  const words = page.getByTestId("composer-text");
  let load = await open();
  await words.click();
  await page.keyboard.type("Too dark, ");
  await load();
  await page.keyboard.type("or crop it");
  await expect(words).toHaveValue("Too dark, or crop it");
  await expect(page.getByTestId("composer-cite")).toHaveCount(0);
  await words.fill("");

  // The menu of the shot stays open, and Approve in it works.
  load = await open();
  await page.getByTestId("viewer-more").click();
  await load();
  await page.getByTestId("direct-approve-menu").click();
  await expect(page.getByTestId("direct-shot-state")).toContainText("Approved");
  expect(world.errors).toEqual([]);
});

// Bug fixed (COREPRODUC-1037, found 2026-12-28 in a test run, since v0.3.0; 0 user reports): the event of a scroll comes one
// frame late. When the talk grew in that frame, it was "far from its end": it went on to no new message, and the answer of
// the agent was below the text field.
test("the talk goes on to a new message, also when it grew in the moment of a scroll, and stays where the person reads (COREPRODUC-1037)", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const thread = await note(page, world, "A line of the script.\n\n".repeat(60));
  await visit(page, world, `thread/${thread}`);
  const talk = page.getByTestId("talk");
  const messages = page.getByTestId("thread-message");
  const gap = () => talk.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
  const more = (text: string) => post(page, "/olf/threads", { path: world.dir, thread, text });
  await expect(messages).toHaveCount(1);
  await expect.poll(gap).toBe(0); // it opens at the newest words
  /** Scroll, and make the talk longer before the event of that scroll, as the line of a working agent does. */
  const grow = (from: number) =>
    talk.evaluate((el, up) => new Promise<void>((done) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - up;
      window.setTimeout(() => {
        el.addEventListener("scroll", () => window.setTimeout(done), { once: true });
        el.scrollTop = el.scrollHeight;
        el.append(Object.assign(document.createElement("div"), { style: "height: 200px" }));
      }, 100);
    }), from);
  await grow(20);
  expect(await gap()).toBeGreaterThanOrEqual(200);
  await more("A second note");
  await expect(messages).toHaveCount(2);
  await expect.poll(gap).toBe(0);
  // The person scrolls up to read: a new message moves nothing.
  await talk.hover();
  await page.mouse.wheel(0, -300);
  await expect.poll(gap).toBeGreaterThan(250);
  const at = await talk.evaluate((el) => el.scrollTop);
  await more("A third note");
  await expect(messages).toHaveCount(3);
  expect(await talk.evaluate((el) => el.scrollTop)).toBe(at);
  // Back at the end: it goes on again.
  await page.mouse.wheel(0, 9000);
  await expect.poll(gap).toBe(0);
  await more("A fourth note");
  await expect(messages).toHaveCount(4);
  await expect.poll(gap).toBe(0);
  expect(world.errors).toEqual([]);
});

test("words typed while a new name, Settle or an agent's install ends stay in the text field, and Enter gives the focus back (COREPRODUC-973)", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await note(page, world, "The lamp is too dark", [LAMP]);
  // An agent that needs its adapter, and no real npm install in a test.
  const agents = async (ready: boolean) => {
    const { agents: all } = await (await page.request.get("/vinci-api/olf/agents")).json();
    return { agents: all.map((one: { id: string }) => ({ ...one, ready: ready || one.id !== "claude_code" })) };
  };
  await page.route("**/vinci-api/olf/agents", async (route) => route.fulfill({ json: await agents(false) }));
  await page.route("**/vinci-api/olf/agents/install", async (route) => route.fulfill({ json: await agents(true) }));
  await visit(page, world, shotOf(LAMP));
  await framed(page);
  const [words, thread, row, title] = [page.getByTestId("composer-text"), page.locator(`[data-testid="thread"][data-thread="${id}"]`), page.locator(`[data-row="${id}"]`), page.getByTestId("thread-title-input")];
  const inPanel = async (item: string) => {
    await thread.getByTestId("thread-more").click();
    await page.getByTestId(item).click();
  };
  const inActivity = async () => {
    await row.click({ button: "right" });
    await page.getByTestId("activity-rename").click();
  };
  /** Type in the text field, with the engine's answer held back until the middle of the words. */
  const typed = async (start: () => Promise<void>) => {
    let answer = () => undefined as void;
    const free = new Promise<void>((done) => (answer = done));
    const held = /\/vinci-api\/olf\/(threads|agents\/install)$/;
    await page.route(held, async (route) => (await free, route.fallback()));
    await start();
    await words.click(); // it ends a rename too
    await page.keyboard.type("Too dark, ");
    answer();
    await page.waitForTimeout(400); // the focus moved some frames after the answer
    await page.keyboard.type("or crop it");
    await expect(words).toHaveValue("Too dark, or crop it");
    await words.fill("");
    await page.unroute(held);
  };

  await typed(async () => (await inPanel("thread-rename"), await title.fill("Lamp")));
  await expect(thread.locator(".olf-thread-title")).toHaveText("Lamp"); // the click saved the name
  await typed(() => inPanel("thread-rename")); // no new name: nothing to save
  await typed(async () => (await inActivity(), await title.fill("Lamp light")));
  await expect(row).toContainText("Lamp light");
  // Nothing else is in use: the focus comes back.
  await inActivity();
  await title.press("Enter");
  await expect(row.getByRole("button").first()).toBeFocused();

  await typed(() => inPanel("thread-settle"));
  await expect(page.getByTestId("threads-settled")).toBeVisible();
  await typed(async () => {
    await page.getByTestId("agent-menu").click();
    await page.locator('[data-testid="agent-option"][data-agent="claude_code"]').click();
    await page.getByTestId("agent-install").click();
  });
  await expect(page.getByTestId("agent-chosen")).toHaveText("Claude Code");
  expect(world.errors).toEqual([]);
});

test("the panel: play, step, cite the frame, a point and a box, and send them in this thread", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await team(page, world);
  await openTakes(page, world, id);
  await framed(page);
  await rows(page).nth(1).click();
  await framed(page);
  const time = async () => Number(await page.getByTestId("cut-time").getAttribute("data-time"));
  await page.getByTestId("cut-play").click();
  await expect.poll(time).toBeGreaterThan(0.3);
  await page.getByTestId("cut-play").click();
  const paused = await time();
  await page.getByTestId("player-picture").focus();
  await page.keyboard.press("ArrowRight");
  expect(await time()).toBeGreaterThan(paused);
  // A press on the paused picture pins a point, C cites the frame: both go in the reply to this thread.
  const pic = (await page.locator(".olf-player-pic .olf-cut-layer").last().boundingBox())!;
  await page.mouse.click(pic.x + pic.width * 0.6, pic.y + pic.height * 0.5);
  const composer = page.getByTestId("composer");
  await expect(composer).toContainText("E01 · Shot 03 · v2");
  await page.getByTestId("composer-text").pressSequentially(" is this lantern lit?");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.getByTestId("talk")).toContainText("is this lantern lit?");
  await expect(composer).not.toContainText("Shot 03");
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  await expect.poll(() => readFileSync(path.join(world.dir, "threads", `${id}.yaml`), "utf8")).toContain("is this lantern lit?");
  expect(readFileSync(path.join(world.dir, "threads", `${id}.yaml`), "utf8")).toContain(PATH_);
  // The chip of the sent message goes back to its frame, from another video.
  await rows(page).first().click();
  await expect(page.getByTestId("takes")).toContainText("Shot 01 · v1");
  await page.getByTestId("talk").getByRole("button", { name: /Shot 03/ }).last().click();
  await expect(page.getByTestId("takes")).toContainText("Shot 03 · v2");
  await framed(page);
  await page.screenshot({ path: path.join(shots, "thread_page_cited.png") });
  expect(world.errors).toEqual([]);
});

test("every take approved, in another tab: the panel goes back to the project, and the focus stays on the page", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await team(page, world);
  await openTakes(page, world, id);
  await rows(page).first().focus();
  for (const take of [LAMP, PATH_]) await approve(page, world, take);
  await expect(rows(page)).toHaveCount(1); // the poll of the notes says that the takes changed
  await expect(page.getByTestId("takes-said")).toHaveText("1 unapproved take");
  await expect(page.getByTestId("player-picture")).toBeFocused(); // the row that had the focus is gone
  await approve(page, world, SEA);
  await expect(page.getByTestId("project-episodes")).toBeVisible();
  await expect(count(page)).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".olf-review")))).toBe(true); // the picture that had the focus is gone
  await page.screenshot({ path: path.join(shots, "thread_page_empty.png") });
  // A new take of a shot that it touched waits again: the takes are back.
  await post(page, "/olf/render", { path: world.dir, shot: shotOf(SEA), kind: "video" });
  await expect(count(page)).toHaveAccessibleName("1 unapproved take");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("v3");
  expect(world.errors).toEqual([]);
});

test("a talk about nothing, a talk on one shot, the way back in the panel, a deleted talk, and the old links", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const loose = await note(page, world, "Think about the season");
  const one = await note(page, world, "Warm the lamp", [LAMP]);
  await visit(page, world, "e01");
  // About the whole show: its talk has no word about a place or about takes.
  await page.locator(`[data-row="${loose}"]`).getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${loose}$`));
  await expect(talkOf(page, loose)).toBeVisible();
  await expect(page.getByTestId("crumb-episode")).toHaveCount(0);
  await expect(count(page)).toHaveCount(0);
  const { thread: ofEpisode } = await post(page, "/olf/threads", { path: world.dir, text: "Think about the end", episode: "e01" });
  await visit(page, world, `thread/${ofEpisode}`);
  await expect(page.getByTestId("crumb-episode")).toHaveText("E01"); // the path of a thread names its episode
  await expect(page.getByTestId("composer-text")).toBeVisible();
  await page.screenshot({ path: path.join(shots, "thread_page_no_shot.png") });
  // One shot: the talk opens beside its shot. The arrow goes up in the panel: the shots of its episode, then the project.
  await page.locator(`[data-row="${one}"]`).getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(LAMP)}/${one}$`));
  await expect(talkOf(page, one)).toContainText("Warm the lamp");
  const back = page.getByTestId("direct-back");
  await expect(back).toHaveAccessibleName("Back: Lamp Oil");
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/direct/e01/${one}$`));
  await expect(page.locator(`[data-testid="direct-card"][data-shot="${shotOf(LAMP)}"]`)).toBeFocused();
  await expect(back).toHaveAccessibleName("Back: Lamp Oil");
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${one}$`));
  await expect(page.getByTestId("project-episodes")).toBeVisible();
  // Escape goes the same way from a shot.
  await page.goBack();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(LAMP)}/${one}$`));
  await page.getByTestId("player-picture").focus();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`/direct/e01/${one}$`));
  // The links of before: a thread beside a shot and beside the full cut, also one with no shot.
  for (const link of [`${shotOf(LAMP)}/${one}`, `e01/cut/${one}`, `e01/cut/${loose}`]) {
    await visit(page, world, link);
    await expect(page).toHaveURL(new RegExp(`/direct/${link}$`));
    await expect(talkOf(page, link.split("/").pop()!)).toBeVisible();
  }
  // Deleted from its own menu: the newest other talk takes its place, and the panel stays. Bug fixed before a release: it left an empty page.
  await visit(page, world, `${shotOf(LAMP)}/${one}`);
  const gone = async (thread: string) => {
    await talkOf(page, thread).getByTestId("thread-more").first().click();
    await page.getByTestId("thread-delete").click();
    await page.getByTestId("thread-delete").click(); // it asks once
    await expect(page.getByTestId("shows-notice")).toHaveText("That note was deleted.");
  };
  await gone(one);
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(LAMP)}/${ofEpisode}$`));
  await expect(talkOf(page, ofEpisode)).toContainText("Think about the end");
  // A link to it does the same. With words that were not sent the page stays, and says why.
  await visit(page, world, `thread/${one}`);
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${ofEpisode}$`));
  await page.getByTestId("composer-text").fill("Not sent yet");
  const deleted = await page.request.delete("/vinci-api/olf/threads", { data: { path: world.dir, thread: ofEpisode } });
  expect(deleted.ok(), await deleted.text()).toBe(true);
  await expect(page.getByTestId("thread-gone")).toHaveText("This note was deleted.");
  await expect(page.getByTestId("composer-text")).toHaveValue("Not sent yet");
  await page.screenshot({ path: path.join(shots, "thread_page_deleted.png") });
  // The last one: the field of a new talk.
  await visit(page, world, `thread/${loose}`);
  await gone(loose);
  await expect(page).toHaveURL(/\/direct\/thread\/new$/);
  await expect(page.getByRole("heading", { name: /What do you want to do in/ })).toBeVisible();
  expect(world.errors).toEqual([]);
});

test("a read-only sample: the takes play, and a reply needs a copy", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await note(page, world, "Match the dusk light", [LAMP, PATH_]);
  // A host's sample answers read_only; here the local copy plays one.
  await page.route("**/vinci-api/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await openTakes(page, world, id);
  await framed(page);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId("thread-copy")).toHaveText("Make a copy to reply");
  for (const gone of ["composer", "thread-more"]) await expect(page.getByTestId(gone)).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "thread_page_read_only.png") });
  expect(world.errors).toEqual([]);
});

test("what an agent proposes: Preview goes to the full cut beside the talk, and Back returns", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await note(page, world, "Grade this for evening", [LAMP], true);
  await openTakes(page, world, id);
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId("proposal-preview").click();
  await expect(page).toHaveURL(new RegExp(`/direct/e01/cut/${id}$`));
  await expect(page.getByTestId("grade-panel")).toBeVisible();
  await expect(talkOf(page, id)).toContainText("Grade this for evening");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  await expect(rows(page)).toHaveCount(1);
  expect(world.errors).toEqual([]);
});

test("a new take from this thread that costs nothing starts by itself, and Compare goes to its shot beside the talk", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const old = "e01/s01/sh020/v2";
  const id = await note(page, world, "Let her look back at the sea first", [old], true);
  await visit(page, world, `thread/${id}`);
  await expect(talkOf(page, id)).toBeVisible();
  await expect(page.getByTestId("proposal-state")).toContainText("v3 is ready", { timeout: 60_000 }); // with no press (COREPRODUC-1069)
  await expect(page.getByTestId("proposal-price")).toHaveCount(0);
  await expect(count(page)).toHaveAccessibleName("1 unapproved take");
  await count(page).click();
  await expect(rows(page)).toContainText("Shot 02");
  await page.waitForTimeout(450);
  await page.getByTestId("proposal-compare").click();
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(old)}/${id}$`));
  await expect(page.getByTestId("compare")).toContainText("v3 new"); // the choice survives the new page
  expect(world.errors).toEqual([]);
});

test("an agent moves the panel beside the talk, also a closed one, and opens another talk; Back returns (COREPRODUC-861)", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await team(page, world);
  const alone = await note(page, world, "Is the season too dark?");
  /** `vinci.olf_view`, as an agent calls it. */
  const view = async (args: Record<string, unknown> = {}) => {
    const params = { name: "vinci.olf_view", arguments: { path: world.dir, ...args } };
    const { result } = await post(page, "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params });
    expect(result.isError, result.content[0].text).toBeFalsy();
    return JSON.parse(result.content[0].text);
  };
  await openTakes(page, world, id);
  await framed(page);
  await expect.poll(async () => (await view()).take).toBe(LAMP);
  expect(await view()).toMatchObject({ page: "thread", thread: id });
  await page.waitForTimeout(2100); // the director rests, so the page moves
  expect((await view({ take: PATH_, time: 1, agent: "Claude Code" })).state).toBe("moved");
  await expect(page).toHaveURL(new RegExp(`/direct/${shotOf(PATH_)}/${id}$`));
  await expect.poll(async () => Number(await page.getByTestId("cut-time").getAttribute("data-time"))).toBeCloseTo(1, 1);
  // What it says is in the talk: the head of the panel is free, and so is the menu of the talk.
  const [said, picture, more] = [await page.getByTestId("view-said").boundingBox(), await page.getByTestId("takes").boundingBox(), await talkOf(page, id).getByTestId("thread-more").first().boundingBox()];
  expect(said!.x + said!.width).toBeLessThan(picture!.x);
  expect(said!.y).toBeGreaterThan(more!.y + more!.height);
  await page.screenshot({ path: path.join(shots, "thread_page_moved.png") });
  await page.getByTestId("view-back").click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  await expect(rows(page)).toHaveCount(3);
  // The person closed the panel: it opens for what the agent shows.
  await page.getByTestId("takes-close").click();
  await expect(page.getByTestId("takes")).toHaveCount(0);
  await page.waitForTimeout(2100);
  expect((await view({ shot: shotOf(PATH_), agent: "Claude Code" })).state).toBe("moved");
  await expect(page.getByTestId("player-picture")).toBeVisible();
  await page.getByTestId("view-back").click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  // A second of the full cut. Bug fixed before a release: the film stayed at its start.
  await page.waitForTimeout(2100);
  expect((await view({ episode: "e01", time: 12, agent: "Claude Code" })).state).toBe("moved");
  await expect(page).toHaveURL(new RegExp(`/direct/e01/cut/${id}$`));
  await expect.poll(async () => Number(await page.getByTestId("cut-time").getAttribute("data-time"))).toBeCloseTo(12, 1);
  await page.getByTestId("view-back").click();
  await page.waitForTimeout(2100);
  expect((await view({ thread: alone, agent: "Claude Code" })).state).toBe("moved");
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${alone}$`));
  await expect(page.getByTestId("view-said")).toHaveText("Claude Code opened the note “Is the season too dark?”");
  await page.screenshot({ path: path.join(shots, "thread_page_view.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, "thread_phone_view.png") });
  await page.getByTestId("view-back").click();
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  expect(world.errors).toEqual([]);
});

test("cited sounds: the panel plays a line of its video, an approved line opens its shot page, music opens the full cut (COREPRODUC-867)", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const [lamp, first] = ["e01/s03/sh010", "e01/s01/sh040"]; // two shots with a voice; the video of the first one waits
  const file = path.join(world.dir, "takes", lamp, "v5.yaml");
  writeFileSync(file, readFileSync(file, "utf8").replace("status: approved", "status: draft"));
  const cue = await post(page, "/olf/cue", { path: world.dir, episode: "e01", kind: "music", description: "Slow strings", duration: 4, start: 2, yes: true }); // $0: demo mode
  const { sounds } = await (await page.request.get("/vinci-api/olf/sounds", { params: { path: world.dir, episode: "e01" } })).json();
  const heard = (want: (row: Record<string, any>) => boolean) => {
    const row = sounds.find(want);
    expect(row, JSON.stringify([cue, sounds])).toBeTruthy();
    return { take: row.take, kind: "video", time: row.time + 0.2, until: row.time + 0.24, cut: { episode: "e01", clip: row.clip ?? 1, time: row.from + 0.2 }, sound: { kind: row.kind, ...(row.line ? { line: row.line } : {}) } };
  };
  const again = (row: Record<string, any>) => row.take.startsWith(lamp) && row.line === 2;
  const cites = [heard(again), heard((row) => row.take.startsWith(first)), heard((row) => row.kind === "music")];
  const far = { ...cites[0], take: cites[0].take.replace("e01", "e02"), cut: undefined }; // the same line in the other episode
  const { thread } = await post(page, "/olf/threads", { path: world.dir, parts: ["Listen to these ", ...[1, 2, 3, 4].map((n) => ({ cite: n }))], cites: [...cites, far] });
  await openTakes(page, world, thread);

  // Every sound is there in words, and none of them is a row of its own.
  const chips = page.getByTestId("cite");
  await expect(chips).toHaveCount(4);
  await expect(chips.nth(0)).toHaveText(/^1E01 · Shot 10 · Tomas · 0:0\d\.\d$/);
  await expect(chips.nth(1)).toHaveText(/^2E01 · Shot 04 · Tomas/);
  await expect(chips.nth(2)).toHaveText("3Music · 0:02.2");
  await expect(chips.nth(3)).toHaveText(/^4E02 · Shot 10 · Tomas/);
  const pictures = await rows(page).evaluateAll((all) => all.map((el) => el.getAttribute("data-take")));
  expect(pictures).toContain(`${lamp}/v5`);
  expect(pictures.filter((take) => /\/(a|m)\d+$/.test(take || ""))).toEqual([]);

  // The line plays with its video in the panel, and stops at its end.
  await expect(page.locator(".olf-sound svg").first()).toBeVisible(); // the engine said where each line is
  await chips.nth(0).click();
  await expect(rows(page).and(page.locator('[aria-selected="true"]'))).toHaveAttribute("data-take", `${lamp}/v5`);
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
  await expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play", { timeout: 20_000 });
  expect(Math.abs(Number(await page.getByTestId("cut-time").getAttribute("data-time")) - 4.5)).toBeLessThan(0.1);
  await expect(page.getByTestId("sound-n").first()).toHaveText("1");
  await page.screenshot({ path: path.join(shots, "thread_sounds.png") });

  // A press on a sound of the panel cites it in this thread.
  await page.getByRole("button", { name: /^Mira, What if it goes out/ }).press("Enter");
  await expect(page.getByTestId("composer-cite")).toHaveText(/E01 · Shot 10 · Mira · 0:0\d/);
  await page.getByTestId("composer-text").fill("[5] Slower");
  await page.getByTestId("composer-send").click();
  await expect(chips).toHaveCount(5);
  await expect(chips.nth(4)).toHaveText(/^5E01 · Shot 10 · Mira/);

  // What the panel does not have opens on its own page, with this thread.
  for (const [n, place] of [[1, first], [2, "e01/cut"], [3, "e02/s03/sh010"]] as const) {
    await chips.nth(n).click();
    await expect(page).toHaveURL(new RegExp(`/direct/${place}/${thread}$`));
    await expect(page.locator(".olf-sound svg").first()).toBeVisible();
    await expect(chips.nth(n)).toHaveAttribute("aria-disabled", "false");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/direct/thread/${thread}$`));
    await expect(talkOf(page, thread)).toBeVisible();
  }
  expect(world.errors).toEqual([]);
});

test("closed stays closed, and a narrow desktop with Activity open has the drawer", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await boot(page);
  const id = await team(page, world);
  await page.addInitScript(() => localStorage.setItem("vinci-theme", "graphite"));
  await openTakes(page, world, id);
  await framed(page);
  await page.screenshot({ path: path.join(shots, "thread_page_dark.png") });
  await page.getByTestId("takes-close").click();
  await expect(page.getByTestId("takes")).toHaveCount(0);
  await expect(page.getByTestId("panel-open")).toBeFocused();
  await expect(count(page)).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(count(page)).toHaveAccessibleName("3 unapproved takes");
  await expect(page.getByTestId("takes")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "thread_page_closed.png") });
  await page.getByTestId("panel-open").click(); // the project
  await expect(page.getByTestId("project-episodes")).toBeVisible();
  await count(page).click();
  await framed(page);
  await page.setViewportSize({ width: 1024, height: 700 });
  await expect(page.getByTestId("activity")).toBeVisible();
  await expect(page.getByTestId("thread-page")).toHaveAttribute("data-narrow", "true");
  await expect(page.getByTestId("takes")).toHaveCount(0); // a drawer starts closed
  await expect(toggle(page)).toHaveCount(0); // the project has its place behind its name in the top bar
  await count(page).click();
  await framed(page);
  expect(await wide(page)).toBeLessThanOrEqual(0);
  await page.waitForTimeout(300); // the drawer has come in
  await page.screenshot({ path: path.join(shots, "thread_page_narrow.png") });
  await page.keyboard.press("Escape"); // the drawer first, then the page
  await expect(page.getByTestId("takes")).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/direct/thread/${id}$`));
  expect(world.errors).toEqual([]);
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a talk shows only what it made: its takes come with one press, the project is behind its name in the top bar, and a citation waits in the composer", async ({ page }) => {
    test.setTimeout(180_000);
    const world = await boot(page);
    const id = await team(page, world);
    await visit(page, world, `thread/${id}`);
    const project = page.getByTestId("crumb-show");
    await expect(project).toHaveText("Lamp Oil");
    await expect(toggle(page)).toHaveCount(0); // the same project in each talk says nothing about this one
    await expect(page.getByTestId("takes")).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(0); // nothing loads before the drawer opens
    for (const button of [project, count(page)]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect.poll(async () => (await page.locator(".olf-talk").boundingBox())!.height, { timeout: 30_000 }).toBeGreaterThanOrEqual(715); // of 844, when the agents are done
    expect(await wide(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(shots, "thread_phone.png") });
    await project.tap();
    await expect(page.getByTestId("grid-card")).toHaveCount(2); // the episodes
    await expect(page).not.toHaveURL(/thread/);
    await page.screenshot({ path: path.join(shots, "thread_phone_project.png") });
    await expect(page.getByTestId("activity")).toHaveCount(0); // it would cover the project
    await page.goBack();
    await expect(talkOf(page, id)).toBeVisible();
    await page.setViewportSize({ width: 320, height: 700 }); // no room for the name: its picture
    await expect(project.locator("span")).toBeHidden();
    expect((await project.boundingBox())!.width).toBeGreaterThanOrEqual(43.5);
    expect(await wide(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(shots, "thread_phone_320.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await count(page).tap();
    await framed(page);
    await expect(rows(page)).toHaveCount(3);
    await expect(page.getByTestId("direct-back")).toHaveCount(0); // there is no project under them
    // Bug fixed (one day, each time, seen by the owner, COREPRODUC-1117): the dark layer was taller than the page, which scrolled.
    expect(await page.evaluate(() => [...document.querySelectorAll("html, body, body *")].filter((el) => el.contains(document.querySelector(".olf-thread-page")) && /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight).map((el) => el.className))).toEqual([]);
    for (const name of ["takes-open-shot", "takes-close", "takes-row"]) {
      const box = (await page.getByTestId(name).first().boundingBox())!;
      expect(Math.min(box.height, box.width), name).toBeGreaterThanOrEqual(43.5);
    }
    await citeFrom(page, "cite-frame", true);
    await expect(page.getByTestId("takes-write")).toHaveText("Write your note · 1 citation");
    await expect(page.getByTestId("takes-write")).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: path.join(shots, "thread_phone_drawer.png") });
    await page.getByTestId("takes-write").tap();
    await expect(page.getByTestId("takes")).toHaveCount(0);
    await expect(page.getByTestId("composer-text")).toBeFocused();
    await expect(page.getByTestId("composer")).toContainText("E01 · Shot 01 · v1");
    await page.screenshot({ path: path.join(shots, "thread_phone_cited.png") });
    for (const take of [LAMP, PATH_, SEA]) await approve(page, world, take);
    await expect(count(page)).toHaveCount(0);
    await expect(project).toBeVisible();
    await page.screenshot({ path: path.join(shots, "thread_phone_empty.png") });
    expect(world.errors).toEqual([]);
  });
});
