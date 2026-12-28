import { createContext, useContext } from "react";
import { OLF_API, type OlfBatch, type OlfBatchJob, type OlfPlan, readyJobs } from "../lib/shows";
import { errorText } from "../lib/upload";
import { awaitingLine } from "./approvals";
import { NETWORK, plainError } from "./ui/plain-text";

/**
 * The OLF routes the daemon serves (from `/openapi.json`). A host serves fewer for now (Vinci
 * Platform has no cues, voices, previs or share yet), so the Shows pages hide those controls.
 * Every route counts as served until the list loads.
 */
export const OlfRoutes = createContext<(path: string) => boolean>(() => true);

export function useOlfRoute(path: string): boolean {
  return useContext(OlfRoutes)(path);
}

/** Runs this page polls now, so a reloaded show does not poll the same run twice. */
export const polling = new Set<string>();
const POLL_MS = 2000;
const wait = () => new Promise((done) => window.setTimeout(done, POLL_MS));

/** A host's export job as `GET /olf/exports/{id}` answers it: its state, its step and when it started. */
export type ExportJob = { id: string; state: string; stage?: string | null; created_at?: string };

/**
 * A call that changes nothing in the show: a read, a price, or words that come back only in the answer. Not the show
 * itself (`/project`): it loads after each change, and "Try again" would then mean that change.
 */
const onlyAsks = (path: string, init?: RequestInit) =>
  (!init?.method && !path.startsWith("/project?")) || /^\/(draft|script\/(model|preview)|scene\/check)$/.test(path) || /"(copy|dry_run)":true/.test(String(init?.body));

/**
 * Call the daemon's OLF routes. A 4xx carries the engine's own message, which is written for people.
 * A host answers a long step at once (HTTP 202) and runs it after: a render as a run (`run_id`), an
 * export as a job (`export_id`). This waits for its end, so callers get the finished answer either way.
 * `onJob` hears each answer of an export job (its id first), so the page can show its step.
 *
 * Raises:
 *   Error: Its `cause` is the HTTP status; none when no whole answer came.
 */
export async function olf<T>(path: string, init?: RequestInit, onJob?: (job: ExportJob) => void): Promise<T> {
  const res = await fetch(OLF_API + path, init);
  if (!res.ok) throw new Error(await parked(await errorText(res)), { cause: res.status }); // a proxy's HTML page (413) becomes a sentence
  const body = (await res.json().catch((err) => {
    // Bug fixed (found 2026-12-26 in a browser test, no report from a person, COREPRODUC-980): this was an empty answer,
    // and the page went away ("Application error") when it read a list in it. After a change the words do not say "Try
    // again": a render can be done at this point, and a person would pay for it twice. After a question they do not say
    // "Reload": nothing changed, and a reload would lose a script that the person typed.
    console.warn("[shows] an answer stopped half way", { path, error: String(err) });
    throw new Error(`The answer stopped half way. ${onlyAsks(path, init) ? "Try again." : "Reload to see what is there now."}`);
  })) as { run_id?: string; export_id?: string };
  if (res.status === 202 && body.run_id) return { ...body, ...(await waitRun(body.run_id)) } as T;
  if (res.status === 202 && body.export_id) return (await waitExport(body.export_id, onJob)) as T;
  return body as T;
}

/** The daemon's runs (`/runs`), beside its OLF routes. */
const RUNS = `${OLF_API.replace(/\/olf$/, "")}/runs`;

/**
 * A render over a spend limit: the daemon parks its run and answers "run <id> is awaiting_approval:
 * <reason>" (`vinci_olf.render`). This opens the run in Cost report and gives the Studio's line, with
 * the price and the limit (COREPRODUC-802). Any other error text comes back as it is.
 */
async function parked(text: string): Promise<string> {
  const id = /^run (\w+) is awaiting_approval\b/.exec(text)?.[1];
  if (!id) return text;
  const run = (await fetch(`${RUNS}/${id}`).then((res) => res.json()).catch(() => ({}))) as Parameters<typeof awaitingLine>[0];
  return awaitingLine({ ...run, id });
}

/**
 * Poll a host's render run (`GET /runs/{id}`) until it ends. Each poll moves the run on and
 * charges each finished step once, so a reload loses nothing.
 *
 * Returns:
 *   The takes the host recorded and the run's total.
 */
export async function waitRun(id: string): Promise<{ takes: string[]; total: number }> {
  polling.add(id);
  try {
    for (;;) {
      const res = await fetch(`${RUNS}/${encodeURIComponent(id)}`);
      const run = (await res.json().catch(() => ({}))) as {
        state?: string;
        error?: string;
        detail?: string;
        estimate?: { total?: number };
        awaiting_reason?: string;
        olf?: { takes?: string[]; recorded?: boolean };
      };
      if (!res.ok) throw new Error(String(run.detail || res.statusText || "The render stopped"));
      // A Shows run ends when its takes are in the show too: a busy show records on a later poll.
      const recorded = !run.olf || run.olf.recorded;
      if (run.state === "completed" && recorded) return { takes: run.olf?.takes || [], total: run.estimate?.total || 0 };
      if (run.state === "awaiting_approval") throw new Error(awaitingLine({ ...run, id })); // not polled forever
      if ((run.state === "failed" || run.state === "cancelled") && recorded) throw new Error(run.error || `The render was ${run.state}`);
      await wait();
    }
  } finally {
    polling.delete(id);
  }
}

