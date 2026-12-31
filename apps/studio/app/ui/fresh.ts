import { useEffect } from "react";
import { OPEN_LAYER, TEXT_FIELD } from "./focus";

const LOOK_MS = 20_000;
const FIRST_MS = 3000; // not while the page still loads

/** The mark of the build that the Studio serves now; "" while it does not answer (it starts again) or wants a new code. */
async function build(signal: AbortSignal): Promise<string> {
  const page = await fetch("/", { method: "HEAD", cache: "no-store", redirect: "manual", signal }).catch(() => null);
  return (page?.ok && page.headers.get("etag")) || "";
}

/** True when a new load takes nothing from the person: they do not write, nothing plays, records, uploads or lies open. The message field of a talk keeps its words. */
function quiet(): boolean {
  const [talk, all] = ['[data-testid="composer-text"]', <T extends Element>(what: string) => [...document.querySelectorAll<T>(what)]];
  if (!document.hidden && document.activeElement?.closest(TEXT_FIELD)) return false;
  if (document.querySelector(`${OPEN_LAYER}, .olf-mic[aria-pressed="true"], [data-testid="file-upload"]`)) return false;
  if (all<HTMLMediaElement>("video, audio").some((one) => !one.paused && !one.muted)) return false;
  return !all<HTMLInputElement | HTMLTextAreaElement>(`textarea:not(${talk}), input:is([type="text"], [type="search"], :not([type]))`).some((one) => one.value !== one.defaultValue);
}

/**
 * Load the page again when Vinci on the computer is a new version (COREPRODUC-1117): a phone keeps its page open for days, and
 * the parts of the old version that it did not load yet are gone. It waits for a quiet moment. Not on a website that serves the
 * Studio, which has its own way.
 */
export function useFresh(): void {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_VINCI_STUDIO_HOST) return;
    let [first, old] = ["", false];
    let end = new AbortController();
    const look = async (broken = false) => {
      if (!old) {
        end = new AbortController(); // a download ends one too, and the page stays
        const now = await build(end.signal);
        if (!now) return;
        first ||= now;
        old = now !== first;
      }
      if (!old || !(broken || quiet())) return;
      console.info("[vinci] a new version is on the computer: the page loads again");
      window.location.reload();
    };
    const seen = () => void look();
    const failed = (event: Event) => void (event.target instanceof HTMLScriptElement && look(true)); // a part of the old version
    const start = window.setTimeout(seen, FIRST_MS);
    const timer = window.setInterval(seen, LOOK_MS);
    const leave = () => end.abort(); // Safari calls a request that a page leaves behind an error
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("error", failed, true);
    window.addEventListener("beforeunload", leave);
    return () => {
      leave();
      window.clearTimeout(start);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("error", failed, true);
      window.removeEventListener("beforeunload", leave);
    };
  }, []);
}
