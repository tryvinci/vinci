"use client";

import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { daemonPaths } from "../lib/daemon-routes";
import { currentProject, projectKey, runBody, uploadForm, withProject } from "../lib/projects";
import {
  CLOSED_KEY,
  OLF_API,
  RECENT_KEY,
  type OlfBatch,
  type OlfCut,
  type OlfData,
  type OlfExport,
  type OlfPlan,
  type OlfPrevis,
  type OlfShotDetail,
  type OlfShow,
  type OlfShowRow,
  type OlfStaleCause,
  type OlfTake,
  type RenderKind,
  andList,
  entryName,
  episodeGroups,
  episodeOf,
  findEntry,
  folderName,
  issueCounts,
  matchShows,
  neighbors,
  parseRecent,
  price,
  partRoute,
  pushRecent,
  routePart,
  showSlug,
  slugKey,
  showKey,
  readyJobs,
  runtimeText,
  takeName,
  updatedText,
} from "../lib/shows";
import { type ExportJob, ExportUnreachable, OlfRoutes, message, olf, polling, runJobs, send, waitExport, waitRun } from "./shows-api";
import { setUrlPart, topWindow, urlParts } from "./url-part";
import { BibleView, IssuesView } from "./shows-bible";
import { OlfOnly } from "./shows-parts";
import { directUploads, sendDirect, tooLarge } from "../lib/upload";
import { CutView } from "./shows-cut";
import { type BibleScope, type Route, ShowNav, ShowTop, routeEpisode } from "./shows-nav";
import { GUIDE_EVENT, ShowsGuide } from "./shows-guide";
import { NewShow } from "./shows-setup";
import { ShotView } from "./shows-shot";
import { ShotsTable, StoryboardView } from "./shows-storyboard";
import { EmptyState } from "./ui/empty-state";
import "./shows.css";

type Batches = { episode: string; stale: OlfBatch; animate: OlfBatch };

/**
 * Remember (or forget) Close show for the next visit (COREPRODUC-700). A storage error (full, or
 * blocked) only loses the memory: it never stops a close or undoes an open.
 *
 * Args:
 *   closed: True after Close show; false once the person opens a show.
 */
function markClosed(closed: boolean): void {
  try {
    if (closed) window.localStorage.setItem(projectKey(CLOSED_KEY), "1");
    else window.localStorage.removeItem(projectKey(CLOSED_KEY));
  } catch (err) {
    console.warn("[shows] could not save the closed flag", { closed, err });
  }
}

/** Where a show opens: the storyboard of its first episode, else the issues page. */
function firstRoute(show: OlfShow): Route {
  const episode = episodeGroups(show)[0]?.episodes[0]?.id;
  return episode ? { view: "storyboard", episode } : { view: "issues" };
}

/** The place a link names, if the show has it (an episode or shot that is gone opens the first place). */
function knownRoute(show: OlfShow, route: Route | null): Route | null {
  if (!route) return null;
  if (route.view === "shot") return show.shots[route.shot] ? route : null;
  if (route.view === "bible") return route.entry === "style" || findEntry(show, route.entry) ? route : null;
  if (route.view === "storyboard" || route.view === "shots" || route.view === "cut") {
    return episodeGroups(show).some((group) => group.episodes.some((ep) => ep.id === route.episode)) ? route : null;
  }
  return route;
}

/** The show slug and the place in it that the URL names (`#shows/lamp-oil-b1b8cc8b/cut/e01`). */
function urlShow(): { slug: string; part: string } {
  const [page, rest] = urlParts();
  const [slug, ...part] = page === "shows" ? rest.split("/") : [""];
  return { slug: slug || "", part: part.join("/") };
}

/**
 * Shows: the OLF movie engine in the Studio, laid out as the Claude Design editor. The bible locks
 * the look, the storyboard reviews keyframes (cheap stills), and the shot page approves takes and
 * renders video from the chosen keyframe.
 *
 * Args:
 *   topSlot: The Studio top-bar element that shows the show's header (crumb, spec, actions).
 *   hosted: A host serves the shows (Vinci Platform): they live in its storage, so there is no
 *     folder to open and the open screen lists the host's shows only.
 */
/** An export a Cut follows: the attempt that owns it, its step and start (ms), then its files. */
type ExportView = { attempt: number; stage: string; since: number; result: OlfExport | null };

/** Session key of the running exports of this tab (`<show path>\n<episode>` → export id): a reload goes on waiting. */
const EXPORT_KEY = "vinci-shows-exports-v1";

/**
 * The running export of a show's episode in this tab: read it (`id` left out), keep it (an id) or
 * forget it (`null`).
 *
 * Returns:
 *   The kept export id, or "".
 */
function keptExport(key: string, id?: string | null): string {
  try {
    const rows = JSON.parse(sessionStorage.getItem(EXPORT_KEY) || "{}") as Record<string, string>;
    if (id === undefined) return rows[key] || "";
    if (id) rows[key] = id;
    else delete rows[key];
    sessionStorage.setItem(EXPORT_KEY, JSON.stringify(rows));
    return id || "";
  } catch {
    return ""; // no session storage (a private window): the export still runs, a reload only loses its progress
  }
}

