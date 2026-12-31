import { type Browser, type Page, expect, test } from "@playwright/test";
import path from "node:path";
import { pageErrors } from "./page-errors";
import { boot, say } from "./planned-show";

/**
 * Settings > Phone (COREPRODUC-1117): a second browser comes in with the code, at the address of this computer in its network.
 * That page has no HTTPS, so it lacks what a phone lacks there. tests/test_phone.py has the door itself.
 */

const shots = process.env.PLAYWRIGHT_ARTIFACTS || "/opt/cursor/artifacts/playwright";

/** Turn it on from Settings, and give the link of the picture for the camera. */
async function turnOn(page: Page): Promise<string> {
  await page.evaluate(() => void (location.hash = "phone"));
  await page.getByTestId("phone-on").check();
  await expect(page.getByTestId("phone-on")).toBeChecked();
  const none = page.getByText("This computer is in no network now.");
  const add = page.getByTestId("phone-add");
  await expect(page.getByTestId("phone-qr").or(none).or(add)).toBeVisible();
  if (await add.isVisible()) await add.click(); // it was on before
  await expect(page.getByTestId("phone-qr").or(none)).toBeVisible();
  test.skip(await none.isVisible(), "this computer is in no network");
  return (await page.getByTestId("phone-qr").getAttribute("data-link"))!;
}

async function phone(browser: Browser): Promise<{ page: Page; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Mobile Safari/604.1" });
  await context.addInitScript(() => {
    for (const done of ["vinci-onboard-v1", "vinci-shows-guide-v1"]) localStorage.setItem(done, "done");
    localStorage.setItem("vinci-shows-activity-open-v2", "0");
  });
  const page = await context.newPage();
  return { page, errors: pageErrors(page, /Failed to load resource/) };
}

test("a phone comes in with the code, and works in the talk", async ({ page, browser }) => {
  const world = await boot(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  say(world, "interim: false", "Use this:\n\n```text\nwarm lamp light\n```");
  const link = await turnOn(page);
  const code = await page.getByTestId("phone-code").innerText();
  expect(link).toMatch(new RegExp(`^http://[0-9.]+:\\d+/pair\\?project=[^#]+#${code}$`));
  await page.screenshot({ path: path.join(shots, "phone_1_code.png") });
  // Without the code: the page that asks for it. A wrong one says so.
  const { page: small, errors } = await phone(browser);
  await small.goto(link.replace(/\/pair.*/, "/"));
  await expect(small).toHaveURL(/\/pair$/);
  await small.getByLabel("Code").fill("AAAA-AAAA");
  await small.getByRole("button", { name: "Continue" }).tap();
  await expect(small.getByRole("status")).toContainText("This code is not right");
  await small.screenshot({ path: path.join(shots, "phone_2_wrong.png") });
  // The picture for the camera: the code goes out of the address, and the Studio is there.
  await small.goto(link);
  await expect(small).toHaveURL(new RegExp(`^${new URL(link).origin}/\\?project=${new URL(link).searchParams.get("project")}#shows$`)); // right on the shows of the project that is open on the computer
  await expect(small.getByText("The Last Light").first()).toBeVisible();
  await expect(small.getByRole("dialog")).toHaveCount(0);
  await expect(small.getByRole("button", { name: /menu/i }).first()).toBeVisible();
  expect(await small.evaluate(() => window.isSecureContext)).toBe(false);
  // The computer sees it, and the code is gone.
  await expect(page.getByTestId("phone-said")).toHaveText("iPhone, Safari is connected.");
  await expect(page.getByTestId("phone-code")).toHaveCount(0);
  await expect(page.getByTestId("phone-device")).toHaveText(/^iPhone, SafariLast used: Just nowRemove$/);
  await page.screenshot({ path: path.join(shots, "phone_3_device.png") });
  // The phone has the same talk: it copies, adds a file and sends.
  await small.goto(`${new URL(link).origin}/#shows${world.at}${world.thread}`);
  await expect(small.getByTestId("thread-message").last()).toContainText("warm lamp light");
  await small.getByTestId("code-copy").tap();
  await expect(small.getByText("Copied.")).toBeVisible();
  await small.getByTestId("composer-files").setInputFiles({ name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("The coat is green.") });
  await expect(small.getByTestId("composer")).toContainText("note.txt");
  await small.getByTestId("composer-text").fill("From my phone.");
  await small.screenshot({ path: path.join(shots, "phone_4_talk.png") });
  await small.getByTestId("composer-send").tap();
  await expect(small.getByTestId("thread-message").filter({ hasText: "From my phone." })).toHaveCount(1);
  await expect(small.getByTestId("agent-turn")).toHaveCount(0);
  // It lets nobody in: it has no such section.
  await small.goto(`${new URL(link).origin}/#settings`);
  await expect(small.getByRole("navigation", { name: "Settings sections" }).or(small.getByRole("button", { name: "‹ Settings" })).first()).toBeAttached();
  await expect(small.getByRole("button", { name: "Phone", exact: true })).toHaveCount(0);
  // Removed: it needs a new code.
  await small.goto(`${new URL(link).origin}/#shows${world.at}${world.thread}`);
  await expect(small.getByTestId("thread-message").filter({ hasText: "From my phone." })).toHaveCount(1);
  await page.getByTestId("phone-remove").dblclick(); // a double click only asks
  await expect(page.getByTestId("phone-device")).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: /Remove for good/ }).click();
  await expect(page.getByTestId("phone-device")).toHaveCount(0);
  await expect(page.getByTestId("phone-said")).toBeEmpty();
  await small.reload();
  await expect(small).toHaveURL(/\/pair$/);
  await expect(small.getByLabel("Code")).toHaveValue(""); // the place in the Studio is no code
  await expect(small.getByRole("status")).toContainText("Type the code");
  // With a new code, typed with spaces around it, it is back at the same place.
  await page.getByTestId("phone-add").click();
  await small.getByLabel("Code").fill(`    ${(await page.getByTestId("phone-code").innerText()).toLowerCase()} `);
  await small.getByRole("button", { name: "Continue" }).tap();
  await expect(small.getByTestId("thread-message").filter({ hasText: "From my phone." })).toHaveCount(1);
  // Off: nothing answers there.
  await page.getByTestId("phone-on").uncheck();
  await expect(page.getByTestId("phone-add")).toHaveCount(0);
  await expect.poll(() => small.request.get(link).then(() => "answers", () => "closed")).toBe("closed");
  expect(world.errors).toEqual([]);
  expect(errors).toEqual([]);
  await small.context().close();
});

