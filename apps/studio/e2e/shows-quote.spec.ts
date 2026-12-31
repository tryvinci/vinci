import { type Page, expect, test } from "@playwright/test";
import path from "node:path";
import { boot, post, say, threads } from "./planned-show";

/**
 * Quotes of an agent's words in a note (COREPRODUC-1089): select words, press Quote, write a comment or not. What the agent
 * reads is in tests/test_olf_quote.py. The fake agent answers; no paid model runs.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";
const WORDS = "The **oil can** is too large in Shot 02.\n\n- Shall I draw it again?\n- Is the coat right?\n\nI would keep the rest. Is the coat right?";

/** Where the words `text` of the message `at` (from the end) are on the screen: the left of the first letter and the right of the last one. */
const place = (page: Page, text: string, last = false) =>
  page.evaluate(
    ([text, last]) => {
      const roots = [...document.querySelectorAll(".olf-talk [data-words]")];
      const walk = document.createTreeWalker(roots[roots.length - 1], NodeFilter.SHOW_TEXT);
      const found: DOMRect[] = [];
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const at = node.textContent!.indexOf(text as string);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + (text as string).length);
        found.push(range.getBoundingClientRect());
      }
      const { left, right, top, height } = last ? found[found.length - 1] : found[0];
      return { left, right, y: top + height / 2 };
    },
    [text, last] as const,
  );

/** Select from the first letter of `from` to the last one of `to` with the mouse. */
async function select(page: Page, from: string, to = from, last = false) {
  const [a, b] = [await place(page, from, last), await place(page, to, last)];
  await page.mouse.move(a.left + 1, a.y);
  await page.mouse.down();
  await page.mouse.move((a.left + b.right) / 2, (a.y + b.y) / 2, { steps: 3 });
  await page.mouse.move(b.right, b.y, { steps: 3 });
  await expect(page.getByTestId("quote")).toHaveCount(0); // not before the mouse is up
  await page.mouse.up();
}

/** The words that the page marks, and "" for none. */
const marked = (page: Page) => page.evaluate(() => [...(CSS.highlights.get("olf-quote") || [])].map(String).join());

