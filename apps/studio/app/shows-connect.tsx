"use client";

import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { type OlfShow, type OlfThread } from "../lib/shows";
import { type OpenStep, PROVIDER_NAMES, stepTitle } from "../lib/shows-step";
import { errorText } from "../lib/upload";
import { onThisComputer } from "./phone-page";
import { message, olf, send } from "./shows-api";
import { PopupFrame } from "./shows-question";
import { NOTE_EVENT, type Threads } from "./shows-threads";
import { DOCK_ICON, DockIcon } from "./ui/icons";
import { plainError } from "./ui/plain-text";

/**
 * Connect a provider in the talk, with no way to another page (COREPRODUC-1089; the product owner: "a sign in card would be the
 * best ux here"), as the private card of T3 Code. The key goes to the daemon and to no message, so the agent never sees it.
 */

type Row = { available: boolean; extra_secret_names?: string[]; auth_state?: string };
type Provider = { /** What it makes. */ makes: string; /** Where its key is. */ page: string; /** The connector with a sign-in. */ sign?: string };
const PROVIDERS: Record<string, Provider> = {
  higgsfield: { makes: "Pictures and videos", page: "https://docs.higgsfield.ai", sign: "mcp_higgsfield" },
  magnific: { makes: "Pictures and videos", page: "https://docs.magnific.com/introduction", sign: "mcp_magnific" },
  wavespeed: { makes: "Pictures and videos", page: "https://wavespeed.ai/accesskey" },
  google: { makes: "Pictures and videos", page: "https://aistudio.google.com/apikey" },
  fal: { makes: "Pictures and videos", page: "https://fal.ai/dashboard/keys" },
  elevenlabs: { makes: "Voices and sounds", page: "https://elevenlabs.io/app/settings/api-keys" },
  cloudflare: { makes: "Pictures", page: "https://dash.cloudflare.com/profile/api-tokens" },
};
const LOOK_MS = 3000;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/vinci-api/providers${path}`, { cache: "no-store", ...init });
  if (!res.ok) throw new Error(await errorText(res));
  return (await res.json()) as T;
}

/** A secret: hidden, with a button that shows it. No password manager offers to keep it. */
function Secret({ label, value, onChange, disabled, first = false }: { label: string; value: string; onChange: (value: string) => void; disabled: boolean; first?: boolean }) {
  const [shown, setShown] = useState(false);
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (first && window.matchMedia("(pointer: fine)").matches) field.current?.focus({ preventScroll: true }); // a phone would open its keyboard
  }, [first]);
  return (
    <div className="olf-secret">
      <label htmlFor={id}>{label}</label>
      <span>
        <input ref={field} id={id} className="olf-input" type={shown ? "text" : "password"} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} data-1p-ignore data-lpignore="true" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} data-testid="connect-key" />
        <button type="button" className="ghost olf-small" aria-pressed={shown} aria-label={`Show: ${label}`} onMouseDown={(event) => event.preventDefault()} onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
      </span>
    </div>
  );
}

/**
 * The fields to connect a provider, and their button.
 *
 * Args:
 *   wanted: The provider, or "": the person chooses one.
 *   active: The card is on the screen: it also hears of a provider that is connected in another place.
 *   onDone: It is connected.
 */
export function useConnect({ wanted, active, onDone }: { wanted: string; active: boolean; onDone: (provider: string) => Promise<unknown> }): { body: ReactNode; button: ReactNode; busy: boolean } {
  const [rows, setRows] = useState<Record<string, Row> | null>(null);
  const [picked, setPicked] = useState(wanted);
  const [byKey, setByKey] = useState(false); // a key in place of the sign-in
  const [[key, extra, account], setKeys] = useState(["", "", ""]);
  const [busy, setBusy] = useState<"" | "key" | "sign" | "wait">("");
  const [failed, setFailed] = useState("");
  const [url, setUrl] = useState("");
  const form = useId();
  const before = useRef<Set<string> | null>(null); // what was connected when the card came
  const ended = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  const look = useCallback(async () => {
    const next = await api<Record<string, Row>>("");
    setRows(next);
    const ready = Object.keys(PROVIDERS).filter((id) => next[id]?.available || next[PROVIDERS[id].sign || ""]?.available);
    before.current ||= new Set(wanted ? [] : ready); // the one that is asked for can be there already
    const found = ready.find((id) => (wanted ? id === wanted : !before.current!.has(id)));
    if (!found || ended.current) return false;
    ended.current = true;
    console.info("[shows] a provider is connected", { provider: found });
    try {
      await done.current(found);
    } catch (err) {
      ended.current = false;
      throw err;
    }
    return true;
  }, [wanted]);
  useEffect(() => {
    if (!active) return;
    const tick = () => void (document.hidden || look().catch((err) => console.warn("[shows] could not read the providers", { error: message(err) })));
    tick();
    const timer = window.setInterval(tick, LOOK_MS);
    document.addEventListener("visibilitychange", tick); // back from the page of the sign-in
    return () => (window.clearInterval(timer), document.removeEventListener("visibilitychange", tick));
  }, [active, look]);
  const here = onThisComputer();
  const one = PROVIDERS[picked];
  const name = PROVIDER_NAMES[picked] || "";
  const signs = Boolean(one?.sign && here && !byKey);
  const extras = rows?.[picked]?.extra_secret_names?.length ? picked : "";
  const whole = Boolean(key.trim() && (!extras || extra.trim()) && (picked !== "cloudflare" || account.trim()));
  const choose = (id: string) => (setPicked(id), setByKey(false), setKeys(["", "", ""]), setFailed(""), setUrl(""), setBusy(""));
  const run = async (which: "key" | "sign", call: () => Promise<unknown>) => {
    if (busy === "key" || busy === "sign") return;
    setBusy(which);
    setFailed("");
    try {
      await call();
    } catch (err) {
      setBusy("");
      setFailed(plainError(message(err)));
      console.warn("[shows] the provider is not connected", { provider: picked, how: which, error: message(err) }); // never the key
    }
  };
  const save = () =>
    run("key", async () => {
      const body = { id: picked, secret: key.trim(), ...(extras && { extra_secret: extra.trim() }), ...(picked === "cloudflare" && { account_id: account.trim() }) };
      await api("", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      setKeys(["", "", ""]); // the page keeps no key
      if (!(await look()) && !ended.current) throw new Error(`The key is saved, but ${name} does not work yet. Open Settings, then Connect.`);
      setBusy("");
    });
  const sign = () =>
    run("sign", async () => {
      const answer = await api<{ authorize_url?: string; hint?: string }>(`/${one.sign}/oauth`, { method: "POST" });
      if (!answer.authorize_url) throw new Error(answer.hint || `${name} has no sign-in now.`);
      setUrl(answer.authorize_url); // a browser can stop the new tab
      window.open(answer.authorize_url, "_blank", "noopener,noreferrer");
      setBusy("wait"); // `look` sees the end
    });
  const submit = (event: FormEvent) => (event.preventDefault(), void (signs ? sign() : whole && save()));
  const body = (
    <form id={form} className="olf-connect" onSubmit={submit} data-testid="connect-form">
      {wanted ? null : (
        <div className="olf-connect-list" role="radiogroup" aria-label="Provider">
          {Object.entries(PROVIDERS).map(([id, { makes }]) =>
            before.current?.has(id) ? null : (
              <label key={id} className="olf-question-option" data-testid="connect-provider" data-id={id}>
                <input type="radio" name={form} checked={picked === id} onChange={() => choose(id)} />
                <b>{PROVIDER_NAMES[id]}</b>
                <span>{makes}</span>
              </label>
            ),
          )}
        </div>
      )}
      {!one ? null : signs ? (
        <p className="muted olf-small-text">
          {busy === "wait" ? (
            <>
              Finish the sign-in in the other tab.{" "}
              <a className="olf-link" href={url} target="_blank" rel="noreferrer">
                Open it again
              </a>
            </>
          ) : (
            <>
              You sign in on the page of {name}, with your own account.{" "}
              <button type="button" className="olf-link" onClick={() => setByKey(true)} data-testid="connect-by-key">
                Use a key instead
              </button>
            </>
          )}
        </p>
      ) : (
        <>
          <Secret key={picked} first label={`${name} key`} value={key} disabled={busy === "key"} onChange={(value) => setKeys([value, extra, account])} />
          {extras ? <Secret label={`${name} secret`} value={extra} disabled={busy === "key"} onChange={(value) => setKeys([key, value, account])} /> : null}
          {picked === "cloudflare" ? (
            <div className="olf-secret">
              <label htmlFor={`${form}-account`}>Account ID</label>
              <input id={`${form}-account`} className="olf-input" autoComplete="off" value={account} onChange={(event) => setKeys([key, extra, event.target.value])} data-testid="connect-account" />
            </div>
          ) : null}
          <p className="muted olf-small-text">
            <a className="olf-link" href={one.page} target="_blank" rel="noreferrer" data-testid="connect-get-key">
              Get a key
            </a>
            {one.sign && !here ? `, or sign in to ${name} on your computer: this card is there too.` : null}
          </p>
        </>
      )}
      <p className="olf-connect-safe olf-small-text">
        <DockIcon d={DOCK_ICON.lock} />
        {signs ? "Your agent does not see your sign-in." : "The key stays on your computer. Your agent does not see it."} You see each price before you pay {name || "a provider"}.
      </p>
      {failed ? (
        <p className="olf-error" role="alert" data-testid="connect-error">
          {failed}
        </p>
      ) : null}
    </form>
  );
  const button = (
    <button type="submit" form={form} className="run olf-small" aria-disabled={!one || busy === "key" || busy === "sign" || !(signs || whole)} data-testid="connect-go">
      {busy === "key" ? "Connecting…" : busy === "sign" ? "Opening…" : busy === "wait" ? "Sign in again" : signs ? `Sign in to ${name}` : name ? `Connect ${name}` : "Connect"}
    </button>
  );
  return { body, button, busy: Boolean(busy) };
}

/** The popup of an agent that needs a provider (`vinci.olf_app`, do connect). `said`: its words, when they are not on this page. */
export function ConnectCard({ show, threads, one: { thread, row, step }, from, said }: { show: OlfShow; threads: Threads; one: OpenStep & { thread: OlfThread }; from: ReactNode; said: ReactNode }) {
  const [failed, setFailed] = useState("");
  const wanted = step.kind === "connect" ? step.provider : "";
  const answer = (body: object) => olf("/step", send("POST", { path: show.path, thread: thread.id, message: row.id, ...body }));
  const { body, button } = useConnect({
    wanted,
    active: true,
    onDone: async (provider) => {
      await answer({ provider });
      window.dispatchEvent(new Event(NOTE_EVENT)); // Activity reads its list now
      await threads.reload();
    },
  });
  const no = async () => {
    setFailed("");
    await answer({ decline: true }).catch((err) => setFailed(plainError(message(err))));
    await threads.reload();
  };
  return (
    <PopupFrame
      id={row.id}
      kind="step"
      title={stepTitle(show, step)}
      from={from}
      label={`${row.by.name} asks: ${stepTitle(show, step)}`}
      foot={
        <>
          <button type="button" className="ghost olf-small" onClick={() => void no()} data-testid="step-no">
            Not now
          </button>
          {button}
        </>
      }
    >
      {said}
      {body}
      {failed ? (
        <p className="olf-error" role="alert">
          {failed}
        </p>
      ) : null}
    </PopupFrame>
  );
}