export function ShowsPage({ topSlot, hosted = false, switcher }: { topSlot?: HTMLElement | null; hosted?: boolean; switcher?: ReactNode }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [routes, setRoutes] = useState<Set<string> | null>(null); // the OLF routes this daemon serves
  const [shows, setShows] = useState<OlfShowRow[]>([]); // GET /olf/shows, for the open screen
  const [recent, setRecent] = useState<string[]>([]);
  const [show, setShow] = useState<OlfShow | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState(""); // a host import's upload percent, then its job: kept until it ends
  const [error, setError] = useState("");
  const [route, setRoute] = useState<Route>({ view: "issues" });
  // The Bible column's episode (COREPRODUC-817): each episode page (storyboard, shots, cut, shot) sets
  // it, so the Bible opens on the episode the person came from; the column's menu picks another.
  const [bibleScope, setBibleScope] = useState<BibleScope>({ episode: "", all: false });
  const routeEp = route.view === "shot" ? route.shot.split("/")[0] : "episode" in route ? route.episode : "";
  useEffect(() => {
    if (routeEp) setBibleScope({ episode: routeEp, all: false });
  }, [routeEp]);
  const showPath = show?.path || "";
  useEffect(() => {
    // Another show starts with its own episode context, not the last show's (CodeRabbit on #846): a
    // refresh or a Bible link in the same show keeps the scope, because the path does not change.
    setBibleScope({ episode: routeEp, all: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the show changes
  }, [showPath]);
  // The detail remembers its shot, so a reload keeps the old one on screen and a new shot never shows it.
  const [detail, setDetail] = useState<{ shot: string; body: OlfShotDetail } | null>(null);
  const [busy, setBusy] = useState<Record<string, RenderKind>>({});
  // The Cut screen: the cut of one episode, what it is doing ("approved", "clip", "export"), the last export.
  const [cut, setCut] = useState<OlfCut | null>(null);
  const [cutBusy, setCutBusy] = useState("");
  // The exports this page follows, one view per show and episode (`key` = "<path>\n<episode>"): the step
  // and start (ms) while it runs ("Rendering… 2:41"), then the files. Each Cut shows only its own, and
  // clip edits (`cutBusy`) never hide it. Bug fixed (first occurrence, 2026-11-18, 1 report,
  // COREPRODUC-693): a 4-minute export showed only "Exporting…", and a reload lost it.
  const [exportViews, setExportViews] = useState<Record<string, ExportView>>({}); // per Cut key: each Cut its own
  const exportViewsRef = useRef(exportViews);
  useEffect(() => {
    exportViewsRef.current = exportViews;
  }, [exportViews]);
  const attempts = useRef(0); // each export a page follows has its own number: an older one never writes a newer view
  const following = useRef(new Set<string>()); // export ids this page polls: one poller per job
  const openCut = useRef(""); // the key of the open Cut, set by an effect
  const alive = useRef(true); // false once the person left Shows: a kept export then waits for their return
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The one previs slot: `key` names its show and episode; the newest request owns it.
  const [previs, setPrevis] = useState<{ key: string; result: OlfPrevis | null; busy: string }>({ key: "", result: null, busy: "" });
  const previsRun = useRef(0);
  const [notice, setNotice] = useState("");
  // The storyboard's batch buttons: dry runs of both batches (jobs and price) for its episode.
  const [batches, setBatches] = useState<Batches | null>(null);
  const [creating, setCreating] = useState(false); // the New show wizard is open
  const [library, setLibrary] = useState<OlfData[]>([]); // the camerawork library of the engine
  const mainRef = useRef<HTMLElement>(null);
  const shotId = route.view === "shot" ? route.shot : null;
  const cutEpisode = route.view === "cut" ? route.episode : null;
  const boardEpisode = route.view === "storyboard" ? route.episode : null;

  // The newest load wins. Bug fixed (first occurrence, 2026-11-13 production crawl, COREPRODUC-642): a
  // new episode showed only after Reload; an older /project answer (a render poll) could land last.
  // A reload (`keepView`) is for the show on screen only: it never replaces a show being opened.
  const openRun = useRef(0);
  const [listKey, setListKey] = useState(0); // a bump loads the open screen's list again
  const deletedPaths = useRef(new Set<string>()); // shows deleted in this page (COREPRODUC-816)
  const [packing, setPacking] = useState(false); // a host Export (.volf) is running
  const [copying, setCopying] = useState(false); // Make a copy of a host's read-only sample is running
  const mounted = useRef(true); // an import that ends after the page left opens nothing
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const shownPath = useRef<string | null>(null);
  const opening = useRef(false);
  useEffect(() => {
    shownPath.current = show?.path ?? null;
  }, [show]);
  /** Load a show; returns true when its answer was shown. `start` is the place a link names. */
  const open = useCallback(async (path: string, keepView = false, start: Route | null = null): Promise<boolean> => {
    if (keepView && (opening.current || path !== shownPath.current)) {
      console.info("[shows] reload skipped: another show is on screen or opening", { path });
      return false;
    }
    const run = ++openRun.current;
    if (!keepView) opening.current = true;
    setLoading(true);
    setError("");
    try {
      const body = await olf<OlfShow>(`/project?path=${encodeURIComponent(path)}`);
      if (run !== openRun.current) {
        console.info("[shows] older load dropped", { path, run });
        return false;
      }
      setShow(body);
      setRecent((rows) => pushRecent(rows, body.path));
      if (!keepView) {
        markClosed(false); // a show the person opens opens again on the next visit
        const known = knownRoute(body, start);
        if (start && !known) setNotice("That place is not in this show. It opens at its start.");
        setRoute(known || firstRoute(body));
      }
      console.info("[shows] opened", {
        path: body.path,
        shots: Object.keys(body.shots).length,
        takes: Object.keys(body.takes).length,
        issues: body.issues.length,
      });
      return true;
    } catch (err) {
      if (run !== openRun.current) return false; // a newer load owns the page
      // With a show open, the open screen (which shows `error`) is hidden, so a reload uses the notice.
      if (keepView) setNotice(message(err));
      else {
        setError(message(err));
        setShow(null);
      }
      return false;
    } finally {
      if (run === openRun.current) {
        setLoading(false);
        opening.current = false;
      }
    }
  }, []);

  useEffect(() => {
    if (recent.length) window.localStorage.setItem(projectKey(RECENT_KEY), JSON.stringify(recent));
  }, [recent]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    // Block body: in new Chromium scrollTo() returns a Promise, and an effect may return only a cleanup.
    mainRef.current?.scrollTo({ top: 0 });
  }, [route]);

  useEffect(() => {
    let live = true;
    void daemonPaths("/vinci-api").then((paths) => {
      if (!live) return;
      setRoutes(paths);
      setAvailable(paths.has("/olf/project"));
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    // The open screen lists the shows; it loads again each time a show closes.
    if (!available || show || !routes?.has("/olf/shows")) return;
    let live = true;
    olf<{ shows: OlfShowRow[] }>(withProject("/shows"))
      .then((body) => live && setShows((body.shows || []).filter((row) => !deletedPaths.current.has(row.path)))) // a list read before a delete must not bring it back
      .catch((err) => console.warn("[shows] list failed", message(err)));
    return () => {
      live = false;
    };
  }, [available, show, routes, listKey]);

  useEffect(() => {
    // A host runs renders after its answer: poll the ones that are still running (after a reload
    // too). A render this page started is polled already (`polling`).
    if (!show) return;
    for (const row of show.renders || []) {
      if (polling.has(row.run_id)) continue;
      setBusy((rows) => ({ ...rows, [row.shot]: row.kind }));
      console.info("[shows] polling a render", row);
      void waitRun(row.run_id)
        .then((done) => setNotice(`Rendered ${andList(done.takes.map(takeName))} for ${row.shot} · ${price(done.total)}`))
        .catch((err) => setNotice(message(err)))
        .finally(() => {
          setBusy(({ [row.shot]: _done, ...rest }) => rest);
          void open(show.path, true);
        });
    }
  }, [show, open]);

  useEffect(() => {
    if (!available) return;
    // The camerawork library ships with the engine, so one read serves each show. An older
    // daemon has no such route: the menu then lists the show's own templates only.
    void olf<{ library: OlfData[] }>("/camerawork")
      .then((body) => setLibrary(body.library || []))
      .catch(() => undefined);
  }, [available]);

  /**
   * Open the show a URL slug names, at the place the URL names: from the show list (a host, or a daemon
   * that lists shows), else from the recent shows. An unknown show leaves the open screen with a notice.
   */
  const linking = useRef(0); // the lookup that is finding a URL's show (0: none); the URL keeps naming it meanwhile
  const lookups = useRef(0);
  const quiet = useRef(false); // the page opened a show by itself: its place replaces the bare `#shows`
  const restoring = useRef(false); // Back or Forward set the place: a place fixed up replaces its entry
  const held = useRef(false); // the show list failed: the URL keeps the link, so a reload can try again
  const openSlug = useCallback(
    async (slug: string, part: string, recentRows: string[]) => {
      const lookup = ++lookups.current;
      const run = openRun.current; // a later Back or open moves it on, and this lookup then stops
      linking.current = lookup;
      let failed = false;
      const listed = routes?.has("/olf/shows")
        ? await olf<{ shows: OlfShowRow[] }>(withProject("/shows")).then((body) => body.shows || []).catch((err) => {
            failed = true;
            console.warn("[shows] list failed for a link", message(err));
            return [] as OlfShowRow[];
          })
        : [];
      const path = [...listed.map((row) => row.path), ...recentRows].find((row) => showKey(row) === slugKey(slug));
      console.info("[shows] url show", { slug, part, found: Boolean(path), failed, stale: run !== openRun.current });
      if (run === openRun.current) {
        if (path) await open(path, false, partRoute(part));
        else {
          setShow(null); // the open screen says why
          restoring.current = false;
          held.current = failed;
          setError(failed ? "Could not load your shows, so this link did not open. Reload the page to try again." : `That show is not in ${currentProject() ? "this project" : "your Studio"}.`);
          if (!failed) setUrlPart("shows", "", true);
        }
      }
      if (linking.current === lookup) linking.current = 0;
    },
    [routes, open],
  );

  useEffect(() => {
    if (!available || !routes) return;
    const rows = parseRecent(window.localStorage.getItem(projectKey(RECENT_KEY)));
    setRecent(rows);
    const { slug, part } = urlShow();
    if (slug) void openSlug(slug, part, rows); // a link or a reload names the show
    // Bug fixed (first occurrence, 2026-11-18 user report, COREPRODUC-700): Close show did not stick;
    // the newest recent show opened again on the next visit. After Close show, nothing opens by itself.
    else if (rows[0] && !window.localStorage.getItem(projectKey(CLOSED_KEY))) {
      quiet.current = true;
      void open(rows[0]).then((shown) => {
        if (!shown) quiet.current = false; // only this automatic open replaces the bare entry
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the engine and its routes are known
  }, [available, routes]);

  // The open show and its place are in the URL: `#shows/lamp-oil-b1b8cc8b/cut/e01` (COREPRODUC-698).
  // Opening a show from its bare link (`#shows/<slug>`), by itself, or by Back fills in the place in place.
  useEffect(() => {
    if (loading || !available) return;
    const { slug, part } = urlShow();
    if (!show) {
      if (!linking.current && !held.current) setUrlPart("shows", ""); // closed, or never opened
      return;
    }
    held.current = false;
    const mine = showSlug(show.path, show.title || folderName(show.path));
    const bare = (slugKey(slug) === showKey(show.path) && !part) || (quiet.current && !slug) || restoring.current;
    quiet.current = false;
    restoring.current = false;
    setUrlPart("shows", `${mine}/${routePart(route)}`, bare);
  }, [show, route, loading, available, error]);

  // Back and Forward: open the show and place the URL names, or the open screen.
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  }, [show]);
  const routeRef = useRef(route); // the place on screen now: a copy of the sample that ends later opens there
  useEffect(() => {
    routeRef.current = route;
  }, [route]);
  useEffect(() => {
    const onPop = () => {
      if (urlParts()[0] !== "shows") return;
      const { slug, part } = urlShow();
      const now = showRef.current;
      held.current = false;
      if (now && slug && showKey(now.path) === slugKey(slug)) {
        const known = knownRoute(now, partRoute(part));
        if (part && !known) setNotice("That place is not in this show. It opens at its start.");
        else setNotice("");
        restoring.current = true;
        return setRoute(known || firstRoute(now));
      }
      openRun.current += 1; // a pending lookup or load is stale now
      linking.current = 0;
      setNotice("");
      if (!slug) return setShow(null);
      restoring.current = true;
      void openSlug(slug, part, parseRecent(window.localStorage.getItem(projectKey(RECENT_KEY))));
    };
    const w = topWindow();
    w.addEventListener("popstate", onPop);
    return () => w.removeEventListener("popstate", onPop);
  }, [openSlug]);

  // Another show or episode: its Cut never shows the previous one's cut while its own loads.
  useEffect(() => {
    setCut(null);
  }, [show?.path, cutEpisode]);

  // Tracks the active show/shot and a shared request generation so late detail refreshes never apply out of order.
  const activeShotRef = useRef({ path: "", shot: "" });
  activeShotRef.current = { path: show?.path || "", shot: shotId || "" };
  const detailGen = useRef(0);

  useEffect(() => {
    // A shot that cannot resolve has no plan; its page shows the engine's reason instead.
    if (!show || !shotId || !show.shots[shotId] || show.shots[shotId].error) return;
    let live = true;
    const gen = ++detailGen.current;
    olf<OlfShotDetail>(`/shot?path=${encodeURIComponent(show.path)}&shot=${encodeURIComponent(shotId)}`)
      .then((body) => live && gen === detailGen.current && setDetail({ shot: shotId, body }))
      .catch((err) => live && gen === detailGen.current && setNotice(message(err)));
    return () => {
      live = false;
    };
  }, [show, shotId]);

  useEffect(() => {
    if (!show || !cutEpisode) return;
    let live = true;
    olf<OlfCut>(`/cut?path=${encodeURIComponent(show.path)}&episode=${encodeURIComponent(cutEpisode)}`)
      .then((body) => live && setCut(body))
      .catch((err) => live && setNotice(message(err)));
    return () => {
      live = false;
    };
  }, [show, cutEpisode]);

  useEffect(() => {
    // A show with errors renders nothing, so it gets no batch plans (they would only repeat the errors).
    if (!show || !boardEpisode || issueCounts(show.issues).errors) return;
    let live = true;
    const plan = (mode: string) =>
      olf<OlfBatch>("/batch", send("POST", { path: show.path, episode: boardEpisode, mode, dry_run: true }));
    Promise.all([plan("stale"), plan("animate")])
      .then(([stale, animate]) => live && setBatches({ episode: boardEpisode, stale, animate }))
      .catch((err) => live && setNotice(message(err)));
    return () => {
      live = false;
    };
  }, [show, boardEpisode]);

  /** Change the cut (use approved takes, or one clip's fields); the route answers with the new cut. */
  async function editCut(job: string, body: Record<string, unknown>) {
    if (!show || !cutEpisode) return;
    setCutBusy(job);
    try {
      setCut(await olf<OlfCut>("/cut", send("PATCH", { path: show.path, episode: cutEpisode, ...body })));
      console.info("[shows] cut", { episode: cutEpisode, ...body });
    } catch (err) {
      setNotice(message(err));
    } finally {
      setCutBusy("");
    }
  }

  /** Make the e-conte sheet, the animatic or the mock render of the open episode ($0). Only the
   * newest request writes the previs slot, and the slot names its show and episode. */
  async function makePrevis(kind: "sheet" | "animatic" | "mock") {
    if (!show || !episode) return;
    const [id, key, run] = [episode.id, `${show.path}\n${episode.id}`, ++previsRun.current];
    /** An older run must not clear a newer one, for this or another episode or show (CodeRabbit, #530). */
    const settle = (result: OlfPrevis | null) => {
      if (previsRun.current === run) setPrevis({ key, result, busy: "" });
    };
    setPrevis({ key, result: null, busy: kind });
    try {
      const body = { path: show.path, episode: id, sheet: kind === "sheet", animatic: kind === "animatic", mock: kind === "mock" };
      const result = await olf<OlfPrevis>("/previs", send("POST", body));
      settle(result);
      const what = { sheet: "E-conte sheet", animatic: "Animatic", mock: "Mock render" }[kind];
      setNotice(`${what} for ${body.episode}: ${result.cuts} cuts · ${runtimeText(result.runtime)} · $0`);
      console.info("[shows] previs", { kind, episode: body.episode, ...result });
    } catch (err) {
      settle(null);
      setNotice(message(err));
    }
  }

  /**
   * Follow a host's export of one show and episode: its step while it runs, then its files. The job
   * id is kept for the tab once, when the host accepts the job, so a reload or another page goes on
   * waiting; it is forgotten only when its result is shown on its own Cut.
   *
   * Args:
   *   key: "<show path>\n<episode>".
   *   start: Starts the export (or waits for a kept one); it reports each answer of the job.
   */
  async function followExport(key: string, start: (onJob: (job: ExportJob) => void) => Promise<unknown>) {
    const episode = key.split("\n")[1];
    const since = Date.now();
    const attempt = ++attempts.current;
    let id = "";
    let reachable = true;
    /** Change this Cut's view only while it is still this attempt's. */
    const mine = (next: (view: ExportView) => ExportView | null) =>
      setExportViews((views) => {
        const view = views[key];
        if (!view || view.attempt !== attempt) return views;
        const { [key]: _old, ...rest } = views;
        const changed = next(view);
        return changed ? { ...rest, [key]: changed } : rest;
      });
    const before = exportViewsRef.current[key]; // a rejected click leaves the view it found
    setExportViews((views) => ({ ...views, [key]: { attempt, stage: "", since, result: null } }));
    try {
      const result = (await start((job) => {
        if (!id) {
          id = job.id; // the first answer: the host accepted the job (later answers never write the id back)
          keptExport(key, id);
          following.current.add(id);
        }
        if (!alive.current) throw new Error("left Shows"); // stop polling; Cut resumes the kept export
        mine((view) => ({ ...view, stage: job.stage || "", since: job.created_at ? Date.parse(job.created_at) : since }));
      })) as OlfExport;
      mine((view) => ({ ...view, result }));
      setNotice(`Exported ${result.files.length} files for ${episode} · ${result.duration.toFixed(1)} s`);
      console.info("[shows] exported", { episode, ...result });
    } catch (err) {
      reachable = !(err instanceof ExportUnreachable);
      if (alive.current) setNotice(message(err));
      mine(() => (id ? null : before || null)); // a rejected click (no job) gives the Cut back its view
    } finally {
      following.current.delete(id);
      // Forget the id only for this job's own outcome, shown on its own Cut; a later visit shows any other.
      if (id && alive.current && reachable && openCut.current === key && keptExport(key) === id) keptExport(key, null);
    }
  }

  /** Export the cut of the open episode: one MP4 for each aspect, with the subtitles, sound, C2PA and OTIO that the user picks. */
  function exportEpisode(aspects: string[], subtitles: boolean, c2pa: boolean, otio: boolean, sound: boolean) {
    if (!show || !cutEpisode) return;
    const body = { path: show.path, episode: cutEpisode, aspects, subtitles, c2pa, otio, sound };
    void followExport(`${show.path}\n${cutEpisode}`, (onJob) => olf<OlfExport>("/export", send("POST", body), onJob));
  }

  // Cut opens on an episode whose export this tab kept (a reload, another page): wait for it again.
  const cutKey = show && cutEpisode ? `${show.path}\n${cutEpisode}` : "";
  const cutView = cutKey ? exportViews[cutKey] : undefined;
  useEffect(() => {
    openCut.current = cutKey;
    const id = cutKey ? keptExport(cutKey) : "";
    if (!id || following.current.has(id)) return;
    console.info("[shows] export resumed", { key: cutKey, id });
    void followExport(cutKey, (onJob) => waitExport(id, onJob));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new show or episode resumes
  }, [cutKey]);

  /** Import a `.volf` package (SPEC.md, Package) as a new show, then open it. */
  async function importShow(file: File) {
    const refused = tooLarge(file.name, file.size, "import"); // the server's limit, before the upload
    if (refused) {
      setError(refused);
      return;
    }
    setLoading(true);
    const run = openRun.current; // a show opened or closed meanwhile moves it on: then do not open
    try {
      type Imported = { path: string; title: string; skipped?: string[] };
      const { path, title, skipped = [] } = directUploads()
        ? await importDirect(file)
        : await olf<Imported>("/import", { method: "POST", body: uploadForm(file) }); // the show joins the tab's project
      // A host keeps only show files (text and media): it names what it left out.
      const left = skipped.length ? ` · ${skipped.length} file${skipped.length === 1 ? "" : "s"} left out (not show files)` : "";
      console.info("[shows] imported", { file: file.name, bytes: file.size, path, stale: run !== openRun.current });
      if (!mounted.current) return;
      setListKey((n) => n + 1); // the list shows the new show even if its first load fails
      if (run !== openRun.current) {
        if (!opening.current) setLoading(false); // a newer load owns the spinner while it runs
        setNotice(`Imported ${title}${left}. It is in Your shows.`);
      } else if (await open(path)) setNotice(`Imported ${title}${left}`);
    } catch (err) {
      console.warn("[shows] import failed", { file: file.name, error: message(err) });
      setError(message(err));
      setLoading(false);
    }
  }

  /** A host import (COREPRODUC-710): the package goes straight to storage, then a worker unpacks it. */
  async function importDirect(file: File): Promise<{ path: string; title: string; skipped?: string[] }> {
    const api = OLF_API.replace(/\/olf$/, "");
    // Shown at once: the first percent comes only when the first 8 MiB piece is stored (a few seconds).
    setProgress(`Uploading ${file.name}… 0%`);
    try {
      const job = await sendDirect<{ export_id: string }>(api, file, "import", (share) => setProgress(`Uploading ${file.name}… ${Math.round(share * 100)}%`));
      setProgress(`Importing ${file.name}. The worker can take a minute or two to start.`);
      console.info("[shows] import queued", { file: file.name, bytes: file.size, id: job.export_id });
      return (await waitExport(job.export_id).catch((err: unknown) => {
        if (!(err instanceof ExportUnreachable)) throw err;
        console.warn("[shows] import status unreachable", { id: job.export_id });
        // Not Cut's words (that resumes episode exports): the import may still finish.
        throw new Error(`Could not reach Vinci for the import of ${file.name}. It may still finish: reload Your shows in a minute before you upload it again.`);
      })) as { path: string; title: string; skipped?: string[] };
    } finally {
      setProgress("");
    }
  }

  /** Host Export (COREPRODUC-699): a worker packs the show as a `.volf`; its link works for 24 hours. */
  async function exportPackage() {
    if (!show) return;
    const { path, title } = show;
    setPacking(true);
    setNotice(`Packing ${title} as one .volf file. The worker can take a minute or two to start.`);
    let id = "";
    try {
      const done = await olf<{ package: { name: string; bytes: number } }>("/export", send("POST", { path, kind: "volf" }), (job) => {
        id ||= job.id; // the first answer carries the export id; the download needs it
      });
      const link = document.createElement("a");
      link.href = `${OLF_API}/package?export=${encodeURIComponent(id)}`;
      link.download = done.package.name;
      link.click();
      console.info("[shows] exported a package", { path, id, ...done.package });
      const { bytes } = done.package;
      const size = bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
      setNotice(`Exported ${done.package.name} (${size}). The download link works for 24 hours.`);
    } catch (err) {
      console.warn("[shows] package export failed", { path, id, error: message(err) });
      setNotice(message(err));
    } finally {
      setPacking(false);
    }
  }

  /**
   * Delete a show on a host (COREPRODUC-816): the host hides it at once and purges it after 14 days.
   * It also leaves the recent list, so the next visit does not try to open it again.
   */
  async function deleteShow(path: string): Promise<boolean> {
    setError("");
    try {
      await olf(`/shows/${encodeURIComponent(path.replace(/^show:/, ""))}`, { method: "DELETE" });
      console.info("[shows] deleted", { path });
      deletedPaths.current.add(path);
      setShows((rows) => rows.filter((row) => row.path !== path));
      setRecent((rows) => {
        const left = rows.filter((row) => row !== path); // the current list, so two deletes keep both out
        window.localStorage.setItem(projectKey(RECENT_KEY), JSON.stringify(left)); // the effect skips an empty list
        return left;
      });
      return true;
    } catch (err) {
      console.warn("[shows] delete failed", { path, error: message(err) });
      setError(message(err));
      return false;
    }
  }

  async function openSample() {
    setLoading(true);
    try {
      const { path } = await olf<{ path: string }>("/sample", send("POST", runBody({})));
      await open(path);
    } catch (err) {
      setError(message(err));
      setLoading(false);
    }
  }

  /**
   * Make a copy of a host's read-only sample: a new show of the person in this project, opened at the
   * same place. The sample itself stays read-only, so a later update of it reaches everyone.
   */
  async function copySample() {
    if (!show || copying) return; // one copy at a time: the Stage card's button stays enabled (CodeRabbit on #858)
    setCopying(true);
    const from = show.path;
    try {
      const { path } = await olf<{ path: string }>("/sample/copy", send("POST", runBody({})));
      // Close show or another show leaves the sample: the copy is in Your shows and does not open. A reload of
      // the sample stays on it, and the copy opens at the place on screen now. A Back or Forward lookup of another
      // show (`linking`) wins too (CodeRabbit on #848, three rounds).
      const stays = mounted.current && shownPath.current === from && !opening.current && linking.current === 0;
      console.info("[shows] copied the sample", { from, path, opens: stays });
      if (!stays) return;
      if (await open(path, false, routeRef.current)) setNotice(`Made a copy of ${show.title}. It is in Your shows, and you can change it.`);
    } catch (err) {
      console.warn("[shows] copy of the sample failed", { error: message(err) });
      setNotice(message(err));
    } finally {
      setCopying(false);
    }
  }

  /** Render one shot; `model` is a person's pick (else routing); `total` is the price they saw. */
  async function render(id: string, kind: RenderKind, yes = false, count = 1, model?: string, total?: number) {
    if (!show) return;
    setBusy((rows) => ({ ...rows, [id]: kind }));
    setNotice("");
    try {
      // A confirmed render sends the price the person saw; the engine stops if the plan costs more.
      const body = { path: show.path, shot: id, kind, yes, count, model, max_total: yes ? total || 0 : undefined };
      const result = await olf<OlfPlan>("/render", send("POST", body));
      const made = andList((result.takes || []).map(takeName));
      setNotice(`Rendered ${made} for ${id} · ${price(result.total)}`);
      console.info("[shows] rendered", { shot: id, kind, count, takes: result.takes, total: result.total });
      await open(show.path, true);
    } catch (err) {
      const text = message(err);
      // A paid render stops before it runs; the shot page shows the price and asks first.
      const paid = text.includes("--yes");
      if (paid) setRoute({ view: "shot", shot: id });
      setNotice(paid ? "This render costs money. Check the price on the shot page, then confirm." : text);
    } finally {
      setBusy(({ [id]: _done, ...rest }) => rest);
    }
  }

  /**
   * Run a batch for the storyboard's episode: one request per job, each bounded by its planned
   * price (their sum is the confirmed total), and the board reloads after each job.
   */
  async function runBatch(mode: "stale" | "animate", yes = false) {
    if (!show || !boardEpisode) return;
    const jobs = readyJobs(batches?.[mode]);
    const path = show.path;
    setNotice("");
    const result = await runJobs(path, jobs, yes, async (done, job) => {
      if (done) await open(path, true); // the finished job shows at once
      setBusy((rows) => {
        const rest = Object.fromEntries(Object.entries(rows).filter(([id]) => !jobs.some((row) => row.shot === id)));
        return job ? { ...rest, [job.shot]: job.kind || "keyframe" } : rest;
      });
      if (job) setNotice(`Rendering ${done + 1} of ${jobs.length}: ${job.shot} · ${job.kind || "keyframe"}…`);
    });
    const made = result.takes.length ? andList(result.takes.map(takeName)) : "nothing";
    setNotice(
      `Rendered ${made} for ${boardEpisode} · ${price(result.total)}` +
        (result.failed.length ? ` · ${result.failed.length} failed: ${result.failed[0].error}` : ""),
    );
    console.info("[shows] batch", { episode: boardEpisode, mode, takes: result.takes, total: result.total, failed: result.failed });
  }

  /**
   * Author the show (vinci_olf.author): edit a shot, add a shot, scene or episode, replace a sheet,
   * add a form. Reloads after the edit and returns the route's answer (null on an error notice).
   */
  async function author<T>(method: "POST" | "PATCH" | "PUT", route: string, body: Record<string, unknown>, done?: (out: T) => string) {
    if (!show) return null;
    try {
      const out = await olf<T>(route, send(method, { path: show.path, ...body }));
      console.info("[shows] authored", method, route, Object.keys(body)); // keys only: images are base64
      // After the reload: the notice and the new item show together. A failed reload keeps its own notice.
      if ((await open(show.path, true)) && done) setNotice(done(out));
      return out;
    } catch (err) {
      setNotice(message(err));
      return null;
    }
  }

  /** Apply line-level edits to the show files (review a take, choose a take), then reload. */
  async function patch(calls: [string, Record<string, unknown>][]) {
    if (!show) return;
    try {
      for (const [path, body] of calls) await olf(path, send("PATCH", { path: show.path, ...body }));
      console.info("[shows] edited", calls);
      await open(show.path, true);
    } catch (err) {
      setNotice(message(err));
    }
  }

  /**
   * Approve a take and choose it (the design outlines approved takes as selected): `select.keyframe`,
   * `select.video` or `select.audio` (the dialogue a cut clip plays as separate sound). Again: draft.
   */
  function approve(take: OlfTake) {
    const shot = take.id.slice(0, take.id.lastIndexOf("/"));
    const on = take.status !== "approved";
    void patch([
      ["/take", { take: take.id, status: on ? "approved" : "draft" }],
      ...(on ? [["/select", { shot, choices: { [take.kind]: takeName(take.id) } }] as [string, Record<string, unknown>]] : []),
    ]);
  }

  /**
   * Close show: drop pending loads and link lookups, so a late answer (a reload after a render, a
   * link) cannot bring the show back, and remember the close for the next visit.
   */
  function closeShow() {
    openRun.current += 1;
    linking.current = 0;
    held.current = false;
    restoring.current = false; // a cancelled Back lookup must not make the next open replace `#shows`
    opening.current = false;
    setLoading(false);
    setNotice("");
    markClosed(true);
    console.info("[shows] closed: the next visit opens no show", { path: show?.path });
    setShow(null);
  }

  // Clear transient action notices when the user navigates between show views (COREPRODUC-836).
  const navigate = (next: Route) => {
    setNotice("");
    setRoute(next);
  };
  // The show's header goes into the Studio top bar (as Canvas puts its view switch there).
  const has = (path: string) => !routes || routes.has(path);
  const top = (node: ReactNode) => (
    <OlfRoutes.Provider value={has}>
      {topSlot
        ? createPortal(
            <ShowTop
              show={show}
              route={route}
              onRoute={navigate}
              onReload={() => show && void open(show.path, true)}
              onClose={closeShow}
              onGuide={show && !show.read_only ? () => window.dispatchEvent(new Event(GUIDE_EVENT)) : undefined}
              onExport={hosted && !show?.read_only ? () => void exportPackage() : undefined}
              exporting={packing}
              onCopy={show?.read_only ? () => void copySample() : undefined}
              copying={copying}
              switcher={switcher}
            />,
            topSlot,
          )
        : null}
      {node}
      {available ? <ShowsGuide show={show} route={route} creating={creating} loading={loading} stage={has("/olf/scene")} /> : null}
    </OlfRoutes.Provider>
  );

  if (available === false) {
    return top(
      <div className="shows-page shows-solo" data-testid="shows-off">
        <EmptyState
          eyebrow="Movie engine"
          title="Shows are off in this daemon"
          copy="The movie engine (vinci-olf) is not installed. Run make install, then restart the daemon."
        />
      </div>,
    );
  }
  if (!show && creating) {
    return top(
      <NewShow
        onCancel={() => setCreating(false)}
        onOpen={async (path, text) => {
          setCreating(false);
          await open(path);
          setNotice(text);
        }}
      />,
    );
  }
  if (!show) {
    return top(
      <OpenShow
        busy={loading}
        status={loading ? progress : ""} // COREPRODUC-710
        ready={available !== null}
        error={error}
        recent={hosted ? [] : recent.filter((path) => !shows.some((row) => row.path === path))}
        shows={shows}
        folders={!hosted}
        onOpen={(path) => void open(path)}
        onSample={() => void openSample()}
        onImport={(file) => void importShow(file)}
        onNew={() => setCreating(true)}
        onDelete={hosted && routes?.has("/olf/shows/{show_id}") ? deleteShow : undefined}
      />,
    );
  }
  const { errors } = issueCounts(show.issues);
  const episodeId = routeEpisode(show, route);
  const episode = show.episodes.find((ep) => ep.id === episodeId);
  const openShot = (id: string) => navigate({ view: "shot", shot: id });
  const openEntry = (id: string) => navigate({ view: "bible", entry: id });
  // The open shot's episode and next shot: its Video step offers Next shot and Open Cut after an approved video.
  const shotEpisode = shotId ? episodeOf(show, shotId) : undefined;
  const shotNext = shotId ? neighbors(shotEpisode, shotId).next : undefined;
  // A shot that left the show (its file was edited away) falls back to its storyboard.
  const view = route.view === "shot" && !show.shots[route.shot] ? "storyboard" : route.view;
  const full = view === "shot" || view === "cut"; // the design gives these pages the full width
  return top(
    // The shot page and the Cut screen have no left panel and use the full width, as in the design.
    <div className={`shows-page${full ? " is-full" : ""}`} data-testid="shows-page">
      {full ? null : (
        <ShowNav
          show={show}
          route={route}
          scope={bibleScope}
          onRoute={navigate}
          onScope={setBibleScope}
          onNewEpisode={async (title, season) => {
            const out = await author<{ episode: string }>("POST", "/episode", { title, season }, (o) => `Added episode ${o.episode.toUpperCase()} · ${title}`);
            if (out) setRoute({ view: "storyboard", episode: out.episode });
          }}
        />
      )}
      <main className="shows-main" ref={mainRef}>
        {notice ? (
          <div className="shows-notice" role="status" data-testid="shows-notice">
            <span>{notice}</span>
            <button type="button" className="olf-x" aria-label="Dismiss" onClick={() => setNotice("")}>
              ×
            </button>
          </div>
        ) : null}
        {errors && view !== "issues" ? (
          <div className="shows-banner" role="alert" data-testid="shows-banner">
            <span>
              This show has {errors} {errors === 1 ? "error" : "errors"}. Render stays off until you fix the files.
            </span>
            <button type="button" className="ghost" onClick={() => navigate({ view: "issues" })}>
              Show issues
            </button>
          </div>
        ) : null}
        {view === "cut" && episode ? (
          <CutView
            show={show}
            cut={cut?.episode === episode.id ? cut : null}
            busy={cutView && !cutView.result ? "export" : cutBusy}
            job={cutView && !cutView.result ? cutView : null}
            result={cutView?.result || null}
            onUseApproved={() => void editCut("approved", { use_approved: true })}
            onClip={(clip, fields) => editCut("clip", { clip, fields })}
            onExport={(aspects, subtitles, c2pa, otio, sound) => void exportEpisode(aspects, subtitles, c2pa, otio, sound)}
            onCueAdded={(text) => {
              setNotice(text);
              void open(show.path, true); // reloads the show, then the cut
            }}
          />
        ) : null}
        {(view === "storyboard" || view === "shots" || view === "cut") && !episode ? (
          <p className="muted">This show has no episodes yet. Add episodes/e01/episode.yaml, then reload.</p>
        ) : null}
        {view === "storyboard" && episode ? (
          <StoryboardView
            show={show}
            episode={episode}
            busy={busy}
            batches={batches?.episode === episode.id ? batches : null}
            locked={errors > 0}
            onBatch={(mode, yes) => void runBatch(mode, yes)}
            onOpenShot={openShot}
            onAddShot={(scene, fields) =>
              // Straight on to the new shot's page only after the reload succeeds; a failed reload keeps its error notice.
              void author<{ shot: string }>("POST", "/shot", { scene, ...fields }, (o) => {
                console.info("[shows] added shot: opening it", { shot: o.shot });
                openShot(o.shot);
                return `Added ${takeName(o.shot)} to ${scene}`;
              })
            }
            onAddScene={(heading) =>
              void author<{ scene: string }>("POST", "/scene", { episode: episode.id, heading }, (o) => `Added scene ${o.scene}`)
            }
            onCast={(scene, characters) =>
              author<{ characters: string[] }>("PATCH", "/scene", { scene, characters }, (o) => `${scene} cast: ${o.characters.length ? andList(o.characters.map((id) => entryName(findEntry(show, id), id))) : "no one"}`)
            }
            previs={previs.key === `${show.path}\n${episode.id}` ? previs : { result: null, busy: "" }}
            onPrevis={(kind) => void makePrevis(kind)}
            onImportScript={async (script) => {
              type Added = { scenes: string[]; locations: string[]; characters: string[] };
              const out = await author<Added>("POST", "/script", { episode: episode.id, script }, (o) =>
                [`Added ${andList(o.scenes)} to ${episode.id.toUpperCase()}`, ...(o.characters.length ? [`add a sheet for ${andList(o.characters)}`] : [])].join(" · "),
              );
              return !!out;
            }}
          />
        ) : null}
        {view === "shots" && episode ? <ShotsTable show={show} episode={episode} onOpenShot={openShot} /> : null}
        {view === "shot" && shotId ? (
          <ShotView
            key={shotId}
            show={show}
            id={shotId}
            detail={detail?.shot === shotId ? detail.body : null}
            busy={busy[shotId]}
            locked={errors > 0}
            onRender={(kind, yes, count, model, total) => void render(shotId, kind, yes, count, model, total)}
            onApprove={approve}
            onReject={(take) =>
              void patch([["/take", { take: take.id, status: take.status === "rejected" ? "draft" : "rejected" }]])
            }
            onOpenEntry={openEntry}
            library={library}
            onEdit={(fields) => author("PATCH", "/shot", { shot: shotId, fields })}
            onCamerawork={(template) => author("POST", "/camerawork", { shot: shotId, template })}
            onExplain={(take) => olf<OlfStaleCause>(`/stale?path=${encodeURIComponent(show.path)}&take=${encodeURIComponent(take)}`)}
            onKeep={(take) => void author("POST", "/keep", { take }, () => `Kept ${takeName(take)}: it is fresh until an input changes again`)}
            onCopy={show.read_only ? () => void copySample() : undefined}
            onNextShot={shotNext ? () => openShot(shotNext) : undefined}
            onOpenCut={shotEpisode ? () => navigate({ view: "cut", episode: shotEpisode.id }) : undefined}
            // Throws the engine's words: the shot page shows them under the field it refused.
            // Reloads shot detail before resolving so ShotDirection stays busy until active/lines refresh.
            onDirection={async (fields) => {
              const reqPath = show.path;
              const reqShot = shotId;
              await olf("/shot/direction", send("PATCH", { path: reqPath, shot: reqShot, ...fields }));
              await open(reqPath, true);
              const gen = ++detailGen.current;
              try {
                const body = await olf<OlfShotDetail>(`/shot?path=${encodeURIComponent(reqPath)}&shot=${encodeURIComponent(reqShot)}`);
                if (gen === detailGen.current && activeShotRef.current.path === reqPath && activeShotRef.current.shot === reqShot) {
                  setDetail({ shot: reqShot, body });
                }
              } catch (err) {
                console.warn("[shows] detail reload after direction failed", err);
              }
            }}
            onStoryboard={(draw, n, pin) =>
              draw().then(
                (drawn) => {
                  const [data, clip] = typeof drawn === "string" ? [drawn, null] : [drawn.frame, drawn];
                  if (n === undefined) {
                    return author("POST", "/storyboard", { shot: shotId, data }, () => "Saved the 3D pill frame: the next keyframe of this shot gets it as its layout");
                  }
                  const video = clip ? { video: clip.video, video_raw: clip.raw } : {}; // a reference render's pin video
                  return author("POST", "/scene/use", { shot: shotId, n, frame: data, pin, ...video }, () =>
                    clip ? `Used try ${n}: its frame, pins and pin video are this shot's layout and reference` : `Used try ${n}: its frame and pins are this shot's keyframe layout`,
                  );
                },
                (err) => {
                  console.error("[shows] pill frame not drawn", err); // e.g. no WebGL, or three.js did not load
                  setNotice(`Could not draw the 3D pill frame: ${message(err)}. Try again.`);
                },
              )
            }
          />
        ) : null}
        {route.view === "bible" ? (
          <BibleView
            key={route.entry}
            show={show}
            id={route.entry}
            library={library}
            onOpenEntry={openEntry}
            onAddSheet={async (data) =>
              (await author<{ sheet: string }>("POST", "/sheet", { entry: route.entry, data, add: true }, (o) => `Added ${o.sheet}`))?.sheet || null
            }
            onReplaceSheet={(data, sheet) =>
              void author<{ file: string }>("POST", "/sheet", { entry: route.entry, data, sheet }, (o) =>
                `Replaced ${o.file.split("/").pop()}. Takes that used the old sheet are stale.`,
              )
            }
            onCloneVoice={async (name, sample) =>
              !!(await author<{ voice: string }>("POST", "/voice/clone", { character: route.entry, name, sample, consent: true }, () => `Cloned ${name}. It is the voice now; dialogue takes in the old voice are stale.`))
            }
            onSetVoice={(voice_id, name) =>
              void author<{ voice: string }>("POST", "/voice", { character: route.entry, voice_id, name }, () => `${name} is the voice now. Dialogue takes in the old voice are stale.`)
            }
            onAddForm={(fields) =>
              void author<{ form: string }>("POST", "/form", { entry: route.entry, ...fields }, (o) => `Added form ${o.form}`)
            }
            onEdit={(method, path, body, notice) => void author<Record<string, unknown>>(method, path, body, notice)}
            onSaveSource={async (text) => !!(await author<{ file: string }>("PUT", "/source", { entry: route.entry, text }, (o) => `Saved ${o.file}`))}
          />
        ) : null}
        {view === "issues" ? <IssuesView show={show} /> : null}
      </main>
    </div>
  );
}

function OpenShow({
  busy,
  ready,
  error,
  status,
  recent,
  shows,
  folders,
  onOpen,
  onSample,
  onImport,
  onNew,
  onDelete,
}: {
  busy: boolean;
  ready: boolean;
  error: string;
  /** What a long step is doing (an upload's percent), shown while `busy`. */
  status: string;
  recent: readonly string[];
  /** `GET /olf/shows`. */
  shows: readonly OlfShowRow[];
  /** Shows are folders on this computer (a local daemon), so a path opens one. */
  folders: boolean;
  onOpen: (path: string) => void;
  onSample: () => void;
  /** A `.volf` package the person picked: `POST /olf/import`. */
  onImport: (file: File) => void;
  onNew: () => void;
  /** A host can delete its shows (`DELETE /olf/shows/{id}`); true when it did. */
  onDelete?: (path: string) => Promise<boolean>;
}) {
  const [path, setPath] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [armed, setArmed] = useState(""); // the show whose Delete was clicked once
  const [deleted, setDeleted] = useState("");
  useEffect(() => {
    // A press outside any Delete disarms it. Blur alone is not enough: Safari does not focus a clicked
    // button, so it sends no blur (CodeRabbit on #844).
    if (!armed) return;
    const outside = (ev: PointerEvent) => {
      if (!(ev.target instanceof Element && ev.target.closest(".show-card-delete"))) setArmed("");
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [armed]);
  const [removing, setRemoving] = useState(""); // the show whose delete is in flight: no card opens meanwhile
  async function remove(row: { path: string; title: string }) {
    setArmed("");
    setDeleted(""); // a refused delete must not keep the last one's line
    setRemoving(row.path);
    try {
      if (await onDelete?.(row.path)) setDeleted(`Deleted ${row.title}.`);
    } finally {
      setRemoving("");
    }
  }
  function submit(ev: FormEvent) {
    ev.preventDefault();
    if (path.trim()) onOpen(path.trim());
  }
  // One grid: recent folders outside the shows folder first (local only), then `GET /olf/shows`, last changed first.
  const cards = [
    ...recent.map((row) => ({ path: row, title: folderName(row), note: row })),
    ...shows.map((row) => ({ path: row.path, title: row.title, note: updatedText(row.updated_at) })),
  ];
  const shown = matchShows(cards, query);
  const buttons = (
    <>
      <button className="run" type="button" disabled={busy || !ready} onClick={onNew} data-testid="shows-new">
        New show
      </button>
      <button className="ghost" type="button" disabled={busy || !ready} onClick={onSample} data-testid="shows-open-sample">
        {busy ? "Opening…" : "Open the sample show"}
      </button>
      <OlfOnly path="/olf/import">
        <button className="ghost" type="button" disabled={busy || !ready} onClick={() => picker.current?.click()} data-testid="shows-import">
          Import show
        </button>
        <input
          ref={picker}
          type="file"
          accept=".volf,.zip"
          hidden
          data-testid="shows-import-file"
          onChange={(ev) => {
            const file = ev.target.files?.[0];
            ev.target.value = ""; // the same file can be picked again
            if (file) onImport(file);
          }}
        />
      </OlfOnly>
      {/* Opens the Shows guide again from step 1, also after Skip guide or Finish. */}
      <button className="ghost" type="button" onClick={() => window.dispatchEvent(new Event(GUIDE_EVENT))} title="Show the step-by-step Shows guide again" data-testid="shows-guide-open">
        Guide
      </button>
    </>
  );
  const folderForm = folders ? (
    <form className="shows-path" onSubmit={submit}>
      <input
        value={path}
        onChange={(ev) => setPath(ev.target.value)}
        placeholder="/path/to/my-show"
        aria-label="Show folder"
        data-testid="shows-path"
      />
      <button className="ghost" type="submit" disabled={busy || !ready || !path.trim()}>
        Open folder
      </button>
    </form>
  ) : null;
  return (
    <div className={`shows-page shows-solo${cards.length ? " shows-home" : ""}`} data-testid="shows-open">
      {cards.length ? (
        // A person with shows sees them first; 100 shows fit as a grid, with a search past 8.
        <>
          <header className="olf-head">
            <div>
              <p className="eyebrow">Shows</p>
              <h1>Your shows · {cards.length}</h1>
            </div>
            <div className="olf-head-actions">{buttons}</div>
          </header>
          {cards.length > 8 || folders ? (
            <div className="shows-home-tools">
              {cards.length > 8 ? (
                <input
                  type="search"
                  value={query}
                  onChange={(ev) => setQuery(ev.target.value)}
                  placeholder={`Search ${cards.length} shows…`}
                  aria-label="Search shows"
                  data-testid="shows-search"
                />
              ) : null}
              {folderForm}
            </div>
          ) : null}
          <div className="shows-grid" data-testid="shows-grid">
            {shown.map((row) => (
              <div key={row.path} className="show-card-wrap">
                <button type="button" className="show-card" title={row.title} disabled={busy || Boolean(removing)} onClick={() => onOpen(row.path)}>
                  <strong>{row.title}</strong>
                  <span>{row.note}</span>
                </button>
                {onDelete && row.path.startsWith("show:") ? (
                  // Two clicks, as Remove in the bible: the first arms it, the second deletes.
                  <button
                    type="button"
                    className={armed === row.path ? "ghost olf-small olf-danger show-card-delete" : "ghost olf-small show-card-delete"}
                    disabled={busy || Boolean(removing)}
                    onClick={() => (armed === row.path ? void remove(row) : setArmed(row.path))}
                    onBlur={() => setArmed("")}
                    aria-label={armed === row.path ? `Delete ${row.title} now` : `Delete ${row.title}`}
                    data-testid="shows-delete"
                  >
                    {removing === row.path ? "Deleting…" : armed === row.path ? "Delete show" : "Delete"}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
          {!shown.length ? (
            <p className="muted" data-testid="shows-no-match">
              No show matches &ldquo;{query.trim()}&rdquo;.
            </p>
          ) : null}
        </>
      ) : (
        <EmptyState
          eyebrow="Shows"
          title="Build the world once. Render every episode."
          copy="Write the show bible once: characters, places, props and style. Vinci renders every shot from it on any model, and shows you which takes are out of date when the bible changes."
          actions={
            <div className="shows-open-actions">
              {buttons}
              {folderForm}
            </div>
          }
          hint={
            folders
              ? "A show is a folder in the Open Lore Format, with project.yaml at the top. The sample is a short anime show called Tidewatch."
              : // A host keeps the shows in its storage, not in folders on this computer.
                "A show keeps its bible, episodes and shots together. The sample is Lamp Oil: two finished scenes with voices and subtitles, and one scene to animate. It opens read-only; Make a copy to change it."
          }
        />
      )}
      {status || deleted ? (
        <p className="olf-small-text" role="status" data-testid="shows-status">
          {status || deleted}
        </p>
      ) : null}
      {error ? (
        <p className="shows-error" role="alert" data-testid="shows-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