/** The export's status could not be read for a while (network, server): the job may still run, so the page keeps its id. */
export class ExportUnreachable extends Error {}

/**
 * Poll a host's export job (`GET /olf/exports/{id}`) until its files are ready. The page also calls
 * it after a reload, with the id it kept for the tab. A failed status read is tried again, with a
 * longer wait each time (2, 4, 8, 16, 30 s); only `done`, `failed` or a 404 end the job for good.
 */
export async function waitExport(id: string, onJob?: (job: ExportJob) => void): Promise<unknown> {
  onJob?.({ id, state: "queued" });
  for (let misses = 0; ; ) {
    await new Promise((done) => window.setTimeout(done, Math.min(POLL_MS * 2 ** misses, 30_000)));
    const read = await readExport(id);
    if (read.job) {
      misses = 0;
      onJob?.({ ...read.job, id });
      if (read.job.state === "done") return read.job;
      if (read.job.state === "failed") throw new Error(read.job.error || "The export failed");
      continue;
    }
    if (read.status === 404) throw new Error(read.detail || "That export is not in your Studio.");
    misses += 1;
    console.warn("[shows] export status failed", { id, status: read.status, misses });
    if (misses >= 6) throw new ExportUnreachable("Could not reach Vinci for the export. It may still be running: open Cut again later to see its files.");
  }
}

/**
 * One status read of an export job, whole within 20 s (headers and body). A read that times out, fails
 * or has no `state` gives no `job`, so the caller waits and tries again.
 */
async function readExport(id: string): Promise<{ job?: Omit<ExportJob, "id"> & { error?: string }; status: number | string; detail?: string }> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), 20_000);
  try {
    const res = await fetch(`${OLF_API}/exports/${encodeURIComponent(id)}`, { signal: stop.signal });
    const body = (await res.json()) as Omit<ExportJob, "id"> & { error?: string; detail?: string };
    if (res.ok && typeof body?.state === "string") return { job: body, status: res.status };
    return { status: res.status, detail: body?.detail ? String(body.detail) : undefined };
  } catch (err) {
    return { status: stop.signal.aborted ? "timeout" : err instanceof SyntaxError ? "unreadable" : "network" };
  } finally {
    window.clearTimeout(timer);
  }
}

export function send(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

/** An error as a notice: the engine's words with no run ID, cut to 320 characters, or plain words when no answer came. */
export function message(err: unknown): string {
  const text = (err instanceof Error ? err.message : String(err ?? "")).replace(/^run \w+ is (failed|cancelled): /, "The render $1: ");
  if (NETWORK.test(text)) return plainError(text);
  return text.length > 320 ? `${text.slice(0, 317)}…` : text || "Something went wrong. Try again.";
}

/** The dry run of an episode's batch: its jobs and price, from the files as they are now. */
export function planBatch(path: string, episode: string, mode: OlfBatch["mode"]): Promise<OlfBatch> {
  return olf<OlfBatch>("/batch", send("POST", { path, episode, mode, dry_run: true }));
}

/**
 * Run a batch's planned jobs one `POST /olf/render` each. A whole batch in one request outlived
 * the Studio proxy (15 min in dev, 5 min packaged) in the 2026-11-09 live test. Each job is bounded
 * by its planned price; a failed job is kept and the rest go on, but a higher price (it needs a new
 * confirm) or a run that waits for approval stops the run.
 *
 * Args:
 *   onStep: Called before each job (`done` jobs finished so far) and once at the end. False leaves the job out.
 *
 * Returns:
 *   The new takes, their price, the jobs that failed, and how many are left out (another window made them).
 */
export async function runJobs(
  path: string,
  batch: OlfBatch,
  yes: boolean,
  onStep: (done: number, job: OlfBatchJob | null) => boolean | void | Promise<boolean | void>,
): Promise<{ takes: string[]; total: number; failed: { shot: string; error: string }[]; left: number }> {
  const out = { takes: [] as string[], total: 0, failed: [] as { shot: string; error: string }[], left: 0 };
  const jobs = readyJobs(batch);
  for (const [done, job] of jobs.entries()) {
    const body = { path, shot: job.shot, kind: job.kind || "keyframe", count: job.count || 1, yes, max_total: job.total ?? 0, batch: batch.mode };
    try {
      if ((await onStep(done, job)) === false) {
        out.left += 1;
        continue;
      }
      const made = await olf<OlfPlan>("/render", send("POST", body));
      out.takes.push(...(made.takes || []));
      out.total += made.total || 0;
    } catch (err) {
      if ((err as Error).cause === 412) {
        out.left += 1; // of two windows that start it at once, one makes it (`render_job` in vinci_olf/batch.py)
        continue;
      }
      const error = message(err);
      console.warn("[shows] batch job failed", { shot: job.shot, kind: job.kind, error });
      out.failed.push({ shot: job.shot, error });
      // A higher price needs a new confirm; a parked run needs its approval first (COREPRODUC-802). The rest has no take
      // either. Bug fixed (since the first batch, found in a review, 0 reports, COREPRODUC-1042): the page counted only this one.
      if (error.startsWith("the price changed") || error.startsWith("This run waits")) {
        out.failed.push(...jobs.slice(done + 1).map(({ shot }) => ({ shot, error })));
        break;
      }
    }
  }
  await onStep(jobs.length, null);
  return out;
}
