import { type Page, expect, test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API, ask, lampOil, shots } from "./lamp-oil";
import { closeViewer, openViewer } from "./cite";

/**
 * Dictate a review note (COREPRODUC-851): hold Space on the viewer or the microphone button, or press the
 * button to start and stop. The page gets a fake `SpeechRecognition`, so no microphone and no speech service
 * is used: the test says the words (`say`) and how the browser ends (`fail`, `end`).
 */

const [S1, S2, S7] = ["e01/s01/sh010", "e01/s01/sh020", "e01/s01/sh070"];
type Ear = { starts: number; live: number; lang: string; slow: boolean; say: (words: string[], more?: string) => void; fail: (error: string) => void; end: () => void };
type Page2 = Window & { ear: Ear };

/** The fake of the browser. `more`: the words that the browser adds only after `stop`. */
async function fake(page: Page, choice: string | null = "1") {
  await page.addInitScript((kept) => {
    if (kept !== null && !sessionStorage.getItem("voice-set")) localStorage.setItem("vinci-shows-voice", kept);
    sessionStorage.setItem("voice-set", "1");
    let now: any = null;
    let late = "";
    const ear: any = ((window as any).ear = { starts: 0, live: 0, lang: "", slow: false });
    const over = (engine: any, error = "") => {
      if (engine.over) return;
      engine.over = true;
      if (engine.on) ear.live -= 1;
      if (error) engine.onerror?.({ error });
      engine.onend?.();
    };
    class FakeRecognition {
      start() {
        now = this;
        late = "";
        ear.starts += 1;
        ear.lang = (this as any).lang;
        if (!ear.slow) setTimeout(() => ear.open(), 10);
      }
      stop() {
        const engine = this as any;
        setTimeout(() => {
          if (late && !engine.over) engine.onresult?.({ results: [[{ transcript: late }]] });
          over(engine);
        }, 40);
      }
      abort() {
        setTimeout(() => over(this, "aborted"), 0);
      }
    }
    ear.open = () => {
      if (now.over || now.on) return;
      now.on = true;
      ear.live += 1;
      now.onstart?.();
    };
    ear.say = (words: string[], more = "") => {
      late = more;
      now.onresult?.({ results: words.map((transcript) => [{ transcript }]) });
    };
    ear.fail = (error: string) => over(now, error);
    ear.end = () => over(now);
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: FakeRecognition });
    Object.defineProperty(window, "webkitSpeechRecognition", { configurable: true, value: FakeRecognition });
  }, choice);
}

const field = (page: Page) => page.getByTestId("composer-text");
const mic = (page: Page) => page.getByTestId("composer-mic");
const line = (page: Page) => page.getByTestId("voice-line");
const said = (page: Page) => page.getByTestId("voice-said");
const picture = (page: Page) => page.getByTestId("player-picture");
const cites = (page: Page) => page.getByTestId("composer-cite");
const say = (page: Page, words: string | string[], more = "") => page.evaluate(([all, rest]) => (window as unknown as Page2).ear.say(all as string[], rest as string), [[words].flat(), more] as const);
const ear = (page: Page) => page.evaluate(() => ({ starts: (window as unknown as Page2).ear.starts, live: (window as unknown as Page2).ear.live }));
const fail = (page: Page, error: string) => page.evaluate((code) => (window as unknown as Page2).ear.fail(code), error);
const listening = (page: Page) => expect(line(page)).toHaveAttribute("data-state", "listens");
const caret = (page: Page) => field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
const playing = (page: Page) => expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Pause");
const paused = (page: Page) => expect(page.getByTestId("cut-play")).toHaveAttribute("aria-label", "Play");
const playhead = async (page: Page) => Number(await page.getByTestId("cut-time").getAttribute("data-time"));
const notes = async (page: Page, dir: string): Promise<any[]> => (await (await page.request.get(`${API}/threads`, { params: { path: dir } })).json()).threads;
const framed = async (page: Page) => {
  await openViewer(page);
  await expect.poll(() => page.locator(".olf-player-pic video").evaluateAll((all) => all.some((el) => (el as HTMLVideoElement).readyState >= 2 && !(el as HTMLVideoElement).seeking))).toBe(true);
};

