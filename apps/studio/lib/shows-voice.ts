/**
 * Dictation of a review note with the browser's own speech recognition (COREPRODUC-851). Vinci stores and
 * sends no sound: the browser does, and Chrome and Safari can send it to their maker (`VOICE_KEY` keeps the
 * person's answer to that). Not here: recognition on the device (`processLocally`). Chrome tells a page that a
 * language pack is there only after the page asked to install one (MDN, `available()`), so it needs a
 * download with its own question.
 */

/** How long Space (or a press on the microphone) is down before it is a hold. */
export const HOLD_MS = 350;
/** The answer on this computer: "1" dictate, "0" no; unset: ask before the first use. */
export const VOICE_KEY = "vinci-shows-voice";
const END_MS = 2000; // a browser that never says that it ended

type Results = ArrayLike<ArrayLike<{ transcript: string }>>;
/** The part of the Web Speech API that this file uses (TypeScript has no types for it). */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: Results }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** The browser's speech recognition; undefined when it has none, or when the page is not secure (no microphone there). */
export function speechOf(): (new () => Recognition) | undefined {
  if (typeof window === "undefined" || !window.isSecureContext) return undefined;
  const own = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return own.SpeechRecognition || own.webkitSpeechRecognition;
}

/** Words in one line, one space between the parts. */
export const joinWords = (...parts: string[]) => parts.join(" ").replace(/\s+/g, " ").trim();

/** How a dictation ended: the words, and the browser's error code ("early": it stopped before the microphone was ready). */
export type Heard = { words: string; error: string };

/**
 * Listen until `stop`. A browser that ends by itself after some words (Chrome on Android does at each
 * pause) starts again; after silence it stays ended.
 *
 * Args:
 *   onLive: The microphone is on.
 *   onWords: All the words up to now; the last ones can still change.
 *   onEnd: It ended, by `stop` or by itself. Runs once, and never after `cancel`.
 *
 * Returns:
 *   `stop`: end, and wait for the last words. `cancel`: end now, and forget them.
 */
export function listen({ onLive, onWords, onEnd }: { onLive: () => void; onWords: (words: string) => void; onEnd: (heard: Heard) => void }): { stop: () => void; cancel: () => void } {
  const Engine = speechOf();
  // Chrome on Android gives one phrase for each start, and repeats it in more than one result.
  const last = /Android/i.test(navigator.userAgent);
  let engine: Recognition | undefined;
  let [kept, now, error] = ["", "", ""];
  let [live, asked, over] = [false, false, false];
  let timer = 0;
  const end = () => {
    if (over) return;
    over = true;
    window.clearTimeout(timer);
    onEnd({ words: joinWords(kept, now), error });
  };
  const begin = () => {
    try {
      if (!Engine) throw new Error("no speech recognition");
      engine = new Engine();
      engine.lang = navigator.language; // else it takes the page's `lang`
      engine.continuous = true;
      engine.interimResults = true;
      engine.onstart = () => {
        if (!over && !live) onLive();
        live = true;
      };
      engine.onresult = ({ results }) => {
        if (over) return;
        now = joinWords(...[...Array.from(results)].slice(last ? -1 : 0).map((row) => row[0].transcript));
        onWords(joinWords(kept, now));
      };
      engine.onerror = (event) => void (error = event.error);
      engine.onend = () => {
        if (over || asked || error || !now) return end();
        [kept, now] = [joinWords(kept, now), ""];
        begin();
      };
      engine.start();
    } catch {
      error = "failed";
      timer = window.setTimeout(end, 0); // the caller has its handle first
    }
  };
  begin();
  const cancel = () => {
    over = true;
    window.clearTimeout(timer);
    engine?.abort();
  };
  const stop = () => {
    if (over || asked) return;
    asked = true;
    if (live) {
      timer = window.setTimeout(() => (engine?.abort(), end()), END_MS);
      return engine?.stop();
    }
    error ||= "early";
    end();
    engine?.abort();
  };
  return { stop, cancel };
}

/**
 * Why a dictation gave no words, or ended before the person ended it; "" when all is well.
 *
 * Args:
 *   heard: How it ended.
 *   asked: The person (or the page) ended it.
 */
export function endWords({ words, error }: Heard, asked: boolean): string {
  if (words) return asked ? "" : `${error === "network" ? "The connection to your browser's speech service was lost." : "Your browser stopped listening."} Your words up to then are in the note.`;
  const why: Record<string, string> = {
    "not-allowed": "The microphone is blocked. Allow it for this page in your browser, or type your note.",
    "service-not-allowed": "Your browser does not allow dictation here. Check its dictation setting, or type your note.",
    "audio-capture": "No microphone was found. Connect one, or type your note.",
    network: "Your browser's speech service did not answer. Check your connection, or type your note.",
    "language-not-supported": "Your browser cannot write down your language. Type your note.",
    early: "The microphone was not ready yet. If your browser asks, allow it, then try again.",
    failed: "Dictation did not start. Try again, or type your note.",
    aborted: "Your browser stopped the dictation. Try again, or type your note.",
  };
  return why[error] || "No words were heard. Try again, or type your note.";
}
