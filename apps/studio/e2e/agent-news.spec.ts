import { type Page, expect, test } from "@playwright/test";
import { boot } from "./planned-show";

/**
 * A notification when an agent needs the person or is done, while they are elsewhere (COREPRODUC-1089). The browser's own
 * notification and the focus of the window are stand-ins: a test browser has neither. The fake agents of e2e/fake-cli work.
 */

type Told = { title: string; body: string; tag: string; closed: boolean };

/** The stand-ins, before the page starts. `mac`: the messages to the window of the Mac app. */
async function watch(page: Page, mac = false): Promise<void> {
  await page.addInitScript((native) => {
    const w = window as unknown as Record<string, unknown>;
    w.away = false;
    w.told = [];
    w.asked = 0;
    document.hasFocus = () => !w.away;
    class Fake {
      static permission = "default";
      static requestPermission = async () => ((w.asked = (w.asked as number) + 1), (Fake.permission = "granted"));
      onclick: (() => void) | null = null;
      closed = false;
      constructor(public title: string, public opts: { body: string; tag: string }) {
        (w.told as Fake[]).push(this);
      }
      close() {
        this.closed = true;
      }
    }
    w.Notification = Fake;
    if (native) w.webkit = { messageHandlers: { vinciNative: { postMessage: (body: unknown) => (w.told as unknown[]).push(body) } } };
  }, mac);
}
const go = (page: Page, away: boolean) =>
  page.evaluate((next) => {
    (window as unknown as { away: boolean }).away = next;
    window.dispatchEvent(new Event(next ? "blur" : "focus"));
  }, away);
const told = (page: Page): Promise<Told[]> =>
  page.evaluate(() => (window as unknown as { told: { title: string; opts: { body: string; tag: string }; closed: boolean }[] }).told.map((one) => ({ title: one.title, ...one.opts, closed: one.closed })));
const write = async (page: Page, text: string) => {
  await page.getByTestId("composer-text").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("agent-turn")).toBeVisible();
};

test("an agent that ends its work tells a person who is elsewhere, on each page of the Studio, and a click opens the talk", async ({ page }) => {
  await watch(page);
  const world = await boot(page);
  // While the person looks at Vinci, it says nothing. The first message asks for the permission, the next one does not.
  await write(page, "Is it warm?");
  await expect(page.getByTestId("agent-turn")).toHaveCount(0);
  await write(page, "Take your time");
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
  await page.locator(".rail").getByRole("button", { name: "Image", exact: true }).click();
  await go(page, true);
  await expect.poll(() => told(page), { timeout: 30_000 }).toHaveLength(1);
  const [one] = await told(page);
  expect(one).toMatchObject({ title: "Cursor Agent is done", tag: world.thread, closed: false });
  expect(one.body).toContain(" · A lighthouse keeper");
  await page.waitForTimeout(4000); // one time
  expect(await told(page)).toHaveLength(1);
  await page.evaluate(() => (window as unknown as { told: { onclick: () => void }[] }).told[0].onclick());
  await expect(page).toHaveURL(new RegExp(`#shows/.*/direct/thread/${world.thread}$`));
  await expect(page.getByTestId("thread-message").last()).toBeVisible();
  expect((await told(page))[0].closed).toBe(true);
  expect(world.errors).toEqual([]);
});

test("a question, in the window of the Mac app; the way back clears it", async ({ page }) => {
  await watch(page, true);
  const world = await boot(page);
  const light = { question: "Which light?", options: [{ label: "Warm", detail: "" }, { label: "Cold", detail: "" }] };
  await write(page, `Go\n!{"sleep": 2}\n!${JSON.stringify({ tool: "ask", questions: [light] })}`);
  await go(page, true);
  const sent = () => page.evaluate(() => (window as unknown as { told: Record<string, string>[] }).told);
  await expect.poll(async () => (await sent()).filter((one) => one.action === "notify"), { timeout: 30_000 }).toHaveLength(1);
  const [asked, note] = (await sent()).filter((one) => one.action !== "clearNotify");
  expect(asked).toEqual({ action: "askNotify" });
  expect(note).toMatchObject({ id: world.thread, title: "Cursor Agent has a question" });
  expect(note.open).toMatch(new RegExp(`^shows/.*/direct/thread/${world.thread}$`));
  await go(page, false);
  await expect.poll(async () => (await sent()).at(-1)).toEqual({ action: "clearNotify" });
  expect(world.errors).toEqual([]);
});