/** The microphone is off, and looks so (its color fades). */
async function off(page: Page) {
  await expect(mic(page)).toHaveAttribute("aria-pressed", "false");
  await page.mouse.move(5, 5); // a hovered button has the same color
  const colors = () => page.evaluate(() => ["mic", "clip"].map((id) => getComputedStyle(document.querySelector(`[data-testid="composer-${id}"]`)!).color));
  await expect.poll(async () => new Set(await colors()).size).toBe(1);
}

/** A Lamp Oil copy at one page of the director view, with the fake in it; `logs`: what the page wrote to the console. */
async function open(page: Page, { choice = "1" as string | null, at = S1 } = {}) {
  const logs: string[] = [];
  page.on("console", (msg) => logs.push(msg.text()));
  await fake(page, choice);
  const show = await lampOil(page);
  await page.goto(`/#shows/${show.slug}/direct/${at}`);
  await expect(field(page)).toBeVisible();
  await framed(page);
  await closeViewer(page); // a phone: the conversation is under the drawer
  return { ...show, logs };
}

test("Space: a tap plays and pauses, a hold dictates and never plays the film (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, errors, logs } = await open(page);
  await expect(page.getByTestId("cite-hint")).toContainText("Hold Space on the picture to dictate.");
  await picture(page).focus();

  // Taps: play when the key comes up, pause when it goes down.
  await page.keyboard.press("Space");
  await playing(page);
  await page.keyboard.down("Space");
  await paused(page);
  await page.keyboard.up("Space");
  await page.waitForTimeout(450);
  await paused(page);
  expect((await ear(page)).starts).toBe(0);

  // A hold while it stands still: the film does not move.
  const start = await playhead(page);
  await page.keyboard.down("Space");
  await page.waitForTimeout(150);
  await paused(page);
  await expect(line(page)).toHaveCount(0);
  await page.keyboard.down("Space"); // the key repeats
  await listening(page);
  await expect(line(page)).toContainText("Release to stop · Esc cancels");
  await expect(page.getByTestId("voice-cite")).toHaveText(/^v\d+ · 0:0/);
  await expect(page.getByTestId("voice-status")).toHaveText("Listening");
  await expect(mic(page)).toHaveAttribute("aria-pressed", "true");
  await say(page, ["make this lamp", " a little"]);
  await expect(page.getByTestId("voice-words")).toHaveText("make this lamp a little");
  await expect(field(page)).toHaveValue(""); // the words are in the note after the release
  await page.screenshot({ path: path.join(shots, "voice_hold.png") });
  await say(page, ["make this lamp", " a little"], "make this lamp a little warmer");
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("[1] make this lamp a little warmer");
  await expect(field(page)).toBeFocused();
  expect(await caret(page)).toEqual([34, 34]);
  await expect(cites(page)).toHaveCount(1);
  await expect(line(page)).toHaveCount(0);
  await expect(page.getByTestId("voice-status")).toHaveText("");
  await expect(said(page)).toHaveText("");
  expect(await playhead(page)).toBe(start);
  await paused(page);
  await off(page);
  await page.screenshot({ path: path.join(shots, "voice_words.png") });

  // Space in the field is a space, also when it is held; the browser's Undo takes the dictated words back.
  await page.keyboard.press("Space");
  await expect(field(page)).toHaveValue("[1] make this lamp a little warmer ");
  await page.keyboard.down("Space");
  await page.waitForTimeout(500);
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("[1] make this lamp a little warmer  ");
  expect((await ear(page)).starts).toBe(1);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page)).not.toHaveValue(/ {2}$/);

  // A hold while it plays: it pauses, and stays paused. The draft has a citation, so it gets no second one.
  await picture(page).focus();
  await page.keyboard.press("Space");
  await playing(page);
  await page.waitForTimeout(300);
  await page.keyboard.down("Space");
  await paused(page);
  await listening(page);
  await expect(page.getByTestId("voice-cite")).toHaveCount(0);
  await say(page, "and slower");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue(/warmer *and slower$/);
  await expect(cites(page)).toHaveCount(1);
  await page.waitForTimeout(300);
  await paused(page);

  // A note that is nearly full: the words that fit are there, and the note says so.
  await field(page).fill("x".repeat(3990));
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await say(page, "never seen words");
  await page.keyboard.up("Space");
  await expect(page.getByTestId("composer-error")).toHaveText("A note has at most 4000 characters: the end of your words is not in it.");
  expect((await field(page).inputValue()).slice(3990)).toBe(" never see");

  // Nothing was sent, and the log has no words of the note.
  expect(await notes(page, dir)).toHaveLength(0);
  expect((await ear(page)).live).toBe(0);
  expect(logs.filter((text) => text.includes("dictation"))).toHaveLength(6);
  expect(logs.join("\n")).not.toMatch(/warmer|slower|lamp a|never/);
  expect(errors).toEqual([]);
});

