"use client";

import { createRef, useEffect, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { daemonHasPath } from "../lib/daemon-routes";
import { plainError } from "./ui/plain-text";
import "./app-update.css";

// A newer version of the Mac or Windows app (COREPRODUC-967), as in T3 Code: a button in the rail
// downloads it, and the same button then restarts the app. The daemon does the work (updates.py).
// Only the daemon of an app has `/update`: in a browser both parts here show nothing.

const API = "/vinci-api";
const LOOK_MS = 15 * 60_000; // the daemon asks GitHub once an hour

/** What each `/update` route answers. */
type AppUpdate = {
  current: string;
  /** The newer version, or "". */
  version: string;
  /** Its page on GitHub. */
  notes: string;
  step: "current" | "available" | "downloading" | "ready";
  /** 100: the app checks and unpacks it. */
  percent: number;
  /** Why the last download stopped. */
  error: string;
};

// Outside React: the rail and Settings show it, and StudioClient need not draw again at each percent.
let app: AppUpdate | null = null;
const views = new Set<() => void>();
const box = createRef<HTMLDialogElement>();

function show(next: AppUpdate) {
  app = next;
  views.forEach((view) => view());
}

function listen(view: () => void) {
  views.add(view);
  return () => void views.delete(view);
}

const useApp = () => useSyncExternalStore(listen, () => app, () => null);

/** The download in words. */
const progress = ({ version, percent }: AppUpdate) => (percent < 100 ? `Version ${version}: ${percent}% downloaded` : `Checking version ${version}`);

/** Call an `/update` route and show its answer. An error has the HTTP status. */
async function update(path = "", body?: object) {
  const post = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(`${API}/update${path}`, body ? post : { cache: "no-store" });
  if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
  show((await res.json()) as AppUpdate);
}

/** Open the dialog at its main button. By itself it starts at its first control, the link. */
function openBox() {
  box.current?.showModal();
  box.current?.querySelector<HTMLElement>(".run")?.focus();
}

/** Start the download. When the app refuses (it is in a folder that it cannot change), say why at once. */
async function download() {
  box.current?.close();
  await update("/download", {}).catch((err) => {
    flushSync(() => app && show({ ...app, error: plainError(err) })); // the error brings the dialog
    openBox();
  });
}

/** The step of a newer version, above Settings in the rail: Update, the percent, Restart. */
export function RailUpdate() {
  const now = useApp();
  const loading = now?.step === "downloading";
  useEffect(() => {
    let timer = 0;
    let gone = false;
    const look = async () => {
      await update().catch((err) => console.warn("[update] no answer; the next look asks again", String(err)));
      if (!gone) timer = window.setTimeout(look, app?.step === "downloading" ? 500 : LOOK_MS);
    };
    void daemonHasPath(API, "/update").then((inApp) => void (inApp && !gone && look()));
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [loading]); // a download that starts asks at once, and then each half second
  if (!now || now.step === "current") return null;
  const { step, version, percent, error } = now;
  const failed = step === "available" && error;
  const [word, name] = failed
    ? ["Retry", "Retry the update"]
    : { available: ["Update", `Update to version ${version}`], downloading: [percent < 100 ? `${percent}%` : "Checking", progress(now)], ready: ["Restart", `Restart to update to version ${version}`] }[step];
  return (
    <>
      <button
        type="button"
        className={"update-step" + (failed ? " failed" : "")}
        aria-label={name}
        aria-disabled={loading}
        onClick={() => (loading ? undefined : step === "ready" || failed ? openBox() : void download())}
        data-testid="rail-update"
      >
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" aria-hidden="true">
          {loading ? (
            <>
              <circle cx="9" cy="9" r="6.5" opacity="0.25" strokeWidth="2" />
              <circle cx="9" cy="9" r="6.5" pathLength="100" strokeDasharray={`${percent} 100`} strokeWidth="2" transform="rotate(-90 9 9)" />
            </>
          ) : (
            <path d={step === "ready" || failed ? "M14.5 9a5.5 5.5 0 1 1-1.7-4M14.5 2.5V5.5h-3" : "M9 3v8M5.5 7.8L9 11.3l3.5-3.5M3.5 14.5h11"} />
          )}
        </svg>
        <span className="rail-label">{word}</span>
      </button>
      {step === "ready" || failed ? createPortal(<UpdateBox now={now} />, document.body) : null}
    </>
  );
}

/** Restart the app now, or why the download stopped. */
function UpdateBox({ now }: { now: AppUpdate }) {
  const [restarting, setRestarting] = useState(false);
  const [refused, setRefused] = useState({ why: "", busy: false });
  const ready = now.step === "ready";
  const restart = () => {
    setRestarting(true); // the app closes: it stays so
    update("/install", { anyway: refused.busy }).catch((err: Error & { status?: number }) => {
      setRefused({ why: plainError(err), busy: err.status === 409 });
      setRestarting(false);
    });
  };
  return (
    <dialog
      ref={box}
      className="update-box"
      aria-labelledby="update-title"
      onClick={(event) => event.target === event.currentTarget && box.current?.close()}
      onClose={() => setRefused({ why: "", busy: false })}
      data-testid="update-box"
    >
      <div>
        <h2 id="update-title">{ready ? "Restart to update" : "The update did not work"}</h2>
        <p>{ready ? `Vinci Studio closes, changes to version ${now.version} and opens again. Your work stays.` : now.error}</p>
        {refused.why ? <p role="alert">{refused.why}</p> : null}
        <footer>
          <a href={now.notes} target="_blank" rel="noreferrer">{ready ? "What's new" : "Open the download page"}</a>
          <button type="button" className="ghost" onClick={() => box.current?.close()}>Not now</button>
          <button type="button" className="run update-step" disabled={restarting} onClick={ready ? restart : () => void download()} data-testid="update-go">
            {!ready ? "Try again" : restarting ? "Restarting…" : refused.busy ? "Restart anyway" : "Restart now"}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

/** Settings → General: the version of the app, and a look for a newer one. */
export function AppVersion() {
  const now = useApp();
  const [answer, setAnswer] = useState("");
  const [looking, setLooking] = useState(false);
  if (!now) return null;
  const { current, step, version, error } = now;
  const look = async () => {
    setLooking(true);
    setAnswer(await update("/check", {}).then(() => "This is the newest version.", plainError));
    setLooking(false);
  };
  const news = { current: answer, available: error || `Version ${version} is available.`, downloading: `${progress(now)}.`, ready: `Version ${version} is ready.` };
  return (
    <div className="connect-routing" data-testid="app-version">
      <p className="eyebrow">Version</p>
      <p className="muted" role="status" aria-live={step === "downloading" ? "off" : "polite" /* not each percent */}>
        Vinci Studio {current}. {news[step]} {version ? <a href={now.notes} target="_blank" rel="noreferrer">What&apos;s new</a> : null}
      </p>
      {step === "current" ? (
        <button className="ghost" type="button" disabled={looking} onClick={() => void look()}>{looking ? "Checking…" : "Check for updates"}</button>
      ) : step === "available" ? (
        <button className="ghost" type="button" onClick={() => void download()}>{error ? "Try again" : "Update"}</button>
      ) : step === "ready" ? (
        <button className="ghost" type="button" onClick={openBox}>Restart to update</button>
      ) : null}
    </div>
  );
}
