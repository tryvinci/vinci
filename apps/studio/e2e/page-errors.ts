import type { Page } from "@playwright/test";

/** WebKit's words for a read, a part of the app or a style sheet of it (React's promise ends with the event) that a new page or a
 * reload stops. Chromium is silent then (COREPRODUC-1038). */
const STOPPED = /due to access control checks|Loading chunk \d+ failed|^pageerror: \[object Event\]$/;

/** What goes wrong on the page from now on: its exceptions, and each error in its console. `skip`: errors that the test makes itself. `errors`: where they go. */
export function pageErrors(page: Page, skip?: RegExp, errors: string[] = []): string[] {
  const webkit = page.context().browser()?.browserType().name() === "webkit";
  const add = (text: string) => void (skip?.test(text) || (webkit && STOPPED.test(text)) || errors.push(text));
  page.on("pageerror", (err) => add(`pageerror: ${err.message}`));
  page.on("console", (msg) => msg.type() === "error" && add(msg.text() + (/^Failed to load/.test(msg.text()) ? ` ${msg.location().url}` : "")));
  return errors;
}