test("Escape, a click into the middle of a text with chips, and hands-free with the keyboard (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, errors } = await open(page);
  // Escape: the note is as before, and the page stays. The key is still down: it plays nothing.
  await field(page).fill("Keep the coat");
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await say(page, "this is wrong");
  await page.keyboard.press("Escape");
  await expect(line(page)).toHaveCount(0);
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("Keep the coat");
  await expect(cites(page)).toHaveCount(0);
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", S1);
  await paused(page);
  await expect(picture(page)).toBeFocused();
  await expect.poll(async () => (await ear(page)).live).toBe(0);
  await page.keyboard.press("Escape"); // the next one is the page's own
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", "grid");
  await page.locator(`[data-testid="direct-card"][data-shot="${S1}"]`).click();
  await expect(field(page)).toHaveValue("Keep the coat");

  // The middle of a text with chips, hands-free from the keyboard: the button starts and stops.
  await framed(page);
  await picture(page).press("c");
  await expect(field(page)).toHaveValue("Keep the coat [1] ");
  await field(page).press("End");
  await page.keyboard.type("dark.");
  await field(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 8)); // after "the"
  await mic(page).focus();
  await expect(mic(page)).toHaveAccessibleName("Dictate");
  await page.keyboard.press("Enter");
  await listening(page);
  await expect(line(page)).toContainText("Press again to stop · Esc cancels");
  await expect(mic(page)).toBeFocused();
  await say(page, "long");
  await page.keyboard.press("Space");
  await expect(field(page)).toHaveValue("Keep the long coat [1] dark.");
  expect(await caret(page)).toEqual([13, 13]);
  await expect(field(page)).toBeFocused();
  await expect(cites(page)).toHaveCount(1);
  await expect(page.getByTestId("composer-chips").locator(".olf-chip-token")).toHaveText(["[1]"]);

  // Typing goes on while it listens. Before a full stop there is no space.
  await mic(page).focus();
  await page.keyboard.press("Space");
  await listening(page);
  await field(page).focus();
  await page.keyboard.press("End");
  await page.keyboard.type(" And");
  await say(page, "wet");
  await page.keyboard.type(" the hat.");
  await page.keyboard.press("ArrowLeft");
  await page.getByTestId("composer-send").click(); // Send ends it first: the director reads the words
  await expect(field(page)).toHaveValue("Keep the long coat [1] dark. And the hat wet.");
  await page.waitForTimeout(300);
  expect(await notes(page, dir)).toHaveLength(0);

  // Escape in the field while it listens: only the dictation ends, the typed words stay.
  await mic(page).click();
  await listening(page);
  await field(page).focus();
  await page.keyboard.press("Escape");
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("Keep the long coat [1] dark. And the hat wet.");

  // Send sends.
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message")).toHaveCount(1);
  expect((await notes(page, dir))[0].messages[0].parts[0]).toBe("Keep the long coat ");
  expect(errors).toEqual([]);
});

