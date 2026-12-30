"use client";

import { useEffect } from "react";
import { type ActivityRow, activityRoute, agentCall } from "../lib/shows-activity";
import { isMacNativeShell, postMacNative } from "../lib/mac-native";
import { withProject } from "../lib/projects";
import { directOn, routePart, showSlug } from "../lib/shows";
import { olf } from "./shows-api";
import { NOTE_EVENT } from "./shows-threads";

const WORK_MS = 3000; // while an agent works and the person is elsewhere
const ASKED_KEY = "vinci-notify-asked";

/**
 * The Mac app has no web notifications: its window shows them (NativeBridge.swift). The Windows app shows the web ones as its own.
 * Not on a phone: it stops a page that is not on its screen, and there `new Notification` throws.
 */
const canTell = () => isMacNativeShell() || ("Notification" in window && window.isSecureContext && !window.matchMedia("(pointer: coarse)").matches);

/** Ask for the permission one time, at a message to an agent: a browser asks only after a press, and then the reason is clear. */
function ask(): void {
  if (isMacNativeShell()) return void postMacNative({ action: "askNotify" });
  if (Notification.permission !== "default") return;
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, "1");
  } catch {
    return; // no storage: it would ask at each message
  }
  void Notification.requestPermission().then((answer) => console.info("[news] notifications", answer));
}

const shown = new Set<Notification>();

/** Show a notification about a thread. A click brings the Studio to the front, on that thread. */
function tell(row: ActivityRow, { title, body }: { title: string; body: string }): void {
  const open = `shows/${showSlug(row.show, row.show_title)}/${routePart(activityRoute(row))}`;
  console.info("[news] told", { thread: row.id, title });
  if (postMacNative({ action: "notify", id: row.id, title, body, open })) return;
  if (Notification.permission !== "granted") return;
  const note = new Notification(title, { body, tag: row.id });
  shown.add(note);
  note.onclick = () => {
    window.focus();
    window.location.hash = open;
    note.close();
  };
}

/** The person is back: the notifications have done their work. */
function clear(): void {
  postMacNative({ action: "clearNotify" });
  for (const note of shown) note.close();
  shown.clear();
}

const away = () => document.hidden || !document.hasFocus();

/**
 * Tell a person who is elsewhere that an agent needs them or is done, as T3 Code does. It is on every page of
 * the local Studio. It reads the threads only while the person is away and an agent works.
 */
export function AgentNews(): null {
  useEffect(() => {
    if (!directOn() || !canTell()) return;
    const working = new Set<string>(); // threads whose agent worked at the last read
    const ended = new Set<string>(); // and the ones that did not any more: told when the next read says the same
    let run = 0;
    let timer = 0;
    const read = async () => {
      const mine = ++run;
      window.clearTimeout(timer);
      if (!away()) {
        working.clear();
        ended.clear();
        return clear();
      }
      try {
        const { threads } = await olf<{ threads: ActivityRow[] }>(withProject("/activity"));
        if (mine !== run || !away()) return;
        for (const row of threads) {
          const key = `${row.show} ${row.id}`;
          const call = agentCall(row);
          if (row.state === "working") {
            working.add(key);
            ended.delete(key); // a step that ended woke its agent a moment later
          } else if (ended.delete(key)) {
            if (call) tell(row, call);
          } else if (working.delete(key)) ended.add(key);
        }
      } catch (err) {
        console.warn("[news] could not read the threads", err);
        if (mine === run) timer = window.setTimeout(read, WORK_MS * 5);
        return;
      }
      if (working.size || ended.size) timer = window.setTimeout(read, WORK_MS);
    };
    const changed = () => void read();
    const noted = (event: Event) => {
      if (typeof (event as CustomEvent).detail === "boolean") ask(); // a message was sent
      if (away()) changed();
    };
    changed();
    window.addEventListener("blur", changed);
    window.addEventListener("focus", changed);
    document.addEventListener("visibilitychange", changed);
    window.addEventListener(NOTE_EVENT, noted);
    return () => {
      run += 1;
      window.clearTimeout(timer);
      window.removeEventListener("blur", changed);
      window.removeEventListener("focus", changed);
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener(NOTE_EVENT, noted);
    };
  }, []);
  return null;
}