test("Settings > Phone at 390 px, and a refusal in words", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#phone");
  await expect(page.getByTestId("phone-page")).toBeVisible();
  await turnOn(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.screenshot({ path: path.join(shots, "phone_5_narrow.png"), fullPage: true });
  await page.route("**/vinci-api/phone", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, json: { detail: "No free port." } }) : route.fallback()));
  await page.getByTestId("phone-on").click();
  await expect(page.getByRole("alert").filter({ hasText: "No free port." })).toBeVisible();
  await expect(page.getByTestId("phone-on")).toBeChecked(); // nothing changed
  await page.unroute("**/vinci-api/phone");
  await page.getByTestId("phone-on").uncheck();
  await expect(page.getByTestId("phone-on")).not.toBeChecked();
});

// The engine is a stand-in here: a test must not change the Tailscale of this computer. tests/test_phone.py has the real one.
test("HTTPS of Tailscale, the links to copy, and sign out all devices", async ({ page }) => {
  const NAME = "https://studio.tail1234.ts.net:4413";
  const home = { url: "http://192.168.1.5:4313", kind: "home" };
  const now = { on: true, error: "", https: "", https_error: "", addresses: [home, { url: "http://100.101.1.2:4313", kind: "tailscale" }], devices: ["iPhone, Safari", "iPad, Safari"].map((name, id) => ({ id: `d${id}`, name, since: 1, seen: Date.now() / 1000 })) };
  let off = true; // HTTPS is off in the tailnet
  await page.route("**/vinci-api/phone**", async (route) => {
    const [method, at] = [route.request().method(), new URL(route.request().url()).pathname.replace("/vinci-api/phone", "")];
    if (at === "/code") return route.fulfill({ json: { code: "ABCD-2345", seconds: 600 } });
    if (at === "/devices" && method === "DELETE") now.devices = [];
    if (at === "/https") {
      const { on } = route.request().postDataJSON() as { on: boolean };
      now.https = on && !off ? "on" : "";
      now.https_error = on && off ? "HTTPS is off in your Tailscale network. Turn on HTTPS Certificates here, then try again: https://login.tailscale.com/admin/dns" : "";
      now.addresses[1] = { url: now.https === "on" ? NAME : "http://100.101.1.2:4313", kind: "tailscale" };
    }
    return route.fulfill({ json: now });
  });
  await page.addInitScript(() => {
    localStorage.setItem("vinci-onboard-v1", "done");
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (words: string) => void ((window as { copied?: string }).copied = words) } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#phone");
  await page.getByTestId("phone-add").click();
  const link = () => page.getByTestId("phone-qr").getAttribute("data-link");
  expect(await link()).toBe(`${home.url}/pair?project=default#ABCD-2345`);
  await expect(page.getByTestId("phone-https")).toHaveCount(0);
  await page.getByRole("radio", { name: /Tailscale/ }).click();
  expect(await link()).toBe("http://100.101.1.2:4313/pair?project=default#ABCD-2345");
  // It is off in the tailnet: the reason, with the page where the person turns it on.
  const https = page.getByTestId("phone-https");
  await https.getByRole("button", { name: "Set up HTTPS" }).click();
  await expect(https.getByRole("alert").getByRole("link")).toHaveAttribute("href", "https://login.tailscale.com/admin/dns");
  await page.screenshot({ path: path.join(shots, "phone_6_https_off.png"), fullPage: true });
  off = false;
  await https.getByRole("button", { name: "Set up HTTPS" }).click();
  await expect(https.getByRole("button", { name: "Turn off HTTPS" })).toBeVisible();
  await expect(https.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Tailscale/ })).toBeChecked(); // still the chosen one
  expect(await link()).toBe(`${NAME}/pair?project=default#ABCD-2345`);
  for (const [name, words] of [["Copy link", `${NAME}/pair?project=default#ABCD-2345`], ["Copy code only", "ABCD-2345"]]) {
    await page.getByRole("button", { name }).click();
    expect(await page.evaluate(() => (window as { copied?: string }).copied)).toBe(words);
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect(page.getByRole("button", { name })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await page.screenshot({ path: path.join(shots, "phone_7_https.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: path.join(shots, "phone_8_https_wide.png") });
  // Two presses: the first one only asks.
  await page.getByTestId("phone-remove-all").click();
  await expect(page.getByTestId("phone-device")).toHaveCount(2);
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Sign out all of them" }).click();
  await expect(page.getByTestId("phone-device")).toHaveCount(0);
  await expect(page.getByTestId("phone-remove-all")).toHaveCount(0);
});

test("the question of the firewall names Python: the page says that this is Vinci, until a device came in", async ({ browser, baseURL }) => {
  for (const [userAgent, words] of [["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows asks if Python"], ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "If macOS asks"], ["Mozilla/5.0 (X11; Linux x86_64)", ""]]) {
    const context = await browser.newContext({ userAgent, baseURL });
    await context.addInitScript(() => localStorage.setItem("vinci-onboard-v1", "done"));
    const page = await context.newPage();
    const now = { on: true, error: "", https: "", https_error: "", addresses: [{ url: "http://192.168.1.5:4313", kind: "home" }, { url: "http://100.101.1.2:4313", kind: "tailscale" }], devices: [] as object[] };
    await page.route("**/vinci-api/phone", (route) => route.fulfill({ json: now }));
    await page.goto("/#phone");
    await expect(page.getByTestId("phone-add")).toBeVisible();
    const firewall = page.getByTestId("phone-firewall");
    if (!words) await expect(firewall).toHaveCount(0);
    else {
      await expect(firewall).toContainText(words);
      await page.getByTestId("phone-tailscale").click();
      await expect(firewall).toContainText(words); // the plain address of Tailscale goes through the firewall too
      now.devices = [{ id: "d1", name: "iPhone, Safari", since: 1, seen: Date.now() / 1000 }];
      await expect(firewall).toHaveCount(0);
    }
    await context.close();
  }
});