test("the microphone button: hold and release, a short press, a second press, and the suggestion line (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await open(page);
  const box = (await mic(page).boundingBox())!;
  const middle = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.move(...middle);
  await page.mouse.down();
  await listening(page);
  await page.waitForTimeout(400);
  const now = (await mic(page).boundingBox())!; // the button stays under the pointer (a pressed one is a little smaller)
  expect(now.x + now.width / 2).toBeCloseTo(middle[0], 0);
  expect(now.y + now.height / 2).toBeCloseTo(middle[1], 0);
  await say(page, "hold it longer");
  await page.mouse.move(middle[0] - 200, middle[1] - 120); // a release outside the button counts too
  await page.mouse.up();
  await expect(field(page)).toHaveValue("[1] hold it longer");
  await expect(field(page)).toBeFocused();

  // A short press: hands-free. The second press ends it, and a hold of Space does too.
  await mic(page).click();
  await listening(page);
  await page.waitForTimeout(500);
  await expect(line(page)).toContainText("Press again to stop");
  await say(page, "please");
  await page.screenshot({ path: path.join(shots, "voice_free.png") });
  await mic(page).click();
  await expect(field(page)).toHaveValue("[1] hold it longer please");
  await mic(page).click();
  await listening(page);
  await picture(page).focus();
  await page.keyboard.down("Space");
  await expect(line(page)).toHaveCount(0);
  await page.waitForTimeout(450);
  await page.keyboard.up("Space");
  await expect(said(page)).toHaveText("No words were heard. Try again, or type your note.");
  expect(await ear(page)).toEqual({ starts: 3, live: 0 });
  await paused(page);
  await off(page);
  await page.screenshot({ path: path.join(shots, "voice_nothing.png") });
  await field(page).press("x"); // the message goes when the director types
  await expect(said(page)).toHaveText("");

  // A film that starts ends it: the microphone would hear the film.
  await mic(page).click();
  await listening(page);
  await say(page, "good");
  await page.getByTestId("cut-play").click();
  await expect(field(page)).toHaveValue(/good/);
  await expect(line(page)).toHaveCount(0);
  await playing(page);
  await page.getByTestId("cut-play").click();

  // × cancels.
  const before = await field(page).inputValue();
  await mic(page).click();
  await listening(page);
  await say(page, "no");
  await page.getByRole("button", { name: "Cancel the dictation" }).click();
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue(before);
  await expect(mic(page)).toBeFocused();
  expect(errors).toEqual([]);
});

