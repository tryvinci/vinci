"use client";

import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { daemonPathsStrict } from "../lib/daemon-routes";
import { currentProject, projectHref, projectKey, runBody, uploadForm, withProject } from "../lib/projects";
import {
  CLOSED_KEY,
  HOME_EVENT,
  NEW_THREAD,
  OLF_API,
  RECENT_KEY,
  type OlfBatch,
  type OlfBatchJob,
  type OlfEpisode,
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
  episodeShots,
  findEntry,
  folderName,
  issueCounts,
  looseErrors,
  matchShows,
  neighbors,
  openErrors,
  parseRecent,
  price,
  markMissing,
  partRoute,
  pushRecent,
  routePart,
  shotLabel,
  shotRoute,
  shotTitle,
  showSlug,
  slugKey,
  showFacts,
  showKey,
  readyJobs,
  runtimeText,
  takeName,
  takesOf,
  threadRoute,
  undrawn,
  updatedText,
} from "../lib/shows";
import { coded, inWords, level, movieScenes, small, thing } from "../lib/shows-words";
import type { OlfCast, PlanState, PlanWork } from "./shows-plan";
import { StartPage, draftOf } from "./shows-start";
import { ShowPicker } from "./shows-pick";
import { type PickRow, type ThreadKey, onMac, pickRows, threadKey } from "../lib/shows-new-thread";
import { More, moveDraft } from "./shows-threads";
import { type ExportJob, ExportUnreachable, OlfRoutes, message, olf, planBatch, polling, runJobs, send, waitExport, waitRun } from "./shows-api";
import { plainError } from "./ui/plain-text";
import { setUrlPart, topWindow, urlParts } from "./url-part";
import { ActivityButton, ActivityPanel, useActivity, usePhone, useWide } from "./shows-activity";
import { AddDialogs, type Adding, type Batches, NEW_SCENE, type RunBatch } from "./shows-add";
import { BibleView, IssuesView } from "./shows-bible";
import { OlfOnly, focusHeading } from "./shows-parts";
import { type ActivityRow, activityRoute } from "../lib/shows-activity";
import { plainShots, shotNumber } from "../lib/shows-assets";
import { directUploads, sendDirect, tooLarge } from "../lib/upload";
import { CutView, type Previs, type PrevisKind } from "./shows-cut";
import { DirectView } from "./shows-direct";
import { ExportDialog } from "./shows-export";
import { GridCard, ShowGrids } from "./shows-grids";
import { stepTrail, worldEntry, worldRoute } from "../lib/shows-world";
import { type Step, directTop, groupOf, reviewTone } from "../lib/shows-grids";
import { type BibleScope, type Route, ShowNav, ShowTop, routeEpisode } from "./shows-nav";
import { GUIDE_EVENT, ShowsGuide } from "./shows-guide";
import { NewShow } from "./shows-setup";
import { type ShotTools, ShotView } from "./shows-shot";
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
 * show whose files have errors and no episode opens on World (a website: the issues page). A `direct` link that the show cannot
 * open opens the grid of its episode, else of the first one.
 */
function firstRoute(show: OlfShow, link: Route | null = null): Route {
  const episode = episodeGroups(show)[0]?.episodes[0]?.id;
  if (!directOn()) return episode ? episodeRoute(episode) : { view: "issues" };
  if (show.start) return threadRoute(show.start); // a draft: its talk and its plan (COREPRODUC-1013)
  if (!episode && issueCounts(show.issues).errors) return worldRoute();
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
  // A scene of a movie: another show has no page for it, so its film opens (the agent can change the template).
  if (route.view === "direct" && route.scene) {
    const { scene, ...film } = route;
    if (!show.episodes.some((ep) => ep.scenes.some((one) => one.id === scene))) return null;
    if (!movieScenes(show).some((one) => one.id === scene)) return knownRoute(show, film, active);
  }
  if (route.view === "direct" && route.thread === NEW_THREAD && directOn()) return route;
  if (route.view === "direct") {
    const has = (id: string) => show.episodes.some((ep) => ep.id === id);
    const first = has(active) ? active : episodeGroups(show)[0]?.episodes[0]?.id;
    // A thread is not tied to its place: when that is gone, the page looks for the thread.
    const episode = route.thread && !has(route.episode) ? first : route.episode || first;
    if (route.at === "world" && directOn()) return !route.entry || worldEntry(show, route.entry) ? { ...route, episode: episode || "" } : route.thread ? { ...threadRoute(route.thread), episode: episode || "" } : null;
    if (route.at === "thread" && !show.episodes.length && directOn()) return { ...route, episode: "" }; // a new show, before its first episode
    if (!episode || !has(episode)) return null;
    if (!directOn()) return episodeRoute(episode); // a website: the episode's Storyboard
    // A shot the show does not have is an unknown place (the notice says so).
    if (!route.at || route.at === "cut" || route.at === "thread" || show.shots[route.at]) return { ...route, episode };
    return route.thread ? { ...route, episode, at: "" } : null;
  }
  if (route.view === "shot") return show.shots[route.shot] ? shotRoute(route.shot) : null; // an old link: the director's page (COREPRODUC-1012)
  // The old pages of the bible and of the issues: World has their work (COREPRODUC-1024).
  if (directOn() && route.view === "issues") return worldRoute();
  if (directOn() && route.view === "bible") {
    const entry = worldEntry(show, route.entry);
    return entry || findEntry(show, route.entry) ? worldRoute(entry) : null; // a camera preset has no page
  }
  if (route.view === "bible") return route.entry === "style" || findEntry(show, route.entry) ? route : null;
  if (route.view === "storyboard" || route.view === "shots" || route.view === "cut") {
    if (!episodeGroups(show).some((group) => group.episodes.some((ep) => ep.id === route.episode))) return null;
    if (!directOn()) return route;
    return route.view === "cut" ? { view: "direct", episode: route.episode, at: "cut" } : episodeRoute(route.episode); // an old link: the full cut or the grid (COREPRODUC-971, 1023)
  }
  return route;
}

/** The addresses of the New show page (`#shows/new`), and of its form. */
const NEW_SHOW = "new";
const BY_HAND = "new/by-hand";
/** The New show page that an address names, or "": a website has no address for it. */
const newPage = (slug: string, part: string) => (!directOn() || slug !== NEW_SHOW ? "" : part ? "form" : "talk");

/** In the place of an episode, for a show that has none yet. */
const NO_EPISODE: OlfEpisode = { id: "", scenes: [] };