test("quote words of the agent, with comments, and go back to them", async ({ page }) => {
  const world = await boot(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const [quote, box, comment, field] = ["quote", "quote-box", "quote-comment", "composer-text"].map((id) => page.getByTestId(id));
  const rows = page.getByTestId("composer-quote");
  const talk = page.getByTestId("thread-message");
  say(world, "interim: false", WORDS);
  await expect(talk.last()).toContainText("Shall I draw it again?");
  // The button comes below the selected words, and Enter adds the quote with its comment.
  await select(page, "Shall I draw it again?");
  await expect(quote).toBeVisible();
  const [button, words] = [(await quote.boundingBox())!, await place(page, "Shall I draw it again?")];
  expect(button.y).toBeGreaterThan(words.y);
  expect(button.y - words.y).toBeLessThan(30);
  await page.screenshot({ path: path.join(shots, "quote_1_button.png") });
  await quote.click();
  await expect(comment).toBeFocused();
  expect(await marked(page)).toBe("Shall I draw it again?");
  await comment.fill("Yes, smaller");
  await page.screenshot({ path: path.join(shots, "quote_2_comment.png") });
  await comment.press("Enter");
  await expect(box).toHaveCount(0);
  await expect(field).toBeFocused();
  expect(await marked(page)).toBe("");
  await expect(rows).toHaveText(["Shall I draw it again?Yes, smaller×"]);
  // The second one of two equal places, with no comment, from the middle of the bold words to another block.
  await select(page, "Is the coat right?", undefined, true);
  await quote.click();
  await page.getByTestId("quote-add").click();
  await select(page, "oil can", "Shall I draw it again?");
  await page.keyboard.press("Tab"); // the button takes the focus from the keyboard
  await expect(quote).toBeFocused();
  await page.keyboard.press("Enter");
  await page.mouse.click(700, 60); // a press beside the box keeps the quote
  await expect(rows).toHaveCount(3);
  // The pen writes a comment later, × takes a quote away, and Escape asks before words get lost.
  await page.getByTestId("composer-quote-edit").nth(1).click();
  await comment.fill("Too dark");
  await comment.press("Escape");
  await expect(page.getByTestId("quote-stay")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(comment).toBeFocused();
  await comment.press("Enter");
  await page.getByTestId("composer-quote-remove").nth(2).click();
  await expect(rows).toHaveText(["Shall I draw it again?Yes, smaller×", "Is the coat right?Too dark×"]);
  // The draft stays over a reload.
  await page.reload();
  await expect(rows).toHaveCount(2);
  await field.fill("And make a new take of Shot 02.");
  await page.screenshot({ path: path.join(shots, "quote_3_draft.png") });
  await page.getByTestId("composer-send").click();
  await expect(rows).toHaveCount(0);
  const note = talk.filter({ hasText: "And make a new take" }).first();
  await expect(note.getByTestId("quoted")).toHaveText(["Shall I draw it again?", "Is the coat right?"]);
  await expect(note).toContainText("Too dark");
  const kept = (await threads(page, world)).threads[0].messages.find((row: { quotes?: unknown }) => row.quotes);
  expect(kept.quotes.map(({ by, text, comment }: Record<string, string>) => [by, text, comment])).toEqual([["Cursor Agent", "Shall I draw it again?", "Yes, smaller"], ["Cursor Agent", "Is the coat right?", "Too dark"]]);
  await expect(page.getByTestId("agent-turn")).toHaveCount(0);
  await page.screenshot({ path: path.join(shots, "quote_4_sent.png") });
  // A press on a sent quote marks its own place: the last of the two equal ones.
  await note.getByTestId("quoted").nth(1).click();
  await expect.poll(() => marked(page)).toBe("Is the coat right?");
  expect(await page.evaluate(() => [...CSS.highlights.get("olf-quote")!].map((range) => (range as Range).startContainer.textContent))).toEqual(["I would keep the rest. Is the coat right?"]);
  await page.screenshot({ path: path.join(shots, "quote_5_back.png") });
  // An edit has the quotes again.
  await note.getByTestId("message-more").click();
  await page.getByTestId("message-edit").click();
  await expect(rows).toHaveCount(2);
  await page.getByTestId("composer-stop").click();
  await expect(rows).toHaveCount(0);
  expect(world.errors).toEqual([]);
});

test("what cannot be quoted, and Send from the comment box, 390 px", async ({ page }) => {
  const world = await boot(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const quote = page.getByTestId("quote");
  const talk = page.getByTestId("thread-message");
  say(world, "interim: false", WORDS);
  await expect(talk.last()).toContainText("Shall I draw it again?");
  // The words of the director, and words of two messages.
  await talk.first().locator(".olf-message-text").click({ clickCount: 3 });
  await page.waitForTimeout(300);
  await expect(quote).toHaveCount(0);
  await page.evaluate(() => {
    const [first, , last] = document.querySelectorAll(".olf-talk .olf-message-text");
    window.getSelection()!.setBaseAndExtent(first, 0, last || first.parentElement!.nextElementSibling!, 1);
  });
  await page.waitForTimeout(300);
  await expect(quote).toHaveCount(0);
  // A triple click takes a whole line, and Ctrl Enter sends the note with nothing but the quote.
  const line = await place(page, "Shall I draw it again?");
  await page.mouse.click(line.left + 20, line.y, { clickCount: 3 });
  await quote.click();
  await page.getByTestId("quote-comment").fill("Yes");
  await page.screenshot({ path: path.join(shots, "quote_6_phone.png") });
  const box = (await page.getByTestId("quote-box").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.getByTestId("quote-comment").press("ControlOrMeta+Enter");
  await expect(page.getByTestId("composer-quote")).toHaveCount(0);
  const note = talk.filter({ has: page.getByTestId("quoted") });
  await expect(note).toHaveCount(1);
  await expect(note.getByTestId("quoted")).toHaveText("Shall I draw it again?");
  await expect(page.getByTestId("agent-turn")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.screenshot({ path: path.join(shots, "quote_7_phone_sent.png") });
  expect(world.errors).toEqual([]);
});

test("words in a fold, and a page with several threads", async ({ page }) => {
  const world = await boot(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = page.getByTestId("composer-quote");
  const talk = page.getByTestId("thread-message");
  // Its words while helpers work fold when it says something newer. The quote opens the fold again.
  say(world, "interim: true", WORDS);
  await expect(talk.last()).toContainText("Shall I draw it again?");
  await select(page, "Shall I draw it again?");
  await page.getByTestId("quote").click();
  await page.getByTestId("quote-add").click();
  say(world, "interim: false", "All is ready.");
  await expect(page.getByTestId("work-fold")).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("The oil can is too large")).toHaveCount(0);
  await page.getByTestId("composer-quote-go").click();
  await expect(page.getByTestId("work-fold")).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => marked(page)).toBe("Shall I draw it again?");
  // The page of a shot, with no talk beside it: the note answers the thread that has the words.
  const ids: string[] = [];
  for (const text of ["The coat", "The lamp"]) {
    const { thread } = await post(page, "/olf/threads", { path: world.dir, shot: "e01/s01/sh010", text });
    say({ dir: world.dir, thread }, "interim: false", `${text} is too dark.`);
    ids.push(thread);
  }
  await page.goto(`/#shows${world.at.replace("thread/", "e01/s01/sh010")}`);
  await expect(page.getByTestId("thread")).toHaveCount(2);
  for (const id of ids) {
    const thread = page.locator(`[data-testid="thread"][data-thread="${id}"]`);
    if (!(await thread.getAttribute("data-open"))) await thread.getByTestId("thread-row").click();
  }
  await expect(rows).toHaveCount(0); // its own draft
  const line = page.locator(`[data-thread="${ids[0]}"] [data-words]`);
  await line.click({ clickCount: 3 });
  await page.getByTestId("quote").click();
  await page.getByTestId("quote-comment").fill("Lighter");
  await page.getByTestId("quote-add").click();
  await expect(page.getByTestId("composer")).toContainText("Reply to The coat");
  await expect(rows).toHaveText(["The coat is too dark.Lighter×"]);
  await page.screenshot({ path: path.join(shots, "quote_8_shot.png") });
  await page.getByTestId("composer-send").click();
  await expect(page.locator(`[data-thread="${ids[0]}"] [data-testid="quoted"]`)).toHaveText("The coat is too dark.");
  expect(world.errors).toEqual([]);
});

test("new messages do not pull the talk away from the words of a quote", async ({ page }) => {
  const world = await boot(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  say(world, "interim: false", WORDS);
  await expect(page.getByTestId("thread-message").last()).toContainText("Shall I draw it again?");
  await select(page, "Shall I draw it again?");
  await page.getByTestId("quote").click();
  await page.getByTestId("quote-add").click();
  /** The page reads the talk now, not at its next look. */
  const read = async () => {
    const answer = page.waitForResponse((res) => res.url().includes("/olf/threads?"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await answer;
  };
  const words = page.locator(".olf-talk [data-words]").getByText("Shall I draw it again?");
  const more = (from: number) => { for (let n = from; n < from + 9; n += 1) say(world, "interim: false", `Note ${n}.\n\nThe light is the same as before.`); };
  // The talk fits on the screen, so nothing scrolls. Then it gets long.
  await page.getByTestId("composer-quote-go").click();
  more(1);
  await read();
  await expect(page.getByText("Note 9.")).toBeAttached();
  await page.waitForTimeout(300);
  await expect(words).toBeInViewport();
  await expect(page.getByText("Note 9.")).not.toBeInViewport();
  // The person goes back to the end, and the talk follows it again.
  await expect.poll(() => marked(page)).toBe("");
  await page.getByTestId("talk").evaluate((talk) => talk.scrollTo({ top: talk.scrollHeight }));
  await page.waitForTimeout(100);
  more(10);
  await read();
  await expect(page.getByText("Note 18.")).toBeInViewport();
  expect(world.errors).toEqual([]);
});

test.describe("a finger", () => {
  test.use({ viewport: { width: 390, height: 700 }, hasTouch: true });
  test("the round handle of a phone does not cover Quote", async ({ page }) => {
    // Bug fixed before release (each time on a phone, seen by the owner in their own picture).
    const world = await boot(page);
    say(world, "interim: false", WORDS);
    await expect(page.getByTestId("thread-message").last()).toContainText("Shall I draw it again?");
    const words = await page.evaluate(() => {
      const all = document.querySelectorAll(".olf-talk [data-words]");
      const line = all[all.length - 1].querySelector("li")!;
      window.getSelection()!.selectAllChildren(line);
      return line.getBoundingClientRect().bottom;
    });
    const button = page.getByTestId("quote");
    await expect(button).toBeInViewport({ ratio: 1 });
    expect((await button.boundingBox())!.y - words).toBeGreaterThanOrEqual(24);
    await button.tap();
    await expect(page.getByTestId("quote-box")).toContainText("Shall I draw it again?");
    expect(world.errors).toEqual([]);
  });
});