test("a suggested note, a reply and an edit (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, errors } = await open(page);
  const thread = await ask(page, dir, `${S1}/v1`, "Is she cold?");
  await page.route("**/vinci-api/olf/threads?*", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (body.threads[0]) body.threads[0].next = { after: "m-1", text: "Yes, warm the lamp." };
    await route.fulfill({ response: res, json: body });
  });
  await page.locator(`[data-thread="${thread}"]`).getByTestId("thread-reply").click();
  await expect(field(page)).toHaveAttribute("placeholder", "Yes, warm the lamp.");
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await expect(field(page)).toHaveAttribute("placeholder", "Yes, warm the lamp."); // nothing moves
  await page.keyboard.press("Escape"); // the dictation, not the suggestion
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveAttribute("placeholder", "Yes, warm the lamp.");
  await expect(page.getByTestId("next-use")).toBeVisible();
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await say(page, "no, colder");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("[2] no, colder"); // the thread's next number
  await expect(page.getByTestId("next-use")).toHaveCount(0);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("thread-message")).toHaveCount(2);

  // An edit keeps its own citations: a dictation adds none.
  await page.getByTestId("message-more").first().click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(page.getByTestId("composer-editing")).toBeVisible();
  for (const chip of await page.getByTestId("composer-remove").all()) await chip.click();
  await expect(cites(page)).toHaveCount(0);
  await field(page).press("End");
  await mic(page).click();
  await listening(page);
  await expect(page.getByTestId("voice-cite")).toHaveCount(0);
  await say(page, "or is it the light");
  await mic(page).click();
  await expect(field(page)).toHaveValue(/or is it the light$/);
  await expect(cites(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("an open range is what the director says (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = await open(page, { at: "e01/cut" });
  await picture(page).press("r");
  await expect(page.getByTestId("range-start")).toBeFocused();
  // Escape ends only the dictation: the range stays open.
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await expect(page.getByTestId("voice-cite")).toHaveText(/–/);
  await page.keyboard.press("Escape");
  await page.keyboard.up("Space");
  await expect(page.getByTestId("range-start")).toBeVisible();
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await say(page, "cut this");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("[1] cut this");
  await expect(cites(page)).toContainText("–");
  await expect(page.getByTestId("range-start")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("each other end: blur, a hidden tab, errors, a pause, a slow start, another page (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(180_000);
  const { errors } = await open(page);
  const hold = async () => {
    await picture(page).focus();
    await page.keyboard.down("Space");
    await listening(page);
  };
  // The window goes away during a hold: the key up never comes. The words stay, and the next Space is a new press.
  await hold();
  await say(page, "one");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(field(page)).toHaveValue("[1] one");
  await expect.poll(async () => (await ear(page)).live).toBe(0);
  await page.keyboard.up("Space");
  await paused(page);
  // Before it is a hold, too: nothing plays and nothing listens.
  await picture(page).focus();
  await page.keyboard.down("Space");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(450);
  await page.keyboard.up("Space");
  await paused(page);
  expect((await ear(page)).starts).toBe(1);

  // A hidden tab ends hands-free too.
  await mic(page).click();
  await listening(page);
  await say(page, "two");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(field(page)).toHaveValue("[1] one two");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  // The browser's errors, each in plain words; the note stays, and typing goes on.
  for (const [code, words] of [
    ["not-allowed", "The microphone is blocked. Allow it for this page in your browser, or type your note."],
    ["service-not-allowed", "Your browser does not allow dictation here. Check its dictation setting, or type your note."],
    ["audio-capture", "No microphone was found. Connect one, or type your note."],
    ["network", "Your browser's speech service did not answer. Check your connection, or type your note."],
    ["no-speech", "No words were heard. Try again, or type your note."],
  ]) {
    await hold();
    await fail(page, code);
    await expect(said(page)).toHaveText(words);
    await expect(said(page)).toHaveAttribute("role", "alert");
    await page.keyboard.down("Space"); // still down: it repeats, and types and plays nothing
    await page.keyboard.up("Space");
    await expect(field(page)).toHaveValue("[1] one two");
    await off(page);
    if (code === "not-allowed") await page.screenshot({ path: path.join(shots, "voice_denied.png") });
  }
  await paused(page);
  await field(page).press("End");
  await page.keyboard.type("!");
  await expect(said(page)).toHaveText("");
  await field(page).press("Backspace");

  // An error after some words: they are in the note, and the line says that it ended.
  await hold();
  await say(page, "three");
  await fail(page, "network");
  await expect(field(page)).toHaveValue("[1] one two three");
  await expect(said(page)).toHaveText("The connection to your browser's speech service was lost. Your words up to then are in the note.");
  await page.keyboard.up("Space");

  // The browser ends at a pause (Chrome on Android): it listens again, and the words go on. After silence it stays ended.
  await hold();
  const { starts } = await ear(page);
  await say(page, "four");
  await page.evaluate(() => (window as unknown as Page2).ear.end());
  await expect.poll(() => ear(page)).toEqual({ starts: starts + 1, live: 1 });
  await say(page, "five");
  await expect(page.getByTestId("voice-words")).toHaveText("four five");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue("[1] one two three four five");

  // The microphone was not ready at the release (the browser asks for it).
  await page.evaluate(() => ((window as unknown as Page2).ear.slow = true));
  await picture(page).focus();
  await page.keyboard.down("Space");
  await expect(line(page)).toContainText("Starting the microphone");
  await page.keyboard.up("Space");
  await expect(said(page)).toHaveText("The microphone was not ready yet. If your browser asks, allow it, then try again.");
  await page.evaluate(() => ((window as unknown as Page2).ear.slow = false));

  // Another shot: it ends, and the words wait in the note of the shot that the director left.
  await mic(page).click();
  await listening(page);
  await say(page, "six");
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", S2);
  await expect.poll(async () => (await ear(page)).live).toBe(0);
  await expect(line(page)).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  await page.getByTestId("direct-prev").click();
  await expect(field(page)).toHaveValue("[1] one two three four five six");
  // Also a note that was empty: with the frame.
  await page.getByTestId("direct-next").click();
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", S2);
  await framed(page);
  await mic(page).click();
  await listening(page);
  await say(page, "seven");
  await page.goBack();
  await expect(page.getByTestId("direct-page")).not.toHaveAttribute("data-at", S2);
  await page.goForward();
  await expect(field(page)).toHaveValue("[1] seven");
  await expect(cites(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});

test("the question before the first use, No thanks, and a browser that cannot (COREPRODUC-851)", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { errors, slug } = await open(page, { choice: null });
  const card = page.getByTestId("voice-ask");
  await picture(page).focus();
  await page.keyboard.down("Space");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Chrome and Safari can send the sound to their maker for this. Vinci stores and sends no sound.");
  await expect(page.getByTestId("voice-yes")).toBeFocused();
  await page.keyboard.down("Space"); // still down: it does not press the button
  await page.keyboard.up("Space");
  await page.waitForTimeout(200);
  await expect(card).toBeVisible();
  expect((await ear(page)).starts).toBe(0);
  await paused(page);
  await page.screenshot({ path: path.join(shots, "voice_ask.png") });

  // No: Space only plays, as before. The button asks again.
  await page.getByTestId("voice-no").click();
  await expect(card).toHaveCount(0);
  await expect(picture(page)).toBeFocused();
  await expect(page.getByTestId("cite-hint")).not.toContainText("Hold Space");
  await page.keyboard.down("Space");
  await playing(page);
  await page.waitForTimeout(450);
  await page.keyboard.up("Space");
  expect((await ear(page)).starts).toBe(0);
  await page.keyboard.press("Space");
  await paused(page);
  await page.reload(); // the answer stays
  await expect(field(page)).toBeVisible();
  await expect(page.getByTestId("cite-hint")).not.toContainText("Hold Space");
  await mic(page).click();
  await expect(card).toBeVisible();
  await page.getByTestId("voice-yes").press("Enter");
  await listening(page); // hands-free: the browser can ask for the microphone now
  await expect(card).toHaveCount(0);
  await say(page, "yes");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("cite-hint")).toContainText("Hold Space on the picture to dictate.");
  await mic(page).click();
  await listening(page); // and it does not ask again
  await page.keyboard.press("Escape");

  // A browser with no speech recognition: no button, and a held Space plays as before.
  const other = await context.newPage();
  await other.addInitScript(() => {
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { configurable: true, value: undefined });
  });
  await other.goto(`/#shows/${slug}/direct/${S1}`);
  await expect(field(other)).toBeVisible();
  await expect(mic(other)).toHaveCount(0);
  await expect(other.getByTestId("cite-hint")).not.toContainText("Hold Space");
  await picture(other).focus();
  await other.keyboard.down("Space");
  await playing(other);
  await other.keyboard.up("Space");
  await field(other).fill("typed");
  await expect(field(other)).toHaveValue("typed");
  expect(errors).toEqual([]);
});

test("an agent's move is an offer while the director dictates, and a read-only sample has no microphone (COREPRODUC-851)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, errors } = await open(page);
  const view = async (args: Record<string, unknown> = {}) => {
    const params = { name: "vinci.olf_view", arguments: { path: dir, ...args } };
    const { result } = await (await page.request.post("/vinci-api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/call", params } })).json();
    return JSON.parse(result.content[0].text);
  };
  await expect.poll(async () => (await view()).open).toBe(true);
  await mic(page).click();
  await listening(page);
  await page.waitForTimeout(2100); // the last press is not the reason
  await expect.poll(async () => (await view()).work).toBe("dictates a note");
  expect((await view({ shot: S7, agent: "Claude Code" })).state).toBe("offered");
  await expect(page.getByTestId("direct-page")).toHaveAttribute("data-at", S1);
  await listening(page);
  await say(page, "a bit warmer");
  await mic(page).click();
  await expect(field(page)).toHaveValue("[1] a bit warmer");

  await page.route("**/olf/project?*", async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), read_only: true } });
  });
  await page.reload();
  await expect(picture(page)).toBeVisible();
  await expect(mic(page)).toHaveCount(0);
  await picture(page).focus();
  await page.keyboard.down("Space");
  await playing(page);
  await page.keyboard.up("Space");
  expect((await ear(page)).starts).toBe(0);
  expect(errors).toEqual([]);
});

