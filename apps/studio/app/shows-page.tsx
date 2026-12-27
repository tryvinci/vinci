"use client";

import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { daemonPathsStrict } from "../lib/daemon-routes";
import { currentProject, projectKey, runBody, uploadForm, withProject } from "../lib/projects";
import {
  CLOSED_KEY,
  OLF_API,
  RECENT_KEY,
  type OlfBatchJob,
  type OlfCut,
  type OlfData,
  type OlfExport,
  type OlfPlan,
  type OlfPrevis,
  type OlfShotDetail,
  type OlfShow,
  type OlfShowRow,
  fileUrl,
  type OlfStaleCause,
  type OlfTake,
  type RenderKind,
  andList,
  directOn,
  entryName,
  episodeGroups,
  episodeOf,
  episodeRoute,
  findEntry,
  folderName,
  issueCounts,
  matchShows,
  neighbors,
  parseRecent,
  price,
  markMissing,
  partRoute,
  pushRecent,
  routePart,
  shotLabel,
  shotTitle,
  showSlug,
  slugKey,
  showKey,
  readyJobs,
  runtimeText,
  takeName,
  updatedText,
} from "../lib/shows";
import { type ExportJob, ExportUnreachable, OlfRoutes, message, olf, planBatch, polling, runJobs, send, waitExport, waitRun } from "./shows-api";
import { setUrlPart, topWindow, urlParts } from "./url-part";
import { ActivityButton, ActivityPanel, useActivity, usePhone, useWide } from "./shows-activity";
import { AddDialogs, type Adding, type Batches, type RunBatch } from "./shows-add";
import { BibleView, IssuesView } from "./shows-bible";
import { OlfOnly, focusHeading } from "./shows-parts";
import { type ActivityRow, activityRoute } from "../lib/shows-activity";
import { directUploads, sendDirect, tooLarge } from "../lib/upload";
import { CutView, type PrevisKind } from "./shows-cut";
import { DirectView } from "./shows-direct";
import { GridCard, ShowGrids } from "./shows-grids";
import { type Step, directTop, groupOf, reviewTone } from "../lib/shows-grids";
import { type BibleScope, type Route, ShowNav, ShowTop, routeEpisode } from "./shows-nav";
import { GUIDE_EVENT, ShowsGuide } from "./shows-guide";
import { NewShow } from "./shows-setup";
import { ShotView } from "./shows-shot";
import { ShotsTable, StoryboardView } from "./shows-storyboard";
import { EmptyState } from "./ui/empty-state";
import "./shows.css";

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

/**
 * Where a show opens: on its top grid (`directTop`), with Activity beside it, as in the prototype (COREPRODUC-953,
 * and since COREPRODUC-971 also a show with no video). On a website, on the Storyboard of its first episode. A
 * show whose files have errors and no episode opens on the issues page. A `direct` link that the show cannot
 * open opens the grid of its episode, else of the first one.
 */
function firstRoute(show: OlfShow, link: Route | null = null): Route {
  const episode = episodeGroups(show)[0]?.episodes[0]?.id;
  if (!directOn()) return episode ? episodeRoute(episode) : { view: "issues" };
  if (!episode && issueCounts(show.issues).errors) return { view: "issues" };
  if (link?.view === "direct" && episode) return episodeRoute(show.episodes.some((ep) => ep.id === link.episode) ? link.episode : episode);
  return directTop(show);
}

/**
 * The place a link names, if the show has it (an episode or shot that is gone opens the first place).
 *
 * Args:
 *   active: The episode on screen now: `direct` with no episode opens it (else the first episode).
 */
function knownRoute(show: OlfShow, route: Route | null, active = ""): Route | null {
  if (!route) return null;
  // The grids above an episode (flag-gated, as `direct`): a season the show does not have is an unknown place.
  if (route.view === "seasons" || route.view === "season") {
    const first = episodeGroups(show)[0]?.episodes[0]?.id;
    if (!first) return directOn() ? directTop(show) : null; // no episodes: the empty grid
    if (!directOn()) return episodeRoute(first);
    return route.view === "seasons" || groupOf(show, { season: route.season }) ? route : null;
  }
  // `direct` alone opens the top level of the show: its seasons, a season's episodes, or the one episode's shots.
  if (route.view === "direct" && !route.episode && !route.at && !route.thread && directOn()) return directTop(show);
  if (route.view === "direct") {
    const has = (id: string) => show.episodes.some((ep) => ep.id === id);
    const first = has(active) ? active : episodeGroups(show)[0]?.episodes[0]?.id;
    // A thread is not tied to its place: when that is gone, the page looks for the thread.
    const episode = route.thread && !has(route.episode) ? first : route.episode || first;
    if (!episode || !has(episode)) return null;
    if (!directOn()) return episodeRoute(episode); // a website: the episode's Storyboard
    // A shot the show does not have is an unknown place, as in the editor (the notice says so).
    if (!route.at || route.at === "cut" || route.at === "thread" || show.shots[route.at]) return { ...route, episode };
    return route.thread ? { ...route, episode, at: "" } : null;
  }
  if (route.view === "shot") return show.shots[route.shot] ? route : null;
  if (route.view === "bible") return route.entry === "style" || findEntry(show, route.entry) ? route : null;
  if (route.view === "storyboard" || route.view === "shots" || route.view === "cut") {
    if (!episodeGroups(show).some((group) => group.episodes.some((ep) => ep.id === route.episode))) return null;
    return directOn() && route.view !== "cut" ? episodeRoute(route.episode) : route; // an old link: the grid of the episode (COREPRODUC-971)
  }
  return route;
}

/** The answer of `POST /olf/script`, and what the notice says about it. */
type ScriptAdded = { scenes: string[]; locations: string[]; characters: string[] };
const scriptAdded = ({ scenes, characters }: ScriptAdded, episode: string): string =>
  [`Added ${scenes.length} ${scenes.length === 1 ? "scene" : "scenes"} to ${episode.toUpperCase()}`, ...(characters.length ? [`add a sheet for ${andList(characters)}`] : [])].join(" · ");