/** The answer of `POST /olf/script`, and what the notice says about it. */
type ScriptAdded = { scenes: string[]; locations: string[]; characters: string[] };
const scriptAdded = ({ scenes, characters }: ScriptAdded, episode: string): string =>
  [`Added ${scenes.length} ${scenes.length === 1 ? "scene" : "scenes"} to ${episode}`, ...(characters.length ? [`add a sheet for ${andList(characters)}`] : [])].join(" · ");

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
  // Bug fixed (found in the review of COREPRODUC-1012, 0 reports): a page that loaded again during a slow render forgot
  // it, and offered the same paid render again. The engine names the renders that run (`show.renders`), also the ones of
  // another window; the director's pages load the show again when one starts or ends (`useThreads`).
  const busy = useMemo(() => {
    const here = `${show?.path}\n`;
    const local = (show?.renders || []).flatMap((row) => (row.run_id ? [] : [[row.shot, row.kind]]));
    return Object.fromEntries([...local, ...Object.entries(renders).flatMap(([key, kind]) => (key.startsWith(here) ? [[key.slice(here.length), kind]] : []))]);
  }, [renders, show]); // of the show on screen, by shot
  // The last render that did not happen, by "<show path>\n<shot>": the director's page of the shot says why, with the new
  // price, until the shot has another take of that kind (`takes`: how many it had).
  const [refused, setRefused] = useState<{ key: string; kind: RenderKind; takes: number; total: number; why: string } | null>(null);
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
  const [filming, setFilming] = useState(false); // the dialog that exports the film is open
  const filmingRef = useRef(filming);
  filmingRef.current = filming;
  const [exportError, setExportError] = useState({ key: "", text: "" }); // why the last export of a Cut key stopped
  // The one previs slot: `key` names its show and episode; the newest request owns it.
  const [previs, setPrevis] = useState<Previs & { key: string }>({ key: "", result: null, busy: "", error: "" });
  const previsRun = useRef(0);
  const [notice, setNotice] = useState("");
  // The batch buttons of an episode's grid (a website: its Storyboard): dry runs of both (jobs and price).
  const [planned, setPlanned] = useState<(Batches & { key: string; stamp?: string }) | null>(null);
  const [planTry, setPlanTry] = useState(0); // raise it to ask for them again after a failure
  const [adding, setAdding] = useState<Adding>(""); // the dialog that adds to the show, on a director's grid
  // The New show page: "talk" with an agent, or "form" (the wizard: on a website, and where no agent is, COREPRODUC-1013).
  const [creating, setCreating] = useState<"" | "talk" | "form">("");
  const [listed, setListed] = useState<"" | "yes" | "no">(""); // the show list was read, or did not load: before it, no shows means "not known yet"
  const [library, setLibrary] = useState<OlfData[]>([]); // the camerawork library of the engine
  const mainRef = useRef<HTMLElement>(null);
  const shotId = route.view === "shot" ? route.shot : route.view === "direct" && route.at.includes("/") ? route.at : null;
  // The Cut editor of a website and the director view read the same saved cut.
  const reviewEpisode = route.view === "cut" || route.view === "direct" ? route.episode : null;
  const boardEpisode = route.view === "storyboard" || (route.view === "direct" && !route.at) ? route.episode : null;
  const boardKey = `${show?.path}\n${boardEpisode}`;
  const batches = planned?.key === boardKey ? { ...planned, old: planned.stamp !== show?.stamp } : null; // never the plans of another show's episode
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
   * `first` runs when the show is there, just before its page.
   */
  const load = useCallback(async (path: string, keepView = false, start: Route | null = null, quiet = false, first?: () => void): Promise<boolean> => {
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
      first?.();
      setShow(body);
      setRecent((rows) => pushRecent(rows, body.path));
      if (!keepView) {
        markClosed(false); // a show the person opens opens again on the next visit
        const known = knownRoute(body, start, routeEpRef.current);
        if (start && !known) setNotice("That place is not in this show. It opens at its start.");
        // `direct` resolved to its episode (or to a Storyboard, flag off): that place replaces the link's entry.
        if (start && known && routePart(known) !== routePart(start)) restoring.current = true;
        setCreating("");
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
  // A shot or a film that left the show (its file was edited away, or an agent took it out of the plan): the place above it opens.
  // Bug fixed before release (first occurrence, found in a review, 0 reports, COREPRODUC-1042): the page of a film that was gone
  // said "This show has no films yet", with no way to the others.
  // With a note in the address (Open shot in a talk) the page looks for the note: it has a page of its own.
  useEffect(() => {
    if (!show || (route.view === "direct" && route.at === "thread")) return;
    const film = shotId ? shotId.split("/")[0] : route.view === "direct" && (!route.at || route.at === "cut") ? route.episode : "";
    const here = show.episodes.some((ep) => ep.id === film);
    if (!film || (here && (!shotId || show.shots[shotId]))) return;
    const noted = route.view === "direct" && route.thread ? knownRoute(show, route) : null;
    navigate(noted || (here && knownRoute(show, episodeRoute(film))) || firstRoute(show), true);
    if (!here) setNotice(`That ${small(level(show, "episode").one)} is not in the show any more.`);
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
    if (show) return setListed((old) => (shows.length ? old : "")); // it was empty before this show
    if (!available || !routes) return;
    if (!routes.has("/olf/shows")) return setListed("yes");
    let live = true;
    olf<{ shows: OlfShowRow[] }>(withProject("/shows"))
      .then((body) => {
        if (!live) return;
        setShows((body.shows || []).filter((row) => !deletedPaths.current.has(row.path))); // a list read before a delete must not bring it back
        setListed("yes");
      })
      .catch((err) => {
        console.warn("[shows] list failed", message(err));
        if (live) setListed((old) => old || "no");
      });
    return () => {
      live = false;
    };
  }, [available, show, routes, listKey]); // eslint-disable-line react-hooks/exhaustive-deps -- `shows` is only read

  useEffect(() => {
    // A host runs renders after its answer: poll the ones that are still running (after a reload
    // too). A render this page started is polled already (`polling`).
    if (!show) return;
    for (const row of show.renders || []) {
      if (!row.run_id || polling.has(row.run_id)) continue;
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
   * that lists shows), else from the recent shows. A show of another project opens there. An unknown show leaves the open
   * screen with a notice.
   */
  const linking = useRef(0); // the lookup that is finding a URL's show (0: none); the URL keeps naming it meanwhile
  const lookups = useRef(0);
  const quiet = useRef(false); // the page opened a show by itself: its place replaces the bare `#shows`
  const restoring = useRef(false); // Back or Forward set the place: a place fixed up replaces its entry
  const held = useRef(false); // the show list failed: the URL keeps the link, so a reload can try again
  // A link, a reload, Back or Forward to a show: its lookup and its load run. Bug fixed (since the first link to a show, each
  // reload, found in a recording, COREPRODUC-1021): the list of all shows was on screen for about a second before the show.
  const [switching, setSwitching] = useState(() => {
    const { slug, part } = urlShow();
    return slug ? !newPage(slug, part) : Boolean(parseRecent(window.localStorage.getItem(projectKey(RECENT_KEY)))[0]) && !window.localStorage.getItem(projectKey(CLOSED_KEY));
  });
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
      // Bug fixed (since the projects, first occurrence, found in a real test, COREPRODUC-1042): the address that an agent gives
      // in a terminal names no project, so with a second project the page said "That show is not in this project."
      const others = path || failed || !currentProject() ? [] : await olf<{ shows: OlfShowRow[] }>("/shows").then((body) => body.shows || []).catch(() => [] as OlfShowRow[]);
      const home = others.find((row) => showKey(row.path) === slugKey(slug))?.projects?.[0];
      if (home && run === openRun.current) {
        console.info("[shows] the show is in another project", { slug, project: home });
        return topWindow().location.replace(projectHref(topWindow().location.href, home)); // the Studio loads again there
      }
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
    const page = newPage(slug, part);
    if (page) {
      setCreating(page);
      setSwitching(false);
    } else if (slug) void openSlug(slug, part, rows); // a link or a reload names the show
    // Bug fixed (first occurrence, 2026-11-18 user report, COREPRODUC-700): Close show did not stick;
    // the newest recent show opened again on the next visit. After Close show, nothing opens by itself.
    else if (rows[0] && !window.localStorage.getItem(projectKey(CLOSED_KEY))) {
      quiet.current = true;
      void open(rows[0]).then((shown) => {
        if (!shown) quiet.current = false; // only this automatic open replaces the bare entry
        setSwitching(false);
      });
    } else setSwitching(false);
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
      if (!linking.current && !held.current) setUrlPart("shows", !creating || !directOn() ? "" : creating === "form" ? BY_HAND : NEW_SHOW); // closed, or never opened
      return;
    }
    held.current = false;
    const mine = showSlug(show.path, show.title || folderName(show.path));
    // The same place under a new title (an agent gives a draft its name) is no Back step.
    const bare = (slugKey(slug) === showKey(show.path) && (!part || part === routePart(route))) || (quiet.current && !slug) || restoring.current;
    quiet.current = false;
    restoring.current = false;
    setUrlPart("shows", `${mine}/${routePart(route)}`, bare);
  }, [show, route, loading, available, error, creating]);

  // Back and Forward: open the show and place the URL names, or the open screen.
  const [placed, setPlaced] = useState({ thread: "", episode: "" }); // the episode of the thread on its own page, for the path
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  }, [show]);
  const routeRef = useRef(route); // the place on screen now: a copy of the sample that ends later opens there
  // The place on screen before this one, read while the next one renders: a grid gives its card the focus.
  const before = useRef<Route | null>(null);
  const shown = useRef<Route | null>(null);
  if (shown.current !== route) [before.current, shown.current] = [shown.current, route];
  const trail = useRef<{ path?: string; at: Route; places: Route[] }>({ at: route, places: [] }); // the way to this place (`stepTrail`)
  if (trail.current.at !== route || trail.current.path !== show?.path) trail.current = { path: show?.path, at: route, places: stepTrail(trail.current.path === show?.path ? trail.current.places : [], route) };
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
      const page = newPage(slug, part);
      if (directOn()) setCreating(page);
      if (!slug || page) {
        opening.current = false;
        setSwitching(false);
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

  const detailed = route.view === "shot" || (route.view === "direct" && Boolean(route.stage)); // the pages that edit a shot
  useEffect(() => {
    // A shot that cannot resolve has no plan; its page shows the engine's reason instead.
    if (!show || !detailed || !shotId || !show.shots[shotId] || show.shots[shotId].error) return;
    let live = true;
    const gen = ++detailGen.current;
    olf<OlfShotDetail>(`/shot?path=${encodeURIComponent(show.path)}&shot=${encodeURIComponent(shotId)}`)
      .then((body) => live && gen === detailGen.current && setDetail({ shot: shotId, body }))
      .catch((err) => live && gen === detailGen.current && loadFailed("shot")(err));
    return () => {
      live = false;
    };
  }, [show, shotId, detailed]);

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

  useEffect(() => setFilming(false), [page]); // a dialog belongs to its page

  useEffect(() => {
    if (!boardEpisode) setPlanned(null); // the next visit asks again: the page in between can render what they name
    // Until the plans of the show of now are here, the buttons wait (`old`). Bug fixed before release (found in a review, 0
    // reports, COREPRODUC-1044): after the last approval the button had the number from before it, so a quick press left a scene out.
    // A show with errors renders nothing, so it gets no batch plans (they would only repeat the errors).
    if (!show || !boardEpisode || issueCounts(show.issues).errors) return;
    let live = true;
    let again = 0;
    Promise.all([planBatch(show.path, boardEpisode, "stale"), planBatch(show.path, boardEpisode, "animate")])
      .then(([stale, animate]) => live && setPlanned({ key: boardKey, stamp: show.stamp, stale, animate }))
      .catch((err) => {
        if (!live) return;
        setPlanned(null);
        loadFailed("batch plans")(err);
        // The show does not change when an engine starts again, so the buttons did not come back (found in a review).
        again = window.setTimeout(() => setPlanTry((n) => n + 1), 5000);
      });
    return () => {
      live = false;
      window.clearTimeout(again);
    };
  }, [show, boardEpisode, planTry]);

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
    const settle = (result: OlfPrevis | null, error = "") => {
      if (previsRun.current === run) setPrevis({ key, result, busy: "", error });
    };
    setPrevis({ key, result: null, busy: kind, error: "" });
    try {
      const body = { path: show.path, episode: id, sheet: kind === "sheet", animatic: kind === "animatic", mock: kind === "mock" };
      const result = await olf<OlfPrevis>("/previs", send("POST", body));
      settle(result);
      const what = { sheet: "E-conte sheet", animatic: "Animatic", mock: "Mock render" }[kind];
      if (!filmingRef.current) setNotice(`${what} for ${coded(show) ? id : inWords(show, id)}: ${result.cuts} cuts · ${runtimeText(result.runtime)} · $0`);
      console.info("[shows] previs", { kind, episode: body.episode, ...result });
    } catch (err) {
      settle(null, message(err));
      if (!filmingRef.current) setNotice(message(err)); // the open dialog says it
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
    const [path, episode] = key.split("\n");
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
    setExportError({ key: "", text: "" });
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
      if (!filmingRef.current) setNotice(`Exported ${result.files.length} ${result.files.length === 1 ? "file" : "files"} for ${showRef.current?.path === path ? inWords(showRef.current, episode) : episode.toUpperCase()} · ${result.duration.toFixed(1)} s`);
      setCutTry((n) => n + 1); // the cut names the files of its exports
      console.info("[shows] exported", { episode, ...result });
    } catch (err) {
      reachable = !(err instanceof ExportUnreachable);
      setExportError({ key, text: message(err) });
      if (alive.current && !filmingRef.current) setNotice(message(err)); // the dialog says it itself
      mine(() => (id ? null : before || null)); // a rejected click (no job) gives the Cut back its view
    } finally {
      following.current.delete(id);
      // Forget the id only for this job's own outcome, shown on its own Cut; a later visit shows any other.
      if (id && alive.current && reachable && openCut.current === key && keptExport(key) === id) keptExport(key, null);
    }
  }

  /** Export the cut of the open episode: one MP4 for each aspect, with the subtitles, sound, C2PA and OTIO that the person picks. */
  function exportEpisode(aspects: string[], subtitles: boolean, c2pa: boolean, otio: boolean, sound: boolean) {
    if (!show || !reviewEpisode) return;
    const body = { path: show.path, episode: reviewEpisode, aspects, subtitles, c2pa, otio, sound };
    void followExport(`${show.path}\n${reviewEpisode}`, (onJob) => olf<OlfExport>("/export", send("POST", body), onJob));
  }

  // A page opens on an episode whose export this tab kept (a reload, another page): wait for it again.
  const cutKey = show && reviewEpisode ? `${show.path}\n${reviewEpisode}` : "";
  const cutView = cutKey ? exportViews[cutKey] : undefined;
  const previews = cutKey && previs.key === cutKey ? previs : { result: null, busy: "", error: "" };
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
    setRefused(null);
    try {
      // A confirmed render sends the price the person saw; the engine stops if the plan costs more.
      const body = { path: show.path, shot: id, kind, yes, count, model, max_total: yes ? total || 0 : undefined };
      const result = await olf<OlfPlan>("/render", send("POST", body));
      const made = andList((result.takes || []).map(takeName));
      const said = `Rendered ${made} for ${id} · ${price(result.total)}`;
      const { current: at } = routeRef;
      if (at.view !== "direct" || at.at !== id) setNotice(said); // the director's page of the shot shows the take
      console.info("[shows] rendered", { shot: id, kind, count, takes: result.takes, total: result.total });
      // These words stay when the reload fails: without them the person renders, and pays, again.
      if (!(await reload(show.path)) && reloadError.current) setNotice(`${said}, but the show did not reload: ${reloadError.current}`);
    } catch (err) {
      const text = message(err);
      const { current: at } = routeRef;
      // A paid render stops before it runs; the shot page shows the price and asks first.
      const paid = text.includes("--yes");
      const why = paid ? "This render costs money. Check the price on the shot page, then confirm." : text;
      // The director's page of the shot says why, beside its button. One that waits for an approval did not fail. And only
      // a 4xx says that nothing was made: with half an answer, or none (503), the render can be done, and a question with a
      // price would be about a second one.
      if (Number((err as Error).cause) < 500 && at.view === "direct" && at.at === id && !at.stage && !text.startsWith("This run waits")) {
        setRefused({ key: `${show.path}\n${id}`, kind, takes: takesOf(show, id, kind).length, total: total || 0, why: plainError(why) });
      } else {
        if (paid) setRoute(shotRoute(id));
        setNotice(why);
      }
      // Its take can be there: an answer can stop half way after the render. The render buttons wait for it, also when
      // another load replaces this one (bug fixed: before, the button that pays was free too early).
      await reload(show.path, true);
    } finally {
      mark(show.path, id, null);
    }
  }

  /**
   * Run a batch for the episode on screen: one request per job, each bounded by its planned
   * price (their sum is the confirmed total), and the grid reloads after each job.
   *
   * Args:
   *   episode: Unset: the one on screen. tell: Gets each step in place of the notices.
   *
   * Bug fixed (first occurrence, since 2026-11-09, found in the review of COREPRODUC-971, 0 reports): the plan
   * can be older than the show. A shot that the editor, an agent or another window rendered since then was
   * rendered, and paid, again. Now the engine plans again before each job. A job that is not in the plan any
   * more, or whose shot this page renders at that moment, is left out, and the notice at the end counts it.
   */
  const runBatch = async (batch: OlfBatch, yes: boolean, episode = boardEpisode, tell?: (done: number, of: number) => void): Promise<{ failed: { shot: string; error: string }[] } | undefined> => {
    if (!show || !episode) return;
    const { path } = show;
    const jobs = readyJobs(batch);
    let mine = ""; // the shot that this batch marks as busy
    const working = (job: OlfBatchJob | null) => {
      if (mine) mark(path, mine, null);
      mine = job?.shot || "";
      if (job) mark(path, job.shot, job.kind || "keyframe");
    };
    setNotice("");
    const result = await runJobs(path, batch, yes, async (done, job) => {
      if (done) await open(path, true); // the finished job shows at once
      const taken = !!job && job.shot !== mine && !!rendering.current[`${path}\n${job.shot}`]; // its editor renders it now
      working(taken ? null : job); // before the plan: a second press finds the buttons off
      if (!job) return;
      const now = taken ? [] : readyJobs(await planBatch(path, episode, batch.mode));
      if (!now.some((row) => row.shot === job.shot && row.kind === job.kind)) return false;
      if (tell) return tell(done + 1, jobs.length);
      setNotice(`Rendering ${done + 1} of ${jobs.length}: ${shotTitle(show, job.shot)} · ${job.kind || "keyframe"}…`);
    });
    const { takes: { length: made }, left } = result;
    console.info("[shows] batch", { episode, mode: batch.mode, asked: jobs.length, takes: result.takes, total: result.total, failed: result.failed, left });
    if (tell) return result;
    setNotice(
      made || result.failed.length
        ? `Rendered ${made} ${made === 1 ? "take" : "takes"} for ${inWords(show, episode)} · ${price(result.total)}` +
            (result.failed.length ? ` · ${result.failed.length} failed: ${result.failed[0].error}` : "") +
            (left ? ` · ${left} left out: ${left === 1 ? "it" : "they"} changed in the meantime` : "")
        : `Nothing rendered: ${inWords(show, episode)} changed in the meantime.`,
    );
    return result;
  };

  // What this page draws for the plan of a show, by its path: a visit to another page of Shows keeps it.
  const [works, setWorks] = useState<Record<string, PlanState>>({});
  /** Do what the next step of a plan offers (`usePlanStep`), at the total that the person saw. The page shows each take as it comes. */
  async function drawPlan(work: PlanWork, total: number) {
    if (!show || works[show.path]?.words) return;
    const { path } = show;
    const entries = work.kind === "cast" ? work.entries || work.cast.characters.map((row) => row.character) : [];
    const say = (words: string, error = "") => setWorks((old) => ({ ...old, [path]: { words, error, entries } }));
    const doing = { cast: "Drawing", pictures: "Drawing", videos: "Rendering", approve: "Approving" }[work.kind];
    say(`${doing}…`);
    let error = "";
    try {
      if (work.kind === "approve") {
        const film: string[] = []; // what the cut says about the new clips
        const refused = await patch(work.takes.flatMap(filmCalls), true, (answer) => film.push(...answer.notes, ...(answer.error ? [answer.error] : [])));
        error = plainShots(episodeShots(show.episodes.find((ep) => ep.id === work.takes[0]?.id.split("/")[0])), [refused, ...new Set(film)].filter(Boolean).join(" "));
        console.info("[shows] approved the takes of a film", { takes: work.takes.length, refused, film });
      } else if (work.kind !== "cast") {
        const failed = (await runBatch(work.batch, true, work.episode, (done, of) => say(`${doing} ${done} of ${of}…`)))?.failed || [];
        if (failed.length) error = `${failed.length} ${failed.length === 1 ? "shot has" : "shots have"} no ${work.kind === "videos" ? "video" : "picture"}: ${failed[0].error}`;
      } else {
        const { characters } = await olf<OlfCast>("/cast", send("POST", { path, entries: work.entries, yes: true, max_total: total }));
        console.info("[shows] drew the characters", characters.map(({ character, amount, error: why }) => ({ character, amount, why })));
        const names = (words: string) => characters.filter((row) => row.error === words).map((row) => row.name).join(" and ");
        error = [...new Set(characters.map((row) => row.error).filter(Boolean))].map((words) => `No picture of ${names(words)}: ${words}`).join(" · ");
      }
    } catch (err) {
      error = message(err);
      console.warn("[shows] the plan was not drawn", { kind: work.kind, error });
    }
    await reload(path, true);
    say("", error);
  }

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
   * page's own) can replace this one. `quiet`: as for `load`.
   *
   * Returns:
   *   True when the edit is on screen; false when the show did not load (`reloadError`) or another one is there.
   */
  async function reload(path: string, quiet = false): Promise<boolean> {
    reloadError.current = ""; // a reload that is skipped (another show opens) must not report an old error
    let shown = await open(path, true, null, quiet);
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
      if (!waits()) setNotice(`The ${kind === "episode" && show ? thing(show) : kind} was not added: ${message(err)}`);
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
    return waits && directOn() ? "" : `Added ${show && !coded(show) ? thing(show) : `episode ${o.episode.toUpperCase()}`} · ${title}`; // its grid has the title as its heading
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
   *   film: Hears what the film (the cut) did with an approved take (`cut` of the answer).
   *
   * Returns:
   *   The error of a failed write, else "" (`reloadError` then says if the reload after it failed).
   */
  async function patch(calls: [string, Record<string, unknown>][], director = false, film?: (answer: { notes: string[]; error: string }) => void): Promise<string> {
    if (!show) return "";
    const { path } = show;
    let failed = "";
    try {
      for (const [route, body] of calls) {
        const answer = await olf<{ cut?: { notes: string[]; error: string } }>(route, send("PATCH", { path, ...body }));
        if (answer.cut) film?.(answer.cut);
      }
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

  /** `approveCalls` of the director's pages: the take goes in the film too, at the place of its shot (COREPRODUC-1022). */
  const filmCalls = (take: OlfTake) => approveCalls(take).map(([route, body]): [string, Record<string, unknown>] => [route, route === "/take" ? { ...body, cut: true } : body]);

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
   * Approve a take and choose it, from the director view (COREPRODUC-850). The take also goes in the film (`cut`), at
   * the place of its shot: before COREPRODUC-1022 only the old Cut editor put it there, and the film kept the old take, or
   * no take. Unlike `approve`, it sets an approved take back to draft only with `withdraw` (Withdraw approval in the ⋯
   * menu, COREPRODUC-927), which leaves the film as it is, and it ignores a press while an approval of the same shot runs.
   */
  async function approveTake(take: OlfTake, withdraw = false) {
    if (!show) return;
    const shot = take.id.slice(0, take.id.lastIndexOf("/"));
    const key = `${show.path}\n${shot}`;
    const name = takeName(take.id);
    const calls: [string, Record<string, unknown>][] = withdraw ? [["/take", { take: take.id, status: "draft" }]] : filmCalls(take);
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
      let film = "";
      const failed = await patch(calls, true, ({ notes, error }) => {
        film = plainShots(episodeShots(episode), error);
        if (notes.length) setNotice(plainShots(episodeShots(episode), notes.join(" ")));
      });
      const lost = reloadError.current;
      if (lost) setNotice((now) => (now === lost ? "" : now));
      // A done write whose reload failed says so too: the page still shows the old state (review round 4 of #894).
      const said = failed ? `Could not ${withdraw ? "withdraw the approval of" : "approve"} ${name} · ${coded(show) ? shotLabel(shot) : shotNumber(episodeShots(episode), shot)}: ${failed}` : `${withdraw ? "Withdrew the approval of" : "Approved"} ${name}${film ? `, but it is not in the film: ${film}` : ""}`;
      if (failed || lost || film) setSlip({ key, text: lost ? `${said}, but the show did not reload: ${lost}` : said, reload: Boolean(lost) });
      console.info("[shows] direct approve done", { take: take.id, withdraw, failed, lost, film });
    } finally {
      approving.current.delete(key); // only after the reload: the button then shows what the files say
      setApprovals((n) => n + 1);
    }
  }

  /**
   * Put approved takes in the film, each at the place of its shot (COREPRODUC-1022): the shots that a person approved
   * before Approve did it, or whose clip plays another take. Their approvals stay as they are.
   */
  async function putInFilm(takes: OlfTake[]) {
    if (!show || cutBusy) return;
    const said: string[] = [];
    setCutBusy("approved");
    try {
      const failed = await patch(takes.map((take) => ["/take", { take: take.id, status: "approved", cut: "use" }]), true, ({ notes, error }) => said.push(...notes, ...(error ? [error] : [])));
      if (failed || said.length) setNotice(plainShots(episodeShots(episode), [failed, ...said].filter(Boolean).join(" ")));
      console.info("[shows] approved takes in the film", { takes: takes.map((take) => take.id), failed, said });
    } finally {
      setCutBusy("");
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

  /** Leave the open show: drop pending loads and link lookups, so a late answer (a reload after a render, a link) cannot bring it back. */
  function leaveShow() {
    openRun.current += 1;
    linking.current = 0;
    held.current = false;
    restoring.current = false; // a cancelled Back lookup must not make the next open replace `#shows`
    opening.current = false;
    setLoading(false);
    setSwitching(false);
    setNotice("");
    setShow(null);
  }
  /** Close show, and remember it for the next visit. */
  function closeShow() {
    markClosed(true);
    console.info("[shows] closed: the next visit opens no show", { path: show?.path });
    leaveShow();
  }

  // The rail button Shows is the way back to all shows, from each page of one. Bug fixed (since the first Shows page, each
  // press, 0 reports, COREPRODUC-1022): it did nothing in an open show, and only Close show in ⋯ led there. From the start
  // page of a new show too: its words wait there (COREPRODUC-1021).
  const leave = useRef<() => void>(() => undefined);
  useEffect(() => {
    const onHome = () => leave.current();
    window.addEventListener(HOME_EVENT, onHome);
    return () => window.removeEventListener(HOME_EVENT, onHome);
  }, []);

  // Clear transient action notices when the user navigates between show views (COREPRODUC-836). A page that corrects
  // its own address (`replace`) keeps them.
  const navigate = (next: Route, replace = false) => {
    if (replace) restoring.current = true;
    else setNotice("");
    setSlip(noSlip);
    // World belongs to the whole show: the episode on screen stays, so its cut and its notes do not load again.
    setRoute(next.view === "direct" && next.at === "world" && !next.episode ? { ...next, episode: routeEpRef.current } : next);
  };
  // The show's header goes into the Studio top bar (as Canvas puts its view switch there).
  const has = (path: string) => !routes || routes.has(path);
  // Another show opens: neither the top bar nor the page keeps the previous one under the new link. Bug fixed (first
  // occurrence 2026-12-21, review of #894, COREPRODUC-879): its Storyboard, Cut and Shot page stayed, and took clicks.
  const switchingShow = switching || (loading && opening.current);
  // Activity (COREPRODUC-864) is a column beside the open screen and each director page. A thread's own page and the
  // start page have it unless it is on a phone, where it would cover the words; a shot and the full cut when the window is wide,
  // so their picture stays in view. A page keeps its layout while another show opens.
  const activityOn = directOn() && Boolean(routes?.has("/olf/activity"));
  const column = useRef(true);
  const phone = usePhone();
  const wide = useWide();
  const grid = route.view === "seasons" || route.view === "season";
  const { errors } = show ? { errors: openErrors(show) } : { errors: 0 };
  if (!switchingShow) column.current = show ? grid || (route.view === "direct" && (!route.at || (route.at === "thread" ? !phone : wide && !route.stage))) : creating === "talk" ? !phone : !creating;
  // New thread: the shows of its open picker, its list that loads, a message that is on its way, and its shortcuts.
  const [picking, setPicking] = useState<PickRow[] | null>(null);
  const asking = useRef(false);
  const starting = useRef(false);
  const shortcut = useRef<(key: ThreadKey) => void>(() => undefined);
  useEffect(() => {
    if (!activityOn) return;
    const mac = onMac();
    const onKey = (event: KeyboardEvent) => {
      const key = threadKey(event, mac);
      if (!key || event.defaultPrevented || document.querySelector('dialog[open]:not(.olf-activity-cover), [aria-modal="true"]')) return;
      event.preventDefault(); // the browser has these keys too
      if (!event.repeat) shortcut.current(key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activityOn]);
  const opens = useCallback(() => opening.current || linking.current > 0, []);
  const activity = useActivity(activityOn, show?.path || "", column.current, show ? routePart(route) : creating ? "new" : "list", opens);
  const others = hosted ? [] : recent.filter((path) => !shows.some((row) => row.path === path)); // shows in other folders
  const drafting = directOn() && shows.some((row) => row.start); // the talk of a draft leads, not "Start a show"
  const empty = directOn() && !(listed === "yes" && shows.length + others.length); // no show, or not known yet
  const home = () => (setNotice(""), setError(""), setCreating("")); // from the New show page to the list
  leave.current = () => (show || switching ? closeShow() : creating && home());
  /** Go to a place of this show, or of another one (`first`: just before its page); Back returns to this page. */
  const goTo = (path: string, title: string, next: Route, first?: () => void) => {
    if (path === show?.path) return navigate(knownRoute(show, next, routeEp) || next);
    setNotice("");
    setUrlPart("shows", `${showSlug(path, title)}/${routePart(next)}`); // a Back step of its own, which a place fixed up replaces
    void open(path, false, next, false, first);
  };
  /** Open a thread where it was written, or on its own page (`activityRoute`). */
  const openThread = (row: ActivityRow) => {
    const next = activityRoute(row);
    console.info("[activity] open", { show: row.show, place: routePart(next) });
    goTo(row.show, row.show_title, next);
  };
  // New thread (COREPRODUC-1021): an empty thread about a whole show, or the start page of a new one.
  const threadPage = show ? route.view === "direct" && route.thread === NEW_THREAD : creating === "talk" || (empty && listed === "yes"); // the start page is on screen
  /** Open the start page for a show ("": a new one). The words on a start page go along. */
  const startIn = (path: string, title = folderName(path)) => {
    if (starting.current) return; // a message is on its way: its thread opens next
    if (activity.shown && !activity.docked) activity.toggle(); // it lies over the page
    console.info("[shows] new thread", { in: path || "a new show" });
    if (threadPage && path === (show?.path || "")) return document.querySelector<HTMLElement>('.olf-start [data-testid="composer-text"]')?.focus();
    const [from, to] = [draftOf(show), draftOf(path ? { path } : null)];
    const along = () => threadPage && moveDraft(from, to, NEW_THREAD);
    // The words go when the show is there. Bugs fixed before release (found in two reviews): with a show whose folder was
    // gone they were lost, and while a show loaded slowly they were doubled, or the last ones stayed behind.
    if (path) return goTo(path, title, threadRoute(NEW_THREAD), along);
    along();
    if (show) leaveShow();
    setError("");
    setCreating("talk");
  };
  /**
   * New thread. It asks in which show, but not when there is one answer: Activity lists one show, or this computer has one.
   *
   * Args:
   *   here: In the open show, else in the one that was open last.
   *   ask: Show the picker also for one show: the person wants another one.
   */
  const newThread = async (here = false, ask = false) => {
    const one = ask ? "" : here ? show?.path || recent[0] : activity.scope.show;
    if (one) return startIn(one, one === show?.path ? show.title : activity.scope.show === one ? activity.scope.label : undefined);
    if (asking.current) return;
    asking.current = true;
    const listed = await olf<{ shows: OlfShowRow[] }>(withProject("/shows")).then((body) => body.shows || []).catch((err) => (console.warn("[shows] list failed for a new thread", message(err)), shows));
    asking.current = false;
    if (!mounted.current) return;
    const now = showRef.current;
    const rows = pickRows(listed, now && { path: now.path, title: now.title, seasons: now.seasons?.length, episodes: now.episodes.length, shots: Object.keys(now.shots).length, scenes: movieScenes(now).length, template: now.template, levels: now.levels, start: now.start }, recent);
    if (!rows.length || (rows.length === 1 && !ask)) return startIn(rows[0]?.path || "", rows[0]?.title);
    setPicking(rows);
  };
  shortcut.current = (key) => (key === "start" ? startIn("") : void newThread(key === "here"));
  const top = (node: ReactNode) => (
    <OlfRoutes.Provider value={has}>
      {topSlot
        ? createPortal(
            <ShowTop
              show={switchingShow ? null : show}
              route={route}
              place={"thread" in route && placed.thread === route.thread ? placed.episode : ""}
              onRoute={navigate}
              onReload={() => show && void open(show.path, true)}
              onClose={closeShow}
              onAdd={show && !show.read_only ? setAdding : undefined}
              onGuide={show && !show.read_only && !show.start ? () => window.dispatchEvent(new Event(GUIDE_EVENT)) : undefined}
              onExport={hosted && !show?.read_only ? () => void exportPackage() : undefined}
              film={show && route.view === "direct" ? { off: cut ? "" : "The film is not here yet", run: () => setFilming(true) } : undefined}
              exporting={packing}
              onCopy={show?.read_only ? () => void copySample() : undefined}
              copying={copying}
              switcher={switchingShow ? null : switcher}
              activity={activityOn ? <ActivityButton activity={activity} /> : undefined}
              onHome={!show && creating && directOn() ? home : undefined}
            />,
            topSlot,
          )
        : null}
      {activityOn ? (
        <div className="olf-activity-wrap">
          {node}
          <ActivityPanel activity={activity} show={switchingShow ? null : show} onOpen={openThread} onNew={(here) => void newThread(here)} />
          {picking ? <ShowPicker rows={picking} onPick={(row) => startIn(row.path, row.title)} onClose={() => setPicking(null)} /> : null}
        </div>
      ) : (
        node
      )}
      {available ? <ShowsGuide show={switchingShow ? null : show} route={route} creating={Boolean(creating) || empty || drafting} loading={loading || switchingShow} stage={has("/olf/scene")} /> : null}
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
  if (switchingShow && (show || (switching && !error))) {
    return top(
      <div className="shows-page shows-solo" role="status" data-testid="shows-switching">
        <p className="muted olf-late">Opening…</p>
      </div>,
    );
  }
  if (!show && creating === "form") {
    return top(
      <NewShow
        onCancel={() => setCreating(directOn() ? "talk" : "")}
        onOpen={async (path, text) => {
          setCreating("");
          await open(path);
          setNotice(text);
        }}
      />,
    );
  }
  const start = (links?: ReactNode) => <StartPage sending={starting} opening={switchingShow} error={error} onOpen={(path, thread) => void open(path, false, threadRoute(thread))} onByHand={() => setCreating("form")}>{links}</StartPage>;
  if (!show && creating) return top(<div className="shows-page shows-solo olf-start-page">{start()}</div>);
  if (!show) {
    return top(
      <OpenShow
        busy={loading}
        status={loading ? progress || (listed ? "Opening…" : "") : ""} // COREPRODUC-710
        ready={available !== null}
        error={error}
        listed={directOn() ? listed : "yes"}
        onList={() => (setError(""), setListed(""), setListKey((n) => n + 1))}
        start={directOn() ? start : undefined}
        recent={others}
        shows={shows}
        folders={!hosted}
        onOpen={(path) => void open(path)}
        onSample={() => void openSample()}
        onImport={(file) => void importShow(file)}
        onNew={() => (setError(""), setCreating(directOn() ? "talk" : "form"))}
        onDelete={hosted && routes?.has("/olf/shows/{show_id}") ? deleteShow : undefined}
      />,
    );
  }
  if (threadPage) {
    return top(
      <div className="shows-page shows-solo olf-start-page">
        <StartPage key={show.path} show={show} sending={starting} opening={switchingShow} onOpen={(_path, thread) => (setNotice(""), navigate(threadRoute(thread), true))} onPick={() => void newThread(false, true)} onCopy={() => void copySample()} copying={copying}>
          {notice ? <p className="muted" role="status">{notice}</p> : null}
        </StartPage>
      </div>,
    );
  }
  const locked = issueCounts(show.issues).errors > 0;
  const loose = directOn() ? looseErrors(show).length : 0; // no page of World shows them
  const faceless = show.start && !errors ? undrawn(show) : []; // a draft: nothing renders before its plan drew them
  const episodeId = routeEpisode(show, route);
  // A new show has its page of the talk before its first episode.
  const episode = show.episodes.find((ep) => ep.id === episodeId) || (route.view === "direct" && (route.at === "thread" || route.at === "world") ? NO_EPISODE : undefined);
  // A new episode joins the season on screen; the first one of a show, its last season.
  const newSeason = (show.episodes.length ? (route.view === "season" ? route.season : groupOf(show, { episode: episodeId })?.season?.id) : show.seasons?.at(-1)?.id) || null;
  const openShot = (id: string) => navigate(shotRoute(id));
  const openEntry = (id: string) => navigate(directOn() ? worldRoute(id) : { view: "bible", entry: id });
  // The open shot's episode and next shot: its Video step offers Next shot and Open Cut after an approved video.
  const shotEpisode = shotId ? episodeOf(show, shotId) : undefined;
  const shotNext = shotId ? neighbors(shotEpisode, shotId).next : undefined;
  // What the page of the shot on screen makes and changes: the director's page and the shot editor of a website.
  const tools: ShotTools | null = shotId && show.shots[shotId] ? {
    detail: detail?.shot === shotId ? detail.body : null,
    busy: busy[shotId],
    locked,
    onRender: (kind, yes, count, model, total) => void render(shotId, kind, yes, count, model, total),
    refused: refused?.key === `${show.path}\n${shotId}` && takesOf(show, shotId, refused.kind).length === refused.takes ? refused : undefined,
    onRefused: () => setRefused(null),
    onApprove: approve,
    onReject: (take) => void patch([["/take", { take: take.id, status: take.status === "rejected" ? "draft" : "rejected" }]]),
    onOpenEntry: openEntry,
    library,
    onEdit: (fields) => author("PATCH", "/shot", { shot: shotId, fields }),
    onCamerawork: (template) => author("POST", "/camerawork", { shot: shotId, template }),
    onExplain: (take) => olf<OlfStaleCause>(`/stale?path=${encodeURIComponent(show.path)}&take=${encodeURIComponent(take)}`),
    // The director's page says it in place: its line about the stale take goes away.
    onKeep: (take) => void author("POST", "/keep", { take }, route.view === "direct" ? undefined : () => `Kept ${takeName(take)}: it is fresh until an input changes again`),
    onCopy: show.read_only ? () => void copySample() : undefined,
    // Both throw the engine's words: the shot page shows them under the field it refused.
    onDirection: async (fields) => {
      await olf("/shot/direction", send("PATCH", { path: show.path, shot: shotId, ...fields }));
      await reloadShot(show.path, shotId);
    },
    onSceneCast: async (characters) => {
      await olf("/scene", send("PATCH", { path: show.path, scene: shotId.slice(0, shotId.lastIndexOf("/")), characters }));
      await olf("/shot/direction", send("PATCH", { path: show.path, shot: shotId, characters: null })); // the shot takes the scene's again
      await reloadShot(show.path, shotId);
    },
    onStoryboard: (draw, n, pin) =>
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
      ),
  } : null;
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
        {/* The grid of a film has the step itself in its head (`usePlanStep`). */}
        {faceless.length && view !== "issues" && !(route.view === "direct" && (route.at || !route.scene)) ? (
          <div className="shows-banner" role="status" data-testid="shows-undrawn">
            <span>
              {andList(faceless.map((row) => entryName(row)))} {faceless.length === 1 ? "has" : "have"} no picture yet. The plan draws them first.
            </span>
            <button type="button" className="ghost" onClick={() => navigate(threadRoute(show.start || ""))}>
              Open the plan
            </button>
          </div>
        ) : null}
        {(directOn() ? loose && !(route.view === "direct" && route.at === "world") : errors && view !== "issues") ? (
          <div className="shows-banner" role="alert" data-testid="shows-banner">
            <span>
              This show has {loose || errors} {(loose || errors) === 1 ? "error" : "errors"}. Render stays off until you fix the files.
            </span>
            <button type="button" className="ghost" onClick={() => navigate(directOn() ? worldRoute() : { view: "issues" })}>
              {directOn() ? "Show them" : "Show issues"}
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
            previs={previews}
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
            tools={tools}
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
            onPlace={(thread, at) => setPlaced({ thread, episode: at })}
            onLost={setNotice}
            onApprove={(take) => void approveTake(take)}
            onWithdraw={(take) => void approveTake(take, true)}
            joining={cutBusy === "approved"}
            onUse={(takes) => void putInFilm(takes)}
            exporting={cutView && !cutView.result ? cutView : null}
            onExport={() => setFilming(true)}
            onRetryCut={retryCut}
            onGrade={(clip, grade) => editCut("grade", { clip, fields: { grade } })}
            onTake={(clip, take) => editCut("grade", { clip, fields: { take } })}
            onRefresh={async () => approving.current.size === 0 && open(show.path, true, null, true)} // an approval loads the show itself
            onCopy={show.read_only ? () => void copySample() : undefined}
            batches={batches}
            locked={locked}
            onBatch={runBatch}
            onAdd={show.read_only ? undefined : setAdding}
            work={works[show.path]}
            onDraw={(work, total) => void drawPlan(work, total)}
            onHome={closeShow}
            trail={trail.current.places}
          />
        ) : null}
        {route.view === "direct" && episode ? (
          <ExportDialog
            key={`export ${cutKey}`}
            open={filming}
            show={show}
            episode={episode}
            cut={cut?.episode === episode.id ? cut : null}
            job={cutView && !cutView.result ? cutView : null}
            files={cutView?.result?.files}
            error={exportError.key === cutKey ? exportError.text : ""}
            onExport={exportEpisode}
            onShot={openShot}
            previs={previews}
            onPrevis={(kind) => void makePrevis(kind)}
            onClose={() => setFilming(false)}
          />
        ) : null}
        {(grid || boardEpisode) && directOn() && !show.read_only ? (
          <AddDialogs
            key={`add ${page}`} // another page starts with empty forms
            open={adding}
            show={show}
            episode={boardEpisode ? episode : undefined}
            season={newSeason}
            scene={route.view !== "direct" || !movieScenes(show).length ? undefined : route.scene || NEW_SCENE}
            onClose={() => setAdding("")}
            onScene={async (heading) => (await ofDialog("shot", () => write<{ scene: string }>("POST", "/scene", { episode: boardEpisode, heading }))).scene}
            onCast={(scene, characters) => ofDialog("shot", () => write("PATCH", "/scene", { scene, characters }))}
            onShot={(scene, fields) =>
              add<{ shot: string }>("shot", "/shot", { scene, ...fields }, (o, waits) => {
                if (waits) {
                  openShot(o.shot); // straight on to the page of the new shot
                  window.setTimeout(() => focusHeading(mainRef.current), 0); // the dialog that had the focus is gone
                }
                return `Added ${takeName(o.shot)} to ${scene}`;
              })
            }
            onScript={(script) => add<ScriptAdded>("script", "/script", { episode: boardEpisode, script }, (o) => scriptAdded(o, inWords(show, boardEpisode || "")))}
            onEpisode={(title, season) => add<{ episode: string }>("episode", "/episode", { title, season }, (o, waits) => episodeAdded(title, o, waits))}
          />
        ) : null}
        {(view === "storyboard" || view === "shots" || view === "cut" || view === "direct") && !episode ? (
          <p className="muted">This show has no {small(level(show, "episode").many)} yet. Add episodes/e01/episode.yaml, then reload.</p>
        ) : null}
        {view === "storyboard" && episode ? (
          <StoryboardView
            show={show}
            episode={episode}
            busy={busy}
            batches={batches}
            locked={locked}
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
            onImportScript={async (script) => !!(await author<ScriptAdded>("POST", "/script", { episode: episode.id, script }, (o) => scriptAdded(o, inWords(show, episode.id))))}
          />
        ) : null}
        {view === "shots" && episode ? <ShotsTable show={show} episode={episode} onOpenShot={openShot} /> : null}
        {view === "shot" && shotId && tools ? (
          <ShotView
            key={shotId}
            show={show}
            id={shotId}
            {...tools}
            onNextShot={shotNext ? () => openShot(shotNext) : undefined}
            onOpenCut={shotEpisode ? () => navigate({ view: "cut", episode: shotEpisode.id }) : undefined}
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
  listed,
  onList,
  start,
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
  /** The list of shows was read ("yes"), did not load ("no"), or is not known yet. */
  listed: "" | "yes" | "no";
  /** Read the list again. */
  onList: () => void;
  /** The start page, for a computer with no shows; unset on a website, which has an offer of its own. */
  start?: (links: ReactNode) => ReactNode;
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
  const cards = [
    ...recent.map((row) => ({ path: row, title: folderName(row), note: row, still: "", steps: [] as Step[] })),
    ...shows.map((row) => ({ path: row.path, title: row.title, note: showFacts(row), still: row.still || "", steps: (row.steps || []).map((state, i) => ({ id: String(i), tone: reviewTone(state), weight: 1 })) })),
  ];
  const shown = matchShows(cards, query);
  const listing = Boolean(start) && listed !== "yes" && !shows.length; // the list is not read yet, or did not load
  const first = start && listed === "yes" && !cards.length; // this computer has no show: the page is the start page
  const [folder, setFolder] = useState(false); // its Open folder was pressed: the field is there
  const quiet = (words: string, testId: string, run: () => void) => (
    <button type="button" className="olf-link" disabled={busy || !ready} onClick={run} data-testid={testId}>
      {words}
    </button>
  );
  /** New show, and all other ways in one ⋯ menu: the header over the cards. */
  const buttons = (
    <>
      {/* The guide's first step rings it. */}
      <button className="run" type="button" disabled={busy || !ready} onClick={onNew} data-guide="shows-start" data-testid="shows-new">
        New show
      </button>
      {cards.length ? null : ( // a website with no shows: the sample is the way to look around
        <button className="ghost" type="button" disabled={busy || !ready} onClick={onSample} data-testid="shows-open-sample">
          Open the sample show
        </button>
      )}
      <More label="More" menu="Shows menu" testId="shows-more" pop="shows-more">
        {(close) => {
          const row = (words: string, testId: string, run: () => void, more: { title?: string } = {}) => (
            <button type="button" role="menuitem" aria-disabled={busy || !ready} onClick={() => busy || !ready || (close(), run())} data-testid={testId} {...more}>
              {words}
            </button>
          );
          return (
            <>
              {cards.length ? row("Open the sample show", "shows-open-sample", onSample) : null}
              <OlfOnly path="/olf/import">{row("Import show", "shows-import", () => picker.current?.click(), { title: "Open a .volf file as a new show" })}</OlfOnly>
              {folders ? row("Open folder", "shows-open-folder", () => setFolder(true)) : null}
              {/* Opens the Shows guide again from step 1, also after Skip guide or Finish. */}
              {directOn() && shows.some((one) => one.start) ? null : row("Guide", "shows-guide-open", () => window.dispatchEvent(new Event(GUIDE_EVENT)), { title: "Show the step-by-step Shows guide again" })}
            </>
          );
        }}
      </More>
    </>
  );
  /** What happens now, and what failed. Over the cards: below them nobody sees it. */
  const said = (
    <>
      {status || deleted ? (
        <p className="olf-small-text" role="status" data-testid="shows-status">
          {status || deleted}
        </p>
      ) : null}
      {error && !first ? (
        <p className="shows-error" role="alert" data-testid="shows-error">
          {error}
        </p>
      ) : null}
    </>
  );
  const folderForm = folders ? (
    <form className="shows-path" onSubmit={submit} onKeyDown={(ev) => ev.key === "Escape" && setFolder(false)}>
      <input
        autoFocus // it comes when the person chose Open folder
        value={path}
        onChange={(ev) => setPath(ev.target.value)}
        placeholder="Path of the show’s folder"
        aria-label="Show folder"
        data-testid="shows-path"
      />
      <button className="ghost" type="submit" disabled={busy || !ready || !path.trim()}>
        Open folder
      </button>
    </form>
  ) : null;
  return (
    <div className={`shows-page shows-solo${first ? " olf-start-page" : cards.length && listed && !listing ? " shows-home" : ""}`} data-testid="shows-open">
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
      {listing ? (
        // Bug fixed (first occurrence, 2026-12-27, found in a recording, COREPRODUC-1013): before the list was read, a
        // person with shows saw the page of a computer with none.
        <div className="olf-start-none" data-testid="shows-listing">
          {/* Bug fixed before release (COREPRODUC-1021): with a recent show, a list that did not load hid what failed. */}
          {said}
          {error ? null : <p className="muted" role="status">{listed ? "Your shows did not load: Vinci does not answer." : "Loading your shows…"}</p>}
          {listed && error !== NO_ANSWER ? (
            <button type="button" className="run" onClick={onList}>
              Try again
            </button>
          ) : null}
        </div>
      ) : first ? (
        <>
          {start(
            <>
              {quiet(busy ? "Opening…" : "Open the sample show", "shows-open-sample", onSample)}
              <OlfOnly path="/olf/import">{quiet("Import show", "shows-import", () => picker.current?.click())}</OlfOnly>
              {quiet("Open folder", "shows-open-folder", () => setFolder(!folder))}
            </>,
          )}
          {folder ? folderForm : null}
        </>
      ) : cards.length ? (
        // A person with shows sees them first; 100 shows fit as a grid, with a search past 8.
        <>
          <header className="olf-head">
            <div>
              <p className="eyebrow">Shows</p>
              <h1>Your shows · {cards.length}</h1>
            </div>
            <div className="olf-head-actions">{buttons}</div>
          </header>
          {cards.length > 8 || folder ? (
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
              {folder ? folderForm : null}
            </div>
          ) : null}
          {said}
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
          copy="Write your characters, places, things and style once. Vinci renders every shot from them on any model, and shows you which takes are out of date when one changes."
          actions={
            <div className="shows-open-actions">
              {buttons}
              {folder ? folderForm : null}
            </div>
          }
          hint={
            folders
              ? "A show is a folder in the Open Lore Format, with project.yaml at the top. The sample is a short anime show called Tidewatch."
              : // A host keeps the shows in its storage, not in folders on this computer.
                "A show keeps its characters, places, episodes and shots together. The sample is Lamp Oil: two finished scenes with voices and subtitles, and one scene to animate. It opens read-only; Make a copy to change it."
          }
        />
      )}
      {cards.length || listing ? null : said}
    </div>
  );
}
