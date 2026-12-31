"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { encode } from "uqr";
import { copyText } from "../lib/copy";
import { projectFromSearch } from "../lib/projects";
import { updatedText } from "../lib/shows";
import { plainError } from "./ui/plain-text";
import "./phone-page.css";

/**
 * Settings > Phone (COREPRODUC-1117): open the Studio of this computer on a phone, as Network access and pairing links in T3
 * Code. The daemon has the door for the network and the list of devices (vinci_daemon/phone.py).
 */

const LOOK_MS = 3000;

/** What each `/phone` route answers. */
type Phone = {
  on: boolean;
  /** Why it is not open. */
  error: string;
  /** The address of Tailscale has HTTPS; "wait": not yet, or not now, and Vinci tries again. `https_error`: why. */
  https: "" | "wait" | "on";
  https_error: string;
  /** `tailscale`: an address of the person's own private network, encrypted and also away from home. */
  addresses: { url: string; kind: "home" | "tailscale" }[];
  /** Times in seconds. */
  devices: { id: string; name: string; since: number; seen: number }[];
};

/** True when the page is on the computer where Vinci runs. */
export const onThisComputer = (): boolean => typeof window !== "undefined" && ["127.0.0.1", "localhost"].includes(window.location.hostname);

async function ask<T>(path = "", method = "GET", body?: object): Promise<T> {
  const res = await fetch(`/vinci-api/phone${path}`, { method, cache: "no-store", ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  if (!res.ok) throw new Error(await res.text());
  return (await res.json()) as T;
}

/** A link as a picture that the camera of a phone reads: dark on white, also in the dark theme. */
function Qr({ link }: { link: string }) {
  const { data, size } = encode(link, { border: 2 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg className="phone-qr" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="The code as a picture for the camera of your phone" data-link={link} data-testid="phone-qr">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** A button that copies, and says so for a moment. */
function Copy({ words, label, onError }: { words: string; label: string; onError: (err: unknown) => void }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 2000);
    return () => window.clearTimeout(timer);
  }, [done]);
  return (
    <button type="button" className="ghost" onClick={() => void copyText(words).then(() => setDone(true), onError)}>
      {done ? "Copied" : label}
    </button>
  );
}

const HTTPS_WORDS = {
  "": "The microphone of a phone works only with HTTPS. Vinci can set it up in your Tailscale. Your devices then need a new code for the new address.",
  wait: "The HTTPS address is not ready. Vinci tries again by itself.",
  on: "HTTPS is on, so you can also dictate on your phone.",
};

/** What the firewall of this computer asks when the door opens: about the program that Vinci runs on, by the name of that. */
const firewallWords = () =>
  /Windows/.test(navigator.userAgent)
    ? "Windows asks if Python may use your network. That is Vinci, so press Allow. Did you press Cancel? Then your phone cannot come in: open Windows Security, then Firewall & network protection, then Allow an app through firewall, and allow Python."
    : /Macintosh/.test(navigator.userAgent)
      ? "If macOS asks whether Python can accept incoming connections, press Allow: that is Vinci."
      : "";

/** Words with a link in them. */
const linked = (words: string) =>
  words.split(/(https:\/\/\S+)/).map((part, at) =>
    at % 2 ? (
      <a key={at} href={part} target="_blank" rel="noreferrer">
        {part.replace("https://", "")}
      </a>
    ) : (
      part
    ),
  );

export function PhonePage() {
  const [now, setNow] = useState<Phone | null>(null);
  const [code, setCode] = useState("");
  const [pick, setPick] = useState(""); // the address that the person chose: its kind for Tailscale, whose address changes with HTTPS
  const [error, setError] = useState("");
  const [said, setSaid] = useState(""); // for a screen reader, and the eye: who came in
  const [busy, setBusy] = useState(false); // the switch moves, and the daemon did not answer yet
  const [pressed, setPressed] = useState(false); // the button of HTTPS, and the daemon did not answer yet
  const [sure, setSure] = useState(""); // the device whose Remove was pressed once, or "all"
  const asked = useRef(0); // when: the second press of a double click is no answer
  const before = useRef<Set<string> | null>(null); // the devices when the code was made
  const presses = useRef(0); // odd while the daemon works on one: what it said before does not count
  const run = useCallback(async (change: () => Promise<void>) => {
    presses.current += 1;
    setError("");
    setBusy(true);
    try {
      await change();
    } catch (err) {
      setError(plainError(err));
      console.warn("[phone] refused", String(err));
    } finally {
      presses.current += 1;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    let gone = false;
    const look = () => {
      const then = presses.current;
      if (then % 2) return;
      ask<Phone>().then(
        (next) => void (gone || then !== presses.current || setNow(next)),
        (err) => gone || setError(plainError(err)),
      );
    };
    void look();
    const timer = window.setInterval(look, LOOK_MS);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);
  // A device came in with the code: it is used.
  const fresh = code && before.current && now?.devices.find((one) => !before.current!.has(one.id));
  useEffect(() => {
    if (!fresh) return;
    setCode("");
    setSaid(`${fresh.name} is connected.`);
  }, [fresh]);
  useEffect(() => {
    if (!code) return;
    const timer = window.setTimeout(() => (setCode(""), setSaid("The code is too old now. Get a new one.")), 600_000);
    return () => window.clearTimeout(timer);
  }, [code]);
  if (!now)
    return (
      <div className="keys connect">
        <h2>Phone</h2>
        <p className={error ? "log error" : "muted"}>{error || "Loading…"}</p>
      </div>
    );
  const newCode = async (devices: Phone["devices"]) => {
    before.current = new Set(devices.map((one) => one.id));
    setCode((await ask<{ code: string }>("/code", "POST")).code);
    setSaid("");
  };
  const turn = (on: boolean) =>
    busy ||
    void run(async () => {
      setNow({ ...now, on, addresses: [] }); // at once: the daemon answers a moment later
      const next = await ask<Phone>("", "POST", { on }).catch((err) => {
        setNow(now);
        throw err;
      });
      setNow(next);
      setCode("");
      setSaid("");
      console.info("[phone] turned", { on, devices: next.devices.length });
      if (on && next.addresses.length && !next.devices.length) await newCode(next.devices);
    });
  const secure = async (on: boolean) => {
    presses.current += 1;
    setPressed(true);
    setError("");
    try {
      const next = await ask<Phone>("/https", "POST", { on });
      setNow(next);
      setSaid("");
      console.info("[phone] https", { on: next.https });
    } catch (err) {
      setError(plainError(err));
    } finally {
      presses.current += 1;
      setPressed(false);
    }
  };
  const setting = pressed || (now.https === "wait" && !now.https_error); // Tailscale makes the address, or takes it away
  /** Remove needs two presses: the first one only asks. */
  const remove = (which: string, path: string) => {
    if (sure !== which) {
      asked.current = performance.now();
      return setSure(which);
    }
    if (performance.now() - asked.current < 500) return;
    setSure("");
    setSaid(""); // "… is connected": not any more
    void run(async () => setNow(await ask<Phone>(path, "DELETE")));
  };
  const keyOf = (one: Phone["addresses"][number]) => (one.kind === "home" ? one.url : one.kind);
  const at = now.addresses.find((one) => keyOf(one) === pick) || now.addresses[0];
  const short = (url: string) => url.replace("http://", "");
  const project = projectFromSearch(window.location.search);
  const link = at ? `${at.url}/pair${project ? `?project=${encodeURIComponent(project)}` : ""}#${code}` : ""; // the phone opens the project that is open here
  return (
    <div className="keys connect phone-page" data-testid="phone-page">
      <h2>Phone</h2>
      <p className="muted lede">Open this Studio on your phone, or on another computer. Your work and your agents stay on this computer: it must be on, with Vinci open.</p>
      <div className="connect-sheet agent-connect">
        <label className="next-note-switch">
          <input type="checkbox" checked={now.on} onChange={(event) => turn(event.target.checked)} data-testid="phone-on" />
          Open on my phone
        </label>
        {now.on && !at && !now.error && !busy ? <p className="muted">This computer is in no network now.</p> : null}
        {at ? (
          <>
            {now.addresses.length > 1 ? (
              <div className="phone-kinds" role="radiogroup" aria-label="How your device reaches this computer">
                {now.addresses.map((one) => (
                  <button key={keyOf(one)} type="button" role="radio" aria-checked={at === one} className={at === one ? "on" : ""} onClick={() => setPick(keyOf(one))} data-testid={`phone-${one.kind}`}>
                    <span>{one.kind === "home" ? "Same network" : "Tailscale"}</span>
                    <small>{short(one.url)}</small>
                  </button>
                ))}
              </div>
            ) : null}
            {code ? (
              <div className="phone-code">
                <Qr link={link} />
                <div>
                  <p>Point the camera of your phone at this picture.</p>
                  <p className="muted">
                    Or open <b data-testid="phone-address">{short(at.url)}</b> there and type
                  </p>
                  <p className="phone-letters" data-testid="phone-code">
                    {code}
                  </p>
                  <p className="muted">For one device, for 10 minutes.</p>
                  <p className="phone-copy">
                    <Copy words={link} label="Copy link" onError={(err) => setError(plainError(err))} />
                    <Copy words={code} label="Copy code only" onError={(err) => setError(plainError(err))} />
                  </p>
                </div>
              </div>
            ) : busy ? null : (
              <button type="button" className="run" onClick={() => void run(() => newCode(now.devices))} data-testid="phone-add">
                Add a device
              </button>
            )}
            <p className="muted" data-testid="phone-about">
              {at.kind === "home"
                ? "Your phone must be in the same network as this computer. The connection is not encrypted, so use it only in a network that you trust."
                : "Your phone needs Tailscale with the same account. The connection is encrypted, and it also works away from home."}
            </p>
            {now.https === "on" && at.kind === "tailscale" ? null : now.devices.length === 0 && firewallWords() ? (
              <p className="muted" data-testid="phone-firewall">
                {firewallWords()}
              </p>
            ) : null}
            {at.kind === "tailscale" ? (
              <div className="phone-https" data-testid="phone-https">
                <p className="muted" role="status">{HTTPS_WORDS[now.https]}</p>
                <button type="button" className="ghost" disabled={setting} onClick={() => void secure(!now.https)}>
                  {pressed && now.https ? "Turning off…" : setting ? "Setting up…" : now.https ? "Turn off HTTPS" : "Set up HTTPS"}
                </button>
                {now.https_error && !pressed ? (
                  <p className="log error" role="alert">
                    {linked(now.https_error)}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
        <p className="log" role="status" data-testid="phone-said">
          {said}
        </p>
        {error || now.error ? (
          <p className="log error" role="alert">
            {error || now.error}
          </p>
        ) : null}
      </div>
      {now.devices.length ? (
        <>
          <div className="phone-head">
            <h3>Your devices</h3>
            {now.devices.length > 1 ? (
              <button type="button" className={sure === "all" ? "ghost olf-danger" : "ghost"} onBlur={() => setSure("")} onClick={() => remove("all", "/devices")} data-testid="phone-remove-all">
                {sure === "all" ? "Sign out all of them" : "Sign out all devices"}
              </button>
            ) : null}
          </div>
          <ul className="phone-devices">
            {now.devices.map((one) => (
              <li key={one.id} data-testid="phone-device">
                <span>
                  <strong>{one.name}</strong>
                  <small className="muted">{now.on ? `Last used: ${updatedText(new Date(one.seen * 1000).toISOString())}` : "Cannot connect while this is off"}</small>
                </span>
                <button
                  type="button"
                  className={sure === one.id ? "ghost olf-danger" : "ghost"}
                  aria-label={`${sure === one.id ? "Remove for good:" : "Remove"} ${one.name}`}
                  onBlur={() => setSure("")}
                  onClick={() => remove(one.id, `/devices/${one.id}`)}
                  data-testid="phone-remove"
                >
                  {sure === one.id ? "Remove it" : "Remove"}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