/** The show slug and the place in it that the URL names (`#shows/lamp-oil-b1b8cc8b/cut/e01`). */
function urlShow(): { slug: string; part: string } {
  const [page, rest] = urlParts();
  const [slug, ...part] = page === "shows" ? rest.split("/") : [""];
  return { slug: slug || "", part: part.join("/") };
}

/**
 * Shows: the OLF movie engine in the Studio. The director's grids are the home of a show; its editor (the bible,
 * which locks the look, the shot page, which draws keyframes and renders video from the chosen one, and the
 * Cut) is laid out as the Claude Design editor. A website has the Storyboard in place of the grids (`directOn`).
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
const RETRY_MS = 3000; // between two asks while the daemon does not answer
const NO_ANSWER = "Vinci does not answer. This page continues when it is back.";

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
  // The Bible column's episode (COREPRODUC-817): each episode page (its grid, cut, shot) sets
  // it, so the Bible opens on the episode the person came from; the column's menu picks another.
  const [bibleScope, setBibleScope] = useState<BibleScope>({ episode: "", all: false });
  const routeEp = route.view === "shot" ? route.shot.split("/")[0] : "episode" in route ? route.episode : "";
  const routeEpRef = useRef(routeEp); // the episode on screen, for a `direct` link with no episode
  routeEpRef.current = routeEp;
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
  // The renders at work, by show and shot. Bug fixed (first occurrence, since 2026-11-08, found in the review of
  // COREPRODUC-971, 0 reports): they had only the ID of the shot, which two shows can share (`e01/s01/sh010`), so a
  // render of one show marked a card of the other one.
  const [renders, setRenders] = useState<Record<string, RenderKind>>({});
  const rendering = useRef(renders); // the same, for a batch that is at work
  rendering.current = renders;
  /** Mark the render of a shot that starts (its kind) or ended (null). */
  const mark = (path: string, shot: string, kind: RenderKind | null) =>
    setRenders(({ [`${path}\n${shot}`]: _old, ...rest }) => (kind ? { ...rest, [`${path}\n${shot}`]: kind } : rest));
  const busy = useMemo(() => {
    const here = `${show?.path}\n`;
    return Object.fromEntries(Object.entries(renders).flatMap(([key, kind]) => (key.startsWith(here) ? [[key.slice(here.length), kind]] : [])));
  }, [renders, show?.path]); // of the show on screen, by shot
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
  // The batch buttons of an episode's grid (a website: its Storyboard): dry runs of both (jobs and price).
  const [planned, setPlanned] = useState<(Batches & { key: string }) | null>(null);
  const [adding, setAdding] = useState<Adding>(""); // the dialog that adds to the show, on a director's grid
  const [creating, setCreating] = useState(false); // the New show wizard is open
  const [library, setLibrary] = useState<OlfData[]>([]); // the camerawork library of the engine
  const mainRef = useRef<HTMLElement>(null);
  const shotId = route.view === "shot" ? route.shot : null;
  const cutEpisode = route.view === "cut" ? route.episode : null;
  // The Cut editor and the director view read the same saved cut (the director view never edits it).
  const reviewEpisode = route.view === "cut" || route.view === "direct" ? route.episode : null;
  const boardEpisode = route.view === "storyboard" || (route.view === "direct" && !route.at) ? route.episode : null;
  const boardKey = `${show?.path}\n${boardEpisode}`;
  const batches = planned?.key === boardKey ? planned : null; // never the plans of another show's episode
  const page = `${show?.path}\n${routePart(route)}`;
  const visit = useMemo(() => Symbol(page), [page]); // a new one each time that a person comes to a page
  const dialog = useRef({ adding, visit }); // the dialog that is open now, for a write that ends later
  dialog.current = { adding, visit };

  // The newest load wins. Bug fixed (first occurrence, 2026-11-13 production crawl, COREPRODUC-642): a
  // new episode showed only after Reload; an older /project answer (a render poll) could land last.
  // A reload (`keepView`) is for the show on screen only: it never replaces a show being opened.
  const openRun = useRef(0);
  const lastLoad = useRef<Promise<boolean>>(Promise.resolve(true)); // the newest load: an approval waits for it
  const reloadError = useRef(""); // why the last reload (`keepView`) failed, else "": a failed write adds it to its alert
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
  /**
   * Load a show; returns true when its answer was shown. `start` is the place a link names. `quiet`: a reload
   * that the page makes by itself and tries again, so a failure goes to the log and no notice moves the page.
   */
  const load = useCallback(async (path: string, keepView = false, start: Route | null = null, quiet = false): Promise<boolean> => {
    if (keepView && (opening.current || linking.current || path !== shownPath.current)) {
      console.info("[shows] reload skipped: another show is on screen or opening", { path });
      return false;
    }
    const run = ++openRun.current;
    if (keepView) reloadError.current = "";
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
        const known = knownRoute(body, start, routeEpRef.current);
        if (start && !known) setNotice("That place is not in this show. It opens at its start.");
        // `direct` resolved to its episode (or to a Storyboard, flag off): that place replaces the link's entry.
        if (start && known && routePart(known) !== routePart(start)) restoring.current = true;
        setRoute(known || firstRoute(body, start));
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
      if (keepView) {
        reloadError.current = message(err);
        console.warn("[shows] reload failed", { path, quiet, error: message(err) });
        if (!quiet) setNotice(message(err));
      } else {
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
  const open = useCallback((...args: Parameters<typeof load>) => (lastLoad.current = load(...args)), [load]);

  useEffect(() => {
    if (recent.length) window.localStorage.setItem(projectKey(RECENT_KEY), JSON.stringify(recent));
  }, [recent]);

  useEffect(() => {
    // In the director view a notice stays until Dismiss: one that went away by itself moved Approve under the
    // pointer with no input (review round 4 of #894).
    if (!notice || route.view === "direct") return;
    const timer = window.setTimeout(() => setNotice(""), 7000);
    return () => window.clearTimeout(timer);
  }, [notice, route.view]);
  // Dismiss gives the focus back to where it was when the notice came, else to the page (review round 3 of #894).
  const beforeNotice = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const now = document.activeElement;
    if (notice && now instanceof HTMLElement && now !== document.body && !now.closest(".shows-notices")) beforeNotice.current = now;
  }, [notice]);
  function dismiss() {
    setNotice("");
    const back = beforeNotice.current?.isConnected ? beforeNotice.current : mainRef.current;
    if (back === mainRef.current && back) back.tabIndex = -1;
    back?.focus({ preventScroll: true });
  }

  useEffect(() => {
    // Block body: in new Chromium scrollTo() returns a Promise, and an effect may return only a cleanup.
    mainRef.current?.scrollTo({ top: 0 });
    setAdding(""); // a dialog belongs to its page
  }, [show?.path, routePart(route)]);
  // A shot that left the show (its file was edited away): its episode takes its place.
  useEffect(() => {
    if (show && shotId && !show.shots[shotId]) navigate(knownRoute(show, episodeRoute(shotId.split("/")[0])) || firstRoute(show), true);
  }, [show, shotId]);

  useEffect(() => {
    let live = true;
    let timer = 0;
    // Bug fixed (first occurrence, final review of the director view, 2026-12-23, COREPRODUC-927): a reload
    // while the daemon was down said that Shows are off, or lost the place. The page now asks until it answers,
    // then loads again: the rest of the Studio did not start either.
    const ask = () =>
      daemonPathsStrict("/vinci-api").then(
        (paths) => {
          if (!live) return;
          if (timer) return window.location.reload();
          setRoutes(paths);
          setAvailable(paths.has("/olf/project"));
        },
        () => {
          if (!live) return;
          setError(NO_ANSWER);
          timer = window.setTimeout(ask, RETRY_MS);
        },
      );
    void ask();
    return () => {
      live = false;
      window.clearTimeout(timer);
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
      mark(show.path, row.shot, row.kind);
      console.info("[shows] polling a render", row);
      void waitRun(row.run_id)
        .then((done) => setNotice(`Rendered ${andList(done.takes.map(takeName))} for ${row.shot} · ${price(done.total)}`))
        .catch((err) => setNotice(message(err)))
        .finally(() => {
          mark(show.path, row.shot, null);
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
  const [switching, setSwitching] = useState(false); // Back or Forward to another show: its lookup runs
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
        if (path) {
          const shown = await open(path, false, partRoute(part));
          if (!shown && failed && openRun.current === run + 1) {
            held.current = true; // the daemon is down: a recent show, but no answer
            setError(NO_ANSWER);
          }
        } else {
          setShow(null); // the open screen says why
          opening.current = false; // a load this link replaced left the open screen busy (review of COREPRODUC-879)
          setLoading(false);
          restoring.current = false;
          held.current = failed;
          setError(failed ? NO_ANSWER : `That show is not in ${currentProject() ? "this project" : "your Studio"}.`);
          if (!failed) setUrlPart("shows", "", true);
        }
      }
      if (linking.current === lookup) linking.current = 0;
      if (lookup === lookups.current) setSwitching(false);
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

  // The daemon was down for the link, which is still in the URL: load the page again when the show list answers.
  useEffect(() => {
    if (!error || show || creating) return;
    const timer = window.setInterval(() => {
      if (!held.current || linking.current) return;
      const back = () => held.current && !linking.current && (console.info("[shows] the daemon answers again: loading the page"), window.location.reload());
      void olf(withProject("/shows")).then(back, () => undefined);
    }, RETRY_MS);
    return () => window.clearInterval(timer);
  }, [error, show, creating]);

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
  // The place on screen before this one, read while the next one renders: a grid gives its card the focus.
  const before = useRef<Route | null>(null);
  const shown = useRef<Route | null>(null);
  if (shown.current !== route) [before.current, shown.current] = [shown.current, route];
  // The page that a thread's own page goes back to (COREPRODUC-872): the last one of this show that is no thread page.
  const from = useRef<{ path?: string; route: Route }>({ route });
  useEffect(() => {
    routeRef.current = route;
    if (route.view !== "direct" || route.at !== "thread") from.current = { path: show?.path, route };
  }, [route, show?.path]);
  useEffect(() => {
    const onPop = () => {
      if (urlParts()[0] !== "shows") return;
      const { slug, part } = urlShow();
      const now = showRef.current;
      held.current = false;
      if (now && slug && showKey(now.path) === slugKey(slug)) {
        if (linking.current || opening.current) {
          // Back while another show was being found or loaded (review round 2 of #894): that lookup stops here.
          console.info("[shows] back to the show on screen: the switch stops", { path: now.path });
          openRun.current += 1;
          lookups.current += 1;
          linking.current = 0;
          opening.current = false;
          setLoading(false);
          setSwitching(false);
        }
        const known = knownRoute(now, partRoute(part), routeEpRef.current);
        if (part && !known) setNotice("That place is not in this show. It opens at its start.");
        else setNotice("");
        restoring.current = true;
        return setRoute(known || firstRoute(now, partRoute(part)));
      }
      openRun.current += 1; // a pending lookup or load is stale now
      linking.current = 0;
      setNotice("");
      if (!slug) {
        opening.current = false;
        setLoading(false);
        return setShow(null);
      }
      restoring.current = true;
      setSwitching(true);
      void openSlug(slug, part, parseRecent(window.localStorage.getItem(projectKey(RECENT_KEY))));
    };
    const w = topWindow();
    w.addEventListener("popstate", onPop);
    return () => w.removeEventListener("popstate", onPop);
  }, [openSlug]);

  // Another show or episode: its Cut never shows the previous one's cut while its own loads.
  const [cutError, setCutError] = useState(""); // why GET /olf/cut failed: the page offers Try again
  const [cutTry, setCutTry] = useState(0); // a bump loads the cut again
  const cutNow = useRef(cut); // the newest cut, also between an answer and its render
  cutNow.current = cut;
  const cutTurn = useRef<Promise<unknown>>(Promise.resolve()); // cut changes go one after another
  useEffect(() => {
    setCut(null);
    setCutError("");
  }, [show?.path, reviewEpisode]);

  // Tracks the active show/shot and a shared request generation so late detail refreshes never apply out of order.
  const activeShotRef = useRef({ path: "", shot: "" });
  activeShotRef.current = { path: show?.path || "", shot: shotId || "" };
  const detailGen = useRef(0);
  /** A load that follows each change failed. The words of the change stay: "Try again" in their place would mean the change. */
  const loadFailed = (what: string) => (err: unknown) => {
    console.warn(`[shows] ${what} did not load`, message(err));
    setNotice((now) => now || message(err));
  };

  useEffect(() => {
    // A shot that cannot resolve has no plan; its page shows the engine's reason instead.
    if (!show || !shotId || !show.shots[shotId] || show.shots[shotId].error) return;
    let live = true;
    const gen = ++detailGen.current;
    olf<OlfShotDetail>(`/shot?path=${encodeURIComponent(show.path)}&shot=${encodeURIComponent(shotId)}`)
      .then((body) => live && gen === detailGen.current && setDetail({ shot: shotId, body }))
      .catch((err) => live && gen === detailGen.current && loadFailed("shot")(err));
    return () => {
      live = false;
    };
  }, [show, shotId]);

  useEffect(() => {
    if (!show || !reviewEpisode) return;
    let live = true;
    olf<OlfCut>(`/cut?path=${encodeURIComponent(show.path)}&episode=${encodeURIComponent(reviewEpisode)}`)
      .then((body) => {
        if (!live) return;
        setCut(markMissing(show, body));
        setCutError("");
      })
      .catch((err) => {
        if (!live) return;
        // Bug fixed (review round 1 of #894): a failed load left "Loading the cut…" with no way out.
        console.warn("[shows] cut did not load", { episode: reviewEpisode, error: message(err) });
        setCutError(message(err));
        // The page says it in place when it has no cut to show (COREPRODUC-880): a notice went away after 7 s.
        if (routeRef.current.view !== "direct" && cutNow.current) setNotice(message(err));
      });
    return () => {
      live = false;
    };
  }, [show, reviewEpisode, cutTry]);

  useEffect(() => {
    if (!boardEpisode) setPlanned(null); // the next visit asks again: the page in between can render what they name
    // A show with errors renders nothing, so it gets no batch plans (they would only repeat the errors).
    if (!show || !boardEpisode || issueCounts(show.issues).errors) return;
    let live = true;
    Promise.all([planBatch(show.path, boardEpisode, "stale"), planBatch(show.path, boardEpisode, "animate")])
      .then(([stale, animate]) => live && setPlanned({ key: boardKey, stale, animate }))
      .catch((err) => live && loadFailed("batch plans")(err));
    return () => {
      live = false;
    };
  }, [show, boardEpisode]);

  /** Load the cut again after a failure. */
  function retryCut() {
    setCutError("");
    setCutTry((n) => n + 1);
  }

  /**
   * Change the cut (use approved takes, or one clip's fields); the route answers with the new cut.
   * Each change names the revision it was made on, so the host refuses it when an agent or another
   * tab changed the cut (HTTP 409). A quick second change waits, so it has the first one's revision.
   *
   * Returns:
   *   "" when it is saved, else why not. The color panel and a proposal's card say that themselves (job "grade"), with no notice.
   */
  function editCut(job: string, body: Record<string, unknown>) {
    const turn = cutTurn.current.then(async () => {
      if (!show || !reviewEpisode) return "No cut is open";
      const revision = cutNow.current?.episode === reviewEpisode ? cutNow.current.revision : undefined;
      setCutBusy(job);
      try {
        const next = markMissing(show, await olf<OlfCut>("/cut", send("PATCH", { path: show.path, episode: reviewEpisode, revision, ...body })));
        cutNow.current = next;
        setCut(next);
        if (next.notes?.length) setNotice(next.notes.join(" "));
        console.info("[shows] cut", { episode: reviewEpisode, revision: next.revision, notes: next.notes, ...body });
        return "";
      } catch (err) {
        console.warn("[shows] cut change refused", { episode: reviewEpisode, revision, error: message(err), ...body });
        if (job !== "grade") setNotice(message(err));
        retryCut(); // it may have changed: show the one that is there now
        return message(err);
      } finally {
        setCutBusy("");
      }
    });
    cutTurn.current = turn;
    return turn;
  }

  /** Make the e-conte sheet, the animatic or the mock render of the open episode ($0). Only the
   * newest request writes the previs slot, and the slot names its show and episode. */
  async function makePrevis(kind: PrevisKind) {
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
    mark(show.path, id, kind);
    setNotice("");
    try {
      // A confirmed render sends the price the person saw; the engine stops if the plan costs more.
      const body = { path: show.path, shot: id, kind, yes, count, model, max_total: yes ? total || 0 : undefined };
      const result = await olf<OlfPlan>("/render", send("POST", body));
      const made = andList((result.takes || []).map(takeName));
      const said = `Rendered ${made} for ${id} · ${price(result.total)}`;
      setNotice(said);
      console.info("[shows] rendered", { shot: id, kind, count, takes: result.takes, total: result.total });
      // These words stay when the reload fails: without them the person renders, and pays, again.
      if (!(await reload(show.path)) && reloadError.current) setNotice(`${said}, but the show did not reload: ${reloadError.current}`);
    } catch (err) {
      const text = message(err);
      // A paid render stops before it runs; the shot page shows the price and asks first.
      const paid = text.includes("--yes");
      if (paid) setRoute({ view: "shot", shot: id });
      setNotice(paid ? "This render costs money. Check the price on the shot page, then confirm." : text);
      // Its take can be there: an answer can stop half way after the render. The render buttons wait for it.
      await open(show.path, true, null, true);
    } finally {
      mark(show.path, id, null);
    }
  }

  /**
   * Run a batch for the episode on screen: one request per job, each bounded by its planned
   * price (their sum is the confirmed total), and the grid reloads after each job.
   *
   * Bug fixed (first occurrence, since 2026-11-09, found in the review of COREPRODUC-971, 0 reports): the plan
   * can be older than the show. A shot that the editor, an agent or another window rendered since then was
   * rendered, and paid, again. Now the engine plans again before each job. A job that is not in the plan any
   * more, or whose shot this page renders at that moment, is left out, and the notice at the end counts it.
   */
  const runBatch: RunBatch = async (batch, yes) => {
    if (!show || !boardEpisode) return;
    const { path } = show;
    const jobs = readyJobs(batch);
    let left = 0; // the jobs that are left out
    let mine = ""; // the shot that this batch marks as busy
    const working = (job: OlfBatchJob | null) => {
      if (mine) mark(path, mine, null);
      mine = job?.shot || "";
      if (job) mark(path, job.shot, job.kind || "keyframe");
    };
    setNotice("");
    const result = await runJobs(path, jobs, yes, async (done, job) => {
      if (done) await open(path, true); // the finished job shows at once
      const taken = !!job && job.shot !== mine && !!rendering.current[`${path}\n${job.shot}`]; // its editor renders it now
      working(taken ? null : job); // before the plan: a second press finds the buttons off
      if (!job) return;
      const now = taken ? [] : readyJobs(await planBatch(path, boardEpisode, batch.mode));
      if (!now.some((row) => row.shot === job.shot && row.kind === job.kind)) {
        left += 1;
        return false;
      }
      setNotice(`Rendering ${done + 1} of ${jobs.length}: ${shotTitle(show, job.shot)} · ${job.kind || "keyframe"}…`);
    });
    const made = result.takes.length;
    setNotice(
      made || result.failed.length
        ? `Rendered ${made} ${made === 1 ? "take" : "takes"} for ${boardEpisode.toUpperCase()} · ${price(result.total)}` +
            (result.failed.length ? ` · ${result.failed.length} failed: ${result.failed[0].error}` : "") +
            (left ? ` · ${left} left out: ${left === 1 ? "it" : "they"} changed in the meantime` : "")
        : `Nothing rendered: ${boardEpisode.toUpperCase()} changed in the meantime.`,
    );
    console.info("[shows] batch", { episode: boardEpisode, mode: batch.mode, asked: jobs.length, takes: result.takes, total: result.total, failed: result.failed, left });
  };

  /**
   * Author the show (vinci_olf.author): edit a shot, add a shot, scene or episode, replace a sheet,
   * add a form. Reloads after the edit and returns the route's answer (null on an error notice).
   */
  async function author<T>(method: "POST" | "PATCH" | "PUT", route: string, body: Record<string, unknown>, done?: (out: T) => string) {
    if (!show) return null;
    try {
      return await write(method, route, body, done);
    } catch (err) {
      setNotice(message(err));
      return null;
    }
  }

  /** `author` for a dialog, which shows the engine's words itself: it throws them. */
  async function write<T>(method: "POST" | "PATCH" | "PUT", route: string, body: Record<string, unknown>, done?: (out: T) => string): Promise<T> {
    const path = show?.path || "";
    const out = await olf<T>(route, send(method, { path, ...body }));
    console.info("[shows] authored", method, route, Object.keys(body)); // keys only: images are base64
    // After the reload: the notice and the new item show together.
    const shown = await reload(path);
    const lost = reloadError.current;
    const said = shown ? done?.(out) : lost && `Saved, but the show did not reload: ${lost}`;
    if (said) setNotice(said);
    return out;
  }

  /**
   * Load the show again after an edit, and wait for the newest load of it: another one (an approval, Reload, the
   * page's own) can replace this one.
   *
   * Returns:
   *   True when the edit is on screen; false when the show did not load (`reloadError`) or another one is there.
   */
  async function reload(path: string): Promise<boolean> {
    reloadError.current = ""; // a reload that is skipped (another show opens) must not report an old error
    let shown = await open(path, true);
    for (let seen: Promise<boolean> | null = null; !opening.current && seen !== lastLoad.current; ) shown = await (seen = lastLoad.current);
    return shown && shownPath.current === path;
  }

  /**
   * Run a write of a dialog of the grids. When it is refused, the dialog shows why. Bug fixed before release (review
   * of COREPRODUC-971): a person who closed the dialog, or left its page, was not told. Then the notice says it.
   *
   * Args:
   *   run: The write. `waits()`: the dialog is still open, and the person did not leave its page since the press.
   */
  async function ofDialog<T>(kind: Adding, run: (waits: () => boolean) => Promise<T>): Promise<T> {
    const waits = () => dialog.current.adding === kind && dialog.current.visit === visit;
    try {
      return await run(waits);
    } catch (err) {
      if (!waits()) setNotice(`The ${kind} was not added: ${message(err)}`);
      throw err;
    }
  }

  /**
   * `write` for a dialog of the grids, which closes then. Bug fixed before release (review of COREPRODUC-971): after a
   * done write whose reload failed it stayed open with an empty form and no word, so a person could add it again.
   *
   * Args:
   *   done: As for `write`; `waits`: as for `ofDialog`. When it is false, the page stays where the person is.
   */
  const add = <T,>(kind: Adding, route: string, body: Record<string, unknown>, done: (out: T, waits: boolean) => string) =>
    ofDialog(kind, async (waits) => {
      await write<T>("POST", route, body, (out) => done(out, waits()));
      if (waits()) setAdding("");
    });

  /** A new episode opens, empty: its page has the ways to add shots. `waits`: see `add`. */
  const episodeAdded = (title: string, o: { episode: string }, waits = true) => {
    if (waits) navigate(episodeRoute(o.episode));
    return waits && directOn() ? "" : `Added episode ${o.episode.toUpperCase()} · ${title}`; // its grid has the title as its heading
  };

  /** Load the show and the shot's detail again after a direction edit: ShotDirection stays busy until both are new. */
  async function reloadShot(path: string, shot: string) {
    await open(path, true);
    const gen = ++detailGen.current;
    try {
      const body = await olf<OlfShotDetail>(`/shot?path=${encodeURIComponent(path)}&shot=${encodeURIComponent(shot)}`);
      if (gen === detailGen.current && activeShotRef.current.path === path && activeShotRef.current.shot === shot) setDetail({ shot, body });
    } catch (err) {
      console.warn("[shows] detail reload after direction failed", err);
    }
  }

  /**
   * Apply line-level edits to the show files (review a take, choose a take), then reload.
   *
   * Args:
   *   calls: `[route, body]` PATCH edits, in order; the first failure stops the rest.
   *   director: The director view's Approve: the page reloads after a failed write too (an earlier edit of
   *     the list may have landed), and the caller shows the error. Editor callers keep the dev behaviour:
   *     a failed edit is a notice, and only a done edit reloads (review round 3 of #894).
   *
   * Returns:
   *   The error of a failed write, else "" (`reloadError` then says if the reload after it failed).
   */
  async function patch(calls: [string, Record<string, unknown>][], director = false): Promise<string> {
    if (!show) return "";
    const { path } = show;
    let failed = "";
    try {
      for (const [route, body] of calls) await olf(route, send("PATCH", { path, ...body }));
      console.info("[shows] edited", calls);
    } catch (err) {
      failed = message(err);
      console.warn("[shows] edit failed", { routes: calls.map(([route]) => route), error: failed });
      if (!director) {
        setNotice(failed);
        return failed;
      }
    }
    // Approve stays off until the newest load ends (bug fixed, first occurrence in the last review of #894, never
    // in production: Approve came back over the old state, and a second press sent the writes again).
    await reload(path);
    return failed;
  }

  /**
   * Approve a take and choose it (the design outlines approved takes as selected): `select.keyframe`,
   * `select.video` or `select.audio` (the dialogue a cut clip plays as separate sound). Again: draft.
   */
  function approve(take: OlfTake) {
    if (take.status === "approved") return void patch([["/take", { take: take.id, status: "draft" }]]);
    void patch(approveCalls(take));
  }

  /**
   * The edits that approve a take and choose it for its shot, without a choice the files already say. The
   * choice goes first: when the second write fails, the shot still reads "Unapproved take" (bug fixed, first
   * occurrence in the last review of #894, never in production: it read "Approved" with the old take in use).
   * The approval is always sent, with `renew`: a decision on an approved take (Use v1, Keep v1) writes a new
   * `approved_at`, so a draft from before it no longer reopens the shot (COREPRODUC-884).
   */
  function approveCalls(take: OlfTake): [string, Record<string, unknown>][] {
    const shot = take.id.slice(0, take.id.lastIndexOf("/"));
    const name = takeName(take.id);
    return [
      ...(show?.shots[shot]?.select?.[take.kind] === name ? [] : [["/select", { shot, choices: { [take.kind]: name } }] as [string, Record<string, unknown>]]),
      ["/take", { take: take.id, status: "approved", renew: true }],
    ];
  }

  // The director view's approvals that run, by "<show path>\n<shot>": every Approve of that shot waits
  // until the write and the reload after it end (bugs fixed in review round 1 of #894: a press in the
  // reload window, or Use v1 while v2 was written, sent a second /take + /select).
  const approving = useRef(new Set<string>());
  // The last approval that failed (or whose reload failed: `reload`), by "<show path>\n<shot>".
  const [slip, setSlip] = useState({ key: "", text: "", reload: false });
  const noSlip = { key: "", text: "", reload: false };
  // "The show did not reload" ends with any load. Bug fixed before release (2 of 6 test runs, 2026-12-23): the
  // page's own reload (COREPRODUC-874) overtook the press on Try again, and the alert stayed.
  useEffect(() => setSlip((old) => (old.reload ? noSlip : old)), [show]); // eslint-disable-line react-hooks/exhaustive-deps -- noSlip is a constant
  const [, setApprovals] = useState(0); // a write that starts or ends draws the button again

  /**
   * Approve a take and choose it, from the director view (COREPRODUC-850). Unlike `approve`, it sets
   * an approved take back to draft only with `withdraw` (Withdraw approval in the ⋯ menu, COREPRODUC-927), and
   * it ignores a press while an approval of the same shot runs.
   */
  async function approveTake(take: OlfTake, withdraw = false) {
    if (!show) return;
    const shot = take.id.slice(0, take.id.lastIndexOf("/"));
    const key = `${show.path}\n${shot}`;
    const name = takeName(take.id);
    const calls: [string, Record<string, unknown>][] = withdraw ? [["/take", { take: take.id, status: "draft" }]] : approveCalls(take);
    if (approving.current.has(key)) {
      console.info("[shows] direct approve skipped", { take: take.id, running: approving.current.has(key) });
      return;
    }
    approving.current.add(key);
    setApprovals((n) => n + 1);
    setSlip(noSlip); // a new approval clears the last one's alert
    try {
      // The feedback sits in the shot's decision slot ("✓ Approved v2", or this alert), not in a toast over
      // the header (review round 3 of #894); a failed reload is part of the alert, not a second notice.
      const failed = await patch(calls, true);
      const lost = reloadError.current;
      if (lost) setNotice((now) => (now === lost ? "" : now));
      // A done write whose reload failed says so too: the page still shows the old state (review round 4 of #894).
      const said = failed ? `Could not ${withdraw ? "withdraw the approval of" : "approve"} ${name} · ${shotLabel(shot)}: ${failed}` : `${withdraw ? "Withdrew the approval of" : "Approved"} ${name}`;
      if (failed || lost) setSlip({ key, text: lost ? `${said}, but the show did not reload: ${lost}` : said, reload: Boolean(lost) });
      console.info("[shows] direct approve done", { take: take.id, withdraw, failed, lost });
    } finally {
      approving.current.delete(key); // only after the reload: the button then shows what the files say
      setApprovals((n) => n + 1);
    }
  }

  /** Try again after an approval whose reload failed: load the show again; the alert goes when it loads. */
  async function reloadAfterApprove() {
    if (!show) return;
    console.info("[shows] direct reload again", { path: show.path });
    await open(show.path, true);
    const lost = reloadError.current;
    if (lost) setNotice((now) => (now === lost ? "" : now)); // the slot's alert says it already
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
    setSwitching(false);
    setNotice("");
    markClosed(true);
    console.info("[shows] closed: the next visit opens no show", { path: show?.path });
    setShow(null);
  }

  // Clear transient action notices when the user navigates between show views (COREPRODUC-836).
  const navigate = (next: Route, replace = false) => {
    if (replace) restoring.current = true;
    setNotice("");
    setSlip(noSlip);
    setRoute(next);
  };
  // The show's header goes into the Studio top bar (as Canvas puts its view switch there).
  const has = (path: string) => !routes || routes.has(path);
  // Another show opens: neither the top bar nor the page keeps the previous one under the new link. Bug fixed (first
  // occurrence 2026-12-21, review of #894, COREPRODUC-879): its Storyboard, Cut and Shot page stayed, and took clicks.
  const switchingShow = switching || (loading && opening.current);
  // Activity (COREPRODUC-864) is a column beside the open screen and each director page. A thread's own page has it
  // unless it is on a phone, where it would cover the thread; a shot and the full cut have it when the window is wide,
  // so their picture stays in view. A page keeps its layout while another show opens.
  const activityOn = directOn() && Boolean(routes?.has("/olf/activity"));
  const column = useRef(true);
  const phone = usePhone();
  const wide = useWide();
  const grid = route.view === "seasons" || route.view === "season";
  if (!switchingShow) column.current = show ? grid || (route.view === "direct" && (!route.at || (route.at === "thread" ? !phone : wide))) : !creating;
  const opens = useCallback(() => opening.current || linking.current > 0, []);
  const activity = useActivity(activityOn, show?.path || "", column.current, show ? routePart(route) : creating ? "new" : "list", opens);
  /** Open a thread where it was written, or on its own page (`activityRoute`); Back returns to this page. */
  const openThread = (row: ActivityRow) => {
    const next = activityRoute(row);
    console.info("[activity] open", { show: row.show, place: routePart(next) });
    if (row.show === show?.path) return navigate(knownRoute(show, next, routeEp) || next);
    setNotice("");
    setUrlPart("shows", `${showSlug(row.show, row.show_title)}/${routePart(next)}`); // a Back step of its own, which a place fixed up replaces
    void open(row.show, false, next);
  };
  const top = (node: ReactNode) => (
    <OlfRoutes.Provider value={has}>
      {topSlot
        ? createPortal(
            <ShowTop
              show={switchingShow ? null : show}
              route={route}
              onRoute={navigate}
              onReload={() => show && void open(show.path, true)}
              onClose={closeShow}
              onAdd={show && !show.read_only ? setAdding : undefined}
              onGuide={show && !show.read_only ? () => window.dispatchEvent(new Event(GUIDE_EVENT)) : undefined}
              onExport={hosted && !show?.read_only ? () => void exportPackage() : undefined}
              exporting={packing}
              onCopy={show?.read_only ? () => void copySample() : undefined}
              copying={copying}
              switcher={switchingShow ? null : switcher}
              activity={activityOn ? <ActivityButton activity={activity} /> : undefined}
            />,
            topSlot,
          )
        : null}
      {activityOn ? (
        <div className="olf-activity-wrap">
          {node}
          <ActivityPanel activity={activity} show={switchingShow ? null : show} onOpen={openThread} />
        </div>
      ) : (
        node
      )}
      {available ? <ShowsGuide show={switchingShow ? null : show} route={route} creating={creating} loading={loading || switchingShow} stage={has("/olf/scene")} /> : null}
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
  if (switchingShow) {
    return top(
      <div className="shows-page shows-solo" role="status" data-testid="shows-switching">
        <p className="muted">Opening the show…</p>
      </div>,
    );
  }
  const { errors } = issueCounts(show.issues);
  const episodeId = routeEpisode(show, route);
  const episode = show.episodes.find((ep) => ep.id === episodeId);
  // A new episode joins the season on screen; the first one of a show, its last season.
  const newSeason = (show.episodes.length ? (route.view === "season" ? route.season : groupOf(show, { episode: episodeId })?.season?.id) : show.seasons?.at(-1)?.id) || null;
  const openShot = (id: string) => navigate({ view: "shot", shot: id });
  const openEntry = (id: string) => navigate({ view: "bible", entry: id });
  // The open shot's episode and next shot: its Video step offers Next shot and Open Cut after an approved video.
  const shotEpisode = shotId ? episodeOf(show, shotId) : undefined;
  const shotNext = shotId ? neighbors(shotEpisode, shotId).next : undefined;
  const { view } = route;
  const full = view === "shot" || view === "cut" || view === "direct" || grid; // the design gives these pages the full width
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
          onNewEpisode={(title, season) => void author<{ episode: string }>("POST", "/episode", { title, season }, (o) => episodeAdded(title, o))}
        />
      )}
      <main className="shows-main" ref={mainRef}>
        {/* A live region that stays in the page, so a notice set into it is read out (a region added with its
            text in it is not read reliably). */}
        <div className="shows-notices">
          <div className={notice ? "shows-notice" : undefined}>
            <div className="shows-notice-text" role="status">
              {notice ? <span data-testid="shows-notice">{notice}</span> : null}
            </div>
            {/* Outside the live regions, so "Dismiss" is never read out with the notice. */}
            {notice ? (
              <button type="button" className="olf-x" aria-label="Dismiss" onClick={dismiss} data-testid="shows-notice-dismiss">
                <span aria-hidden>×</span>
              </button>
            ) : null}
          </div>
        </div>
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
            error={cutError}
            onRetry={retryCut}
            busy={cutView && !cutView.result ? "export" : cutBusy}
            job={cutView && !cutView.result ? cutView : null}
            result={cutView?.result || null}
            onUseApproved={() => void editCut("approved", { use_approved: true })}
            onClip={(clip, fields) => editCut("clip", { clip, fields })}
            onGrade={(clip, grade) => editCut("grade", { clip, fields: { grade } })}
            copying={copying}
            onCopy={show.read_only ? () => void copySample() : undefined}
            onExport={(aspects, subtitles, c2pa, otio, sound) => void exportEpisode(aspects, subtitles, c2pa, otio, sound)}
            previs={previs.key === `${show.path}\n${episode.id}` ? previs : { result: null, busy: "" }}
            onPrevis={(kind) => void makePrevis(kind)}
            onCueAdded={(text) => {
              setNotice(text);
              void open(show.path, true); // reloads the show, then the cut
            }}
          />
        ) : null}
        {route.view === "seasons" || route.view === "season" ? (
          <ShowGrids
            key={`${show.path}\n${routePart(route)}`}
            show={show}
            route={route}
            came={before.current}
            busy={busy}
            onRoute={navigate}
            onRefresh={async () => approving.current.size === 0 && open(show.path, true, null, true)}
            onAdd={show.read_only ? undefined : () => setAdding("episode")}
          />
        ) : null}
        {route.view === "direct" && episode ? (
          <DirectView
            key={`${show.path}\n${route.at === "thread" ? route.thread : episode.id}`} // another show, episode or thread page starts with its own focus and takes
            show={show}
            episode={episode}
            at={route.at}
            going={route}
            from={from.current.path === show.path ? from.current.route : undefined}
            cut={cut?.episode === episode.id ? cut : null}
            cutError={cutError}
            busy={busy}
            pending={(shot) => approving.current.has(`${show.path}\n${shot}`)}
            failed={(shot) => (slip.key === `${show.path}\n${shot}` ? slip.text : "")}
            onDismiss={() => setSlip(noSlip)}
            onReload={slip.reload ? () => void reloadAfterApprove() : undefined}
            copying={copying}
            onRoute={navigate}
            onLost={setNotice}
            onApprove={(take) => void approveTake(take)}
            onWithdraw={(take) => void approveTake(take, true)}
            onRetryCut={retryCut}
            onGrade={(clip, grade) => editCut("grade", { clip, fields: { grade } })}
            onTake={(clip, take) => editCut("grade", { clip, fields: { take } })}
            onRefresh={async () => approving.current.size === 0 && open(show.path, true, null, true)} // an approval loads the show itself
            onCopy={show.read_only ? () => void copySample() : undefined}
            batches={batches}
            locked={errors > 0}
            onBatch={runBatch}
            onAdd={show.read_only ? undefined : setAdding}
          />
        ) : null}
        {(grid || boardEpisode) && directOn() && !show.read_only ? (
          <AddDialogs
            key={`add ${page}`} // another page starts with empty forms
            open={adding}
            show={show}
            episode={boardEpisode ? episode : undefined}
            season={newSeason}
            onClose={() => setAdding("")}
            onScene={async (heading) => (await ofDialog("shot", () => write<{ scene: string }>("POST", "/scene", { episode: boardEpisode, heading }))).scene}
            onCast={(scene, characters) => ofDialog("shot", () => write("PATCH", "/scene", { scene, characters }))}
            onShot={(scene, fields) =>
              add<{ shot: string }>("shot", "/shot", { scene, ...fields }, (o, waits) => {
                if (waits) {
                  openShot(o.shot); // straight on to the editor of the new shot
                  window.setTimeout(() => focusHeading(mainRef.current), 0); // the dialog that had the focus is gone
                }
                return `Added ${takeName(o.shot)} to ${scene}`;
              })
            }
            onScript={(script) => add<ScriptAdded>("script", "/script", { episode: boardEpisode, script }, (o) => scriptAdded(o, boardEpisode || ""))}
            onEpisode={(title, season) => add<{ episode: string }>("episode", "/episode", { title, season }, (o, waits) => episodeAdded(title, o, waits))}
          />
        ) : null}
        {(view === "storyboard" || view === "shots" || view === "cut" || view === "direct") && !episode ? (
          <p className="muted">This show has no episodes yet. Add episodes/e01/episode.yaml, then reload.</p>
        ) : null}
        {view === "storyboard" && episode ? (
          <StoryboardView
            show={show}
            episode={episode}
            busy={busy}
            batches={batches}
            locked={errors > 0}
            onBatch={runBatch}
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
            onImportScript={async (script) => !!(await author<ScriptAdded>("POST", "/script", { episode: episode.id, script }, (o) => scriptAdded(o, episode.id)))}
          />
        ) : null}
        {view === "shots" && episode ? <ShotsTable show={show} episode={episode} onOpenShot={openShot} /> : null}
        {view === "shot" && shotId && show.shots[shotId] ? (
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
            // Both throw the engine's words: the shot page shows them under the field it refused.
            onDirection={async (fields) => {
              await olf("/shot/direction", send("PATCH", { path: show.path, shot: shotId, ...fields }));
              await reloadShot(show.path, shotId);
            }}
            onSceneCast={async (characters) => {
              await olf("/scene", send("PATCH", { path: show.path, scene: shotId.slice(0, shotId.lastIndexOf("/")), characters }));
              await olf("/shot/direction", send("PATCH", { path: show.path, shot: shotId, characters: null })); // the shot takes the scene's again
              await reloadShot(show.path, shotId);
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
  // A show card is the card of every level: the still of its first episode, its facts, a step for each episode.
  const facts = (row: OlfShowRow) => {
    const { seasons = 0, episodes = 0, shots = 0 } = row;
    const n = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
    const size = row.episodes === undefined ? "" : seasons > 1 ? `${n(seasons, "season")} · ${n(episodes, "episode")}` : episodes > 1 ? n(episodes, "episode") : n(shots, "shot");
    return [size, updatedText(row.updated_at)].filter(Boolean).join(" · ");
  };
  const cards = [
    ...recent.map((row) => ({ path: row, title: folderName(row), note: row, still: "", steps: [] as Step[] })),
    ...shows.map((row) => ({ path: row.path, title: row.title, note: facts(row), still: row.still || "", steps: (row.steps || []).map((state, i) => ({ id: String(i), tone: reviewTone(state), weight: 1 })) })),
  ];
  const shown = matchShows(cards, query);
  const buttons = (
    <>
      {/* The two ways to start: the guide's first step rings both, so its card covers neither (COREPRODUC-970). */}
      <span className="shows-start" data-guide="shows-start">
        <button className="run" type="button" disabled={busy || !ready} onClick={onNew} data-testid="shows-new">
          New show
        </button>
        <button className="ghost" type="button" disabled={busy || !ready} onClick={onSample} data-testid="shows-open-sample">
          {busy ? "Opening…" : "Open the sample show"}
        </button>
      </span>
      <OlfOnly path="/olf/import">
        <button className="ghost" type="button" disabled={busy || !ready} onClick={() => picker.current?.click()} data-testid="shows-import">
          Import show
        </button>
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
      {/* Outside the two pages below. Bug fixed (2026-12-26, COREPRODUC-972): a list of shows that arrived while the
          file dialog was open replaced this field, and the picked file was lost with no message. */}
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
                <GridCard
                  className="show-card"
                  name={row.title}
                  title={row.title}
                  facts={row.note}
                  still={row.still ? { src: fileUrl(row.path, row.still) } : null}
                  placeholder="No still yet"
                  steps={row.steps}
                  label={`${row.title} · ${row.note}`}
                  disabled={busy || Boolean(removing)}
                  onOpen={() => onOpen(row.path)}
                  testId="show-card"
                />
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