test.describe("phone", () => {
  // Chrome on Android repeats a phrase in more than one result.
  const userAgent = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  test.use({ hasTouch: true, isMobile: true, userAgent, viewport: { width: 390, height: 844 } });

  test("hold the button: no menu, no scroll, no keyboard, 44 px, both themes (COREPRODUC-851)", async ({ page }) => {
    test.setTimeout(120_000);
    const { errors } = await open(page);
    await mic(page).scrollIntoViewIfNeeded();
    const box = (await mic(page).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const cdp = await page.context().newCDPSession(page);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const top = () => page.evaluate(() => Math.round(document.querySelector('[data-testid="composer-mic"]')!.getBoundingClientRect().top));
    const before = await top();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await listening(page);
    await say(page, "she must turn to the window before the lamp goes out, and hold there");
    await page.waitForTimeout(700);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x, y: point.y - 90 }] }); // a thumb that moves does not scroll
    expect(await mic(page).evaluate((el) => !el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })))).toBe(true);
    expect(await top()).toBe(before);
    expect(await page.evaluate(() => String(getSelection()))).toBe("");
    await expect(line(page)).toContainText("Release to stop");
    await expect(line(page).locator(".olf-key-hint")).toBeHidden();
    for (const theme of ["graphite", "paper"]) {
      await page.evaluate((name) => (document.documentElement.dataset.theme = name), theme);
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.screenshot({ path: path.join(shots, `voice_phone_${theme}.png`) });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(field(page)).toHaveValue("she must turn to the window before the lamp goes out, and hold there");
    await expect(field(page)).not.toBeFocused(); // the focus would open the keyboard over the picture

    // A tap: hands-free, with × in place of Escape.
    await mic(page).tap();
    await listening(page);
    await page.waitForTimeout(500);
    const cancel = (await page.getByTestId("voice-cancel").boundingBox())!;
    expect(Math.min(cancel.width, cancel.height)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: path.join(shots, "voice_phone_free.png") });
    await say(page, ["slow", "slowly"]);
    await expect(page.getByTestId("voice-words")).toHaveText("slowly");
    await mic(page).tap();
    await expect(field(page)).toHaveValue(/hold there slowly$/);
    expect(errors).toEqual([]);
  });

  test("a tap that asks about dictation puts the focus on the answer (COREPRODUC-927)", async ({ page }) => {
    await open(page, { choice: null });
    await mic(page).tap();
    await expect(page.getByTestId("voice-yes")).toBeFocused();
  });
});

test("a thread's own page: the frame in its panel is cited, and with the panel closed only the words come (COREPRODUC-872)", async ({ page }) => {
  test.setTimeout(120_000);
  const { dir, slug, errors } = await open(page);
  const take = path.join(dir, "takes", `${S1}/v1.yaml`);
  writeFileSync(take, readFileSync(take, "utf8").replace("status: approved", "status: draft"));
  const thread = await ask(page, dir, `${S1}/v1`, "Warmer");
  await page.goto(`/#shows/${slug}/direct/thread/${thread}`);
  await page.getByTestId("takes-count").click();
  await expect(page.getByTestId("takes-row")).toHaveCount(1);
  await framed(page);
  await picture(page).focus();
  await page.keyboard.down("Space");
  await listening(page);
  await say(page, "And a slower move");
  await page.keyboard.up("Space");
  await expect(field(page)).toHaveValue(/^\[2\] And a slower move$/);
  await expect(cites(page)).toHaveCount(1);
  await page.screenshot({ path: path.join(shots, "voice_thread_page.png") });
  await cites(page).getByRole("button").last().click(); // × takes the chip out
  await expect(cites(page)).toHaveCount(0);
  await field(page).fill("");

  await page.getByTestId("takes-close").click();
  await expect(picture(page)).toHaveCount(0);
  await expect(page.getByTestId("panel-open")).toBeFocused(); // the button that opens it again
  await mic(page).focus();
  await page.keyboard.press("Enter"); // hands-free
  await listening(page);
  await expect(page.getByTestId("voice-cite")).toHaveCount(0);
  await say(page, "Do the same for each shot");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("Do the same for each shot");
  await expect(cites(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});
