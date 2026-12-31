"use client";

import { type ReactNode, useMemo, useState } from "react";
import {
  BIBLE_KINDS,
  OLF_API,
  type OlfEntry,
  type OlfShow,
  type ShowRoute,
  directOn,
  entryName,
  episodeGroups,
  episodeOf,
  episodeRoute,
  findEntry,
  issueCounts,
  looseErrors,
  neighbors,
  openErrors,
  seasonLabel,
  shownKeyframe,
  staleTakes,
} from "../lib/shows";
import { episodeCall, episodeLine, homeOf, inWords, isMovie, placed, thing } from "../lib/shows-words";
import { directTop } from "../lib/shows-grids";
import { worldRoute } from "../lib/shows-world";
import { type Adding, LOCKED } from "./shows-add";
import { FindEpisode } from "./shows-find";
import { TalkPlace, useBarEntries, useTalkInBar } from "./shows-bar";
import { Crumbs } from "./shows-grids";
import { OlfOnly, StalePill, StatusPill } from "./shows-parts";
import { More } from "./shows-threads";

/** Where the Shows page is (`lib/shows.ts`, so the URL helpers there can use it). */
export type Route = ShowRoute;

/**
 * The Bible column's episode (COREPRODUC-817): the last episode the person had open or picked in
 * the column. `all` lists the whole bible and keeps the episode for the section buttons.
 */
export type BibleScope = { episode: string; all: boolean };

/**
 * The episode a route belongs to.
 *
 * Args:
 *   last: for bible and issues routes, the episode the person had open last (BibleScope). An
 *     episode the show does not have (another show, a deleted episode) falls back to the first one.
 */
export function routeEpisode(show: OlfShow, route: Route, last = ""): string | undefined {
  if (route.view === "storyboard" || route.view === "shots" || route.view === "cut" || route.view === "direct") return route.episode;
  // A shot ID starts with its episode ID (`e02/s03/sh014`), even after the shot leaves the show.
  if (route.view === "shot") return route.shot.split("/")[0];
  return show.episodes.some((ep) => ep.id === last) ? last : episodeGroups(show)[0]?.episodes[0]?.id;
}

/**
 * The bible entries one episode uses (COREPRODUC-817): the entries of its shots (the engine's
 * `used_in`, `heard_in`: cast, their voices, props, location, camera template), the location and cast of its
 * scenes (a scene with no shots yet lists them too), and the voices of that cast.
 */
function episodeEntries(show: OlfShow, episode: string): Set<string> {
  const scenes = show.episodes.find((ep) => ep.id === episode)?.scenes || [];
  const ids = new Set(scenes.flatMap((scene) => [scene.location || "", ...(scene.characters || [])]));
  for (const kind of BIBLE_KINDS) {
    for (const row of show.bible[kind.id] || []) if ([...row.used_in, ...(row.heard_in || [])].some((shot) => shot.startsWith(`${episode}/`))) ids.add(row.id);
  }
  for (const row of show.bible.character) if (ids.has(row.id) && typeof row.data.voice === "string") ids.add(row.data.voice);
  return ids;
}

/**
 * Bible groups as in the design: characters, locations, then props and voices together. Camerawork
 * (the show's camera templates) comes last; an older daemon sends no such list.
 */
function bibleGroups(show: OlfShow): { label: string; rows: OlfEntry[] }[] {
  return [
    { label: "Characters", rows: show.bible.character },
    { label: "Locations", rows: show.bible.location },
    { label: "Props · Voices", rows: [...show.bible.prop, ...show.bible.voice] },
    { label: "Camerawork", rows: show.bible.camerawork || [] },
  ].filter((group) => group.rows.length);
}

/**
 * The sections of a show: Direct and World, which has the place of the bible (COREPRODUC-1024). A website has no
 * director view and no agents, so it has Bible, Storyboard, Shots and the Cut editor in their place (`directOn`,
 * COREPRODUC-971, 1023). Cut opens full width with tabs in the top bar.
 * Bible opens the first character of the episode (COREPRODUC-817), else the show's first one. A section that
 * needs an episode is off (`off`) in a show with none.
 */
function sections(show: OlfShow, route: Route, episode: string): { id: string; label: string; on: boolean; off?: boolean; go: Route }[] {
  const used = episodeEntries(show, episode);
  const first = (show.bible.character.find((row) => used.has(row.id)) || show.bible.character[0])?.id || "style";
  const bible = { id: "bible", label: "Bible", on: route.view === "bible", go: { view: "bible", entry: first } as const };
  if (directOn()) {
    const on = route.view === "direct" || route.view === "seasons" || route.view === "season";
    const world = route.view === "direct" && route.at === "world";
    return [{ id: "direct", label: "Direct", on, go: episode ? { view: "direct", episode, at: "" } : directTop(show) }, { id: "world", label: "World", on: world, go: worldRoute() }];
  }
  return [
    bible,
    { id: "storyboard", label: "Storyboard", on: route.view === "storyboard", off: !episode, go: { view: "storyboard", episode } },
    { id: "shots", label: "Shots", on: route.view === "shots", off: !episode, go: { view: "shots", episode } },
    { id: "cut", label: "Cut", on: route.view === "cut", off: !episode, go: { view: "cut", episode } },
  ];
}

/**
 * Left panel (Claude Design editor): the sections as a list, then the episodes by season, or the bible
 * entries while the Bible is open. The director's pages, the shot page and the Cut screen have no panel.
 *
 * The Bible lists the entries of one episode (COREPRODUC-817): a big show has hundreds. A menu picks
 * the episode or All entries, under a count ("6 of 10 entries"). The open entry is always listed,
 * also when a link or Back opens an entry of another episode.
 */
export function ShowNav({
  show,
  route,
  scope,
  onRoute,
  onScope,
  onNewEpisode,
}: {
  show: OlfShow;
  route: Route;
  /** The Bible column's episode, kept by the page across the shot page and the Cut screen. */
  scope: BibleScope;
  onRoute: (route: Route) => void;
  onScope: (scope: BibleScope) => void;
  /** Design "+ New episode": the title, and the season of the last group (if any). */
  onNewEpisode: (title: string, season: string | null) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const groups = episodeGroups(show);
  const episode = routeEpisode(show, route, scope.episode) || "";
  const inBible = route.view === "bible";
  const open = route.view === "bible" ? route.entry : "";
  const entryOn = (id: string) => (open === id ? "on" : "");
  const pick = (id: string) => onRoute(route.view === "shots" ? { view: "shots", episode: id } : episodeRoute(id)); // the table stays the table
  // The picked episode's entries; null lists the whole bible.
  const picked = useMemo(() => (scope.all || !episode ? null : episodeEntries(show, episode)), [show, scope.all, episode]);
  const bible = bibleGroups(show);
  const total = bible.reduce((sum, group) => sum + group.rows.length, 0);
  const used = bible.reduce((sum, group) => sum + group.rows.filter((row) => picked?.has(row.id)).length, 0);
  const listed = bible
    .map((group) => ({ ...group, rows: group.rows.filter((row) => !picked || picked.has(row.id) || row.id === open) }))
    .filter((group) => group.rows.length);
  const allEpisodes = groups.flatMap((group) => group.episodes);
  const styleLabel = `${String(show.style?.data.look?.medium || "Style")} · ${String(show.style?.data.id || "main").replace("style/", "")}`;
  return (
    <aside className="shows-nav" data-testid="shows-nav">
      <nav className="shows-sections" aria-label="Show sections">
        {sections(show, route, episode).map((row) => (
          <button
            key={row.id}
            type="button"
            className={row.on ? "on" : ""}
            disabled={row.off}
            onClick={() => onRoute(row.go)}
            data-testid={`shows-section-${row.id}`}
          >
            {row.label}
          </button>
        ))}
      </nav>
      {/* Compact mobile picker (<= 760px) while the full sidebar list stays hidden. */}
      {inBible ? (
        <div className="shows-mobile-pick">
          <select
            className="olf-input olf-small"
            value={open}
            onChange={(event) => onRoute({ view: "bible", entry: event.target.value })}
            aria-label="Bible entry"
            data-testid="shows-mobile-entry"
          >
            <option value="style">Style · {styleLabel}</option>
            {listed.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.rows.map((row) => (
                  <option key={row.id} value={row.id}>
                    {entryName(row)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          {allEpisodes.length ? (
            <select
              className="olf-input olf-small"
              value={picked ? episode : "*"}
              onChange={(event) => {
                const all = event.target.value === "*";
                console.info("[shows] bible scope", all ? "all" : event.target.value);
                onScope(all ? { episode, all } : { episode: event.target.value, all });
              }}
              aria-label={`Filter bible entries by ${thing(show)}`}
              data-testid="shows-mobile-scope"
            >
              {allEpisodes.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  {episodeCall(show, ep.id)}
                </option>
              ))}
              <option value="*">All ({total})</option>
            </select>
          ) : null}
        </div>
      ) : allEpisodes.length ? (
        <div className="shows-mobile-pick">
          <select
            className="olf-input olf-small"
            value={episode}
            onChange={(event) => pick(event.target.value)}
            aria-label="Episode"
            data-testid="shows-mobile-episode"
          >
            {groups.map((group) =>
              group.season ? (
                <optgroup key={group.season.id} label={seasonLabel(group.season)}>
                  {group.episodes.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.id.toUpperCase()} · {ep.title || "Episode"}
                    </option>
                  ))}
                </optgroup>
              ) : (
                group.episodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.id.toUpperCase()} · {ep.title || "Episode"}
                  </option>
                ))
              ),
            )}
          </select>
        </div>
      ) : null}
      {inBible ? (
        <div className="shows-list" data-testid="shows-bible-list">
          {groups.length ? (
            <>
              <p className="eyebrow" data-testid="bible-scope-count">
                {picked ? `${used} of ${total} entries` : `${total} entries`}
              </p>
              {/* "*" is All entries: the whole bible. */}
              <select
                className="olf-input olf-small"
                value={picked ? episode : "*"}
                onChange={(event) => {
                  const all = event.target.value === "*";
                  console.info("[shows] bible scope", all ? "all" : event.target.value);
                  onScope(all ? { episode, all } : { episode: event.target.value, all });
                }}
                aria-label="Bible entries of"
                title={`The entries this ${thing(show)} uses. All entries lists the whole bible.`}
                data-testid="bible-scope"
              >
                {groups.flatMap((group) => group.episodes).map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {episodeLine(show, ep)}
                  </option>
                ))}
                <option value="*">All entries</option>
              </select>
            </>
          ) : null}
          <p className="eyebrow">Style</p>
          <button type="button" className={entryOn("style")} onClick={() => onRoute({ view: "bible", entry: "style" })}>
            {String(show.style?.data.look?.medium || "Style")} · {String(show.style?.data.id || "main").replace("style/", "")}
          </button>
          {listed.map((group) => (
            <div key={group.label} className="shows-list-group">
              <p className="eyebrow">{group.label}</p>
              {group.rows.map((row) => (
                <button key={row.id} type="button" className={entryOn(row.id)} onClick={() => onRoute({ view: "bible", entry: row.id })}>
                  {entryName(row)}
                  {picked && !picked.has(row.id) ? <span className="muted"> · not in {inWords(show, episode)}</span> : null}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="shows-list" data-testid="shows-episode-list">
          {groups.map((group) => (
            <div key={group.season?.id || "episodes"} className="shows-list-group" data-testid="shows-season">
              <p className="eyebrow" title={group.season?.synopsis || ""}>
                {group.season ? seasonLabel(group.season) : "Episodes"}
              </p>
              {group.episodes.map((ep) => (
                <button
                  key={ep.id}
                  type="button"
                  className={ep.id === episode ? "on" : ""}
                  onClick={() => pick(ep.id)}
                >
                  {ep.id.toUpperCase()} · {ep.title || "Episode"}
                </button>
              ))}
            </div>
          ))}
          {adding ? (
            <form
              className="shows-list-new"
              onSubmit={(event) => {
                event.preventDefault();
                if (title.trim()) onNewEpisode(title.trim(), groups[groups.length - 1]?.season?.id || null);
                setTitle("");
                setAdding(false);
              }}
            >
              <input className="olf-input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => !title.trim() && setAdding(false)} placeholder="Episode title" aria-label="Episode title" autoFocus />
            </form>
          ) : (
            <button type="button" className="shows-list-add" onClick={() => setAdding(true)} data-testid="new-episode">
              + New episode
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

/**
 * The show's header in the Studio top bar (the Claude Design header): a crumb on the left; the
 * spec (or the entry's file), health and actions on the right. On the shot page: back to the shot in the
 * director view (a website: to the Storyboard), the shot's status, and the previous and next shot.
 */
export function ShowTop({
  show,
  route,
  place = "",
  onRoute,
  onReload,
  onClose,
  onAdd,
  onGuide,
  onExport,
  exporting = false,
  film,
  onCopy,
  copying = false,
  switcher,
  activity,
  onHome,
  onProject,
}: {
  show: OlfShow | null;
  route: Route;
  /** The episode that the thread on its own page is about; "": the whole show, or not known yet. */
  place?: string;
  onRoute: (route: Route) => void;
  onReload: () => void;
  onClose: () => void;
  /** Ask for a script's shot list or a new episode, from the ⋯ menu of a grid; unset on a read-only show. */
  onAdd?: (what: Adding) => void;
  /** Reopens the Shows guide of a website from inside an open editable show (omitted on read-only samples). */
  onGuide?: () => void;
  /** A host packs the show in a worker job, then downloads it (COREPRODUC-699); local Export is a link. */
  onExport?: () => void;
  exporting?: boolean;
  /** Export of the film of the episode on screen, from ⋯ of the director's pages; `off` says why it does nothing now. */
  film?: { off: string; run: () => void };
  /** A host's read-only sample (COREPRODUC-818): Make a copy, in place of Export, on every page of the show. */
  onCopy?: () => void;
  copying?: boolean;
  /** The project switcher (COREPRODUC-702): on the open screen only, so a switch never leaves a show of another project open. */
  switcher?: ReactNode;
  /** The button of the list of threads (COREPRODUC-864), at the side where the list is, on every page, also with no show open. */
  activity?: ReactNode;
  /** On the start page of a new show: the way back to the list. */
  onHome?: () => void;
  /** The first page of the show with no talk: on a phone, where a talk has no project beside it, the name in the bar opens it. */
  onProject?: () => void;
}) {
  const [talk, inBar] = [useBarEntries(), useTalkInBar()];
  if (!show) {
    return (
      <>
        {activity}
        <span className="top-open">
          {switcher}
          {onHome ? (
            <nav className="top-crumb olf-crumbs" aria-label="Breadcrumb">
              <button type="button" className="olf-crumb" onClick={onHome} data-testid="crumb-shows">
                Shows
              </button>
              <span className="muted" aria-hidden>/</span>
              <span className="top-context" aria-current="page">New show</span>
            </nav>
          ) : (
            <span className="top-crumb">Shows</span>
          )}
        </span>
      </>
    );
  }
  const copy = onCopy ? (
    <>
      <span className="top-file" title="This is Vinci's sample show. It always shows the newest version, and nobody can change it.">
        read-only sample
      </span>
      <button type="button" className="run olf-small" disabled={copying} onClick={onCopy} data-testid="sample-copy"
        title="Make your own copy in this project, to edit and render it.">
        {copying ? "Copying…" : "Make a copy"}
      </button>
    </>
  ) : null;
  const guide = onGuide ? (
    <button
      type="button"
      className="ghost olf-small"
      onClick={onGuide}
      title="Show the step-by-step Shows guide again"
      data-testid="shows-guide-open"
    >
      Guide
    </button>
  ) : null;
  if (route.view === "shot" && show.shots[route.shot]) { // a website only: `shotRoute`
    const id = route.shot;
    const home = episodeOf(show, id);
    const { prev, next } = neighbors(home, id);
    const shown = shownKeyframe(show, id);
    return (
      <>
        {activity}
        <span className="top-crumb">
          <button type="button" className="olf-back" onClick={() => onRoute({ view: "storyboard", episode: id.split("/")[0] })} data-testid="shot-back">
            ‹ Storyboard
          </button>
          <span className="muted">/</span>
          {/* The shot name reads first; its episode/scene path is muted and ellipsizes on a phone. */}
          <code className="top-shot" title={id}>
            <span>{id.slice(0, id.lastIndexOf("/") + 1)}</span>
            <b>{id.slice(id.lastIndexOf("/") + 1)}</b>
          </code>
          {shown ? <StatusPill status={shown.status} /> : null}
          {staleTakes(show, id).length ? <StalePill /> : null}
        </span>
        <span className="top-actions">
          {copy}
          {guide}
          <button type="button" className="olf-x" disabled={!prev} onClick={() => prev && onRoute({ view: "shot", shot: prev })} aria-label="Previous shot">
            ‹
          </button>
          <button type="button" className="olf-x" disabled={!next} onClick={() => next && onRoute({ view: "shot", shot: next })} aria-label="Next shot">
            ›
          </button>
        </span>
      </>
    );
  }
  const { warnings } = issueCounts(show.issues);
  // An entry of the world shows its own fault, so here only the errors with no such place.
  const errors = directOn() ? looseErrors(show).length : openErrors(show);
  const episodeId = routeEpisode(show, route) || "";
  const ep = show.episodes.find((row) => row.id === episodeId);
  const entry = route.view === "bible" ? (route.entry === "style" ? show.style : findEntry(show, route.entry)) : null;
  const kind = entry && BIBLE_KINDS.find((row) => show.bible[row.id]?.includes(entry));
  const context =
    route.view === "issues"
      ? "Issues"
      : route.view === "bible"
        ? ["Bible", route.entry === "style" ? "Style" : kind?.label, entry && route.entry !== "style" ? entryName(entry) : null]
            .filter(Boolean)
            .join(" · ")
        : ep
          ? placed(homeOf(show, ep.id), route.view === "cut" ? "Cut" : route.view === "direct" ? "Direct" : ep.title || "Episode")
          : "";
  // The director pages (the grids, a shot, the cut): the breadcrumb `Show / S1 / E01` (shows-grids.tsx).
  const director = route.view === "direct" || route.view === "seasons" || route.view === "season";
  const warned = `${warnings} ${warnings === 1 ? "warning" : "warnings"}`;
  const checks = directOn() && !errors ? null : (
    <button type="button" className={`shows-health ${errors ? "bad" : "ok"}`} onClick={() => onRoute(directOn() ? worldRoute() : { view: "issues" })} data-testid="shows-health">
      {errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : "Valid OLF v0.1"}
      {warnings && !directOn() ? ` · ${warned}` : ""}
    </button>
  );
  /** The show as one file: a button of the top bar, or a row of the ⋯ menu (`role`), where Export film is beside it. */
  const share = (role?: "menuitem") =>
    onExport ? (
      <OlfOnly path="/olf/package">
        <button
          type="button"
          role={role}
          className={role ? undefined : "ghost olf-small olf-share"}
          disabled={exporting}
          onClick={onExport}
          title="Pack this show as one .volf file. The download link works for 24 hours; Import show opens it again."
          data-testid="share"
        >
          {exporting ? "Exporting…" : role ? "Export show (.volf)" : "Export"}
        </button>
      </OlfOnly>
    ) : (
      <OlfOnly path="/olf/share">
        <a
          role={role}
          className={role ? undefined : "ghost olf-small olf-share"}
          href={`${OLF_API}/share?path=${encodeURIComponent(show.path)}`}
          download
          title="Download this show as one .volf file. Import show opens it again."
          data-testid="share"
        >
          {role ? "Export show (.volf)" : "Export"}
        </a>
      </OlfOnly>
    );
  return (
    <>
      {activity}
      {director ? (
        <>
          <Crumbs show={show} route={route} place={place} onRoute={onRoute} onProject={inBar ? onProject : undefined} />
          <TalkPlace />
        </>
      ) : (
        <span className="top-crumb" title={show.path}>
          <b title={show.title}>{show.title}</b>
          {context ? (
            <>
              <span className="muted">/</span>
              <span className="top-context">{context}</span>
            </>
          ) : null}
        </span>
      )}
      {route.view === "cut" ? (
        // The design's Cut screen moves the sections into tabs, so the timeline gets the full width.
        <nav className="top-tabs" aria-label="Show sections">
          {sections(show, route, episodeId).map((row) => (
            <button
              key={row.id}
              type="button"
              className={row.on ? "on" : ""}
              aria-current={row.on ? "page" : undefined}
              onClick={() => onRoute(row.go)}
              data-testid={`shows-tab-${row.id}`}
            >
              {row.label}
            </button>
          ))}
        </nav>
      ) : null}
      <span className="top-actions">
        {director ? (
          // The director pages, as in the prototype: Find episode, Activity, and all the rest in one ⋯. A file
          // with errors keeps its red mark in the bar.
          <>
            {errors ? checks : null}
            {copy}
            <FindEpisode show={show} here={route.view === "direct" ? episodeId : ""} onRoute={onRoute} />
            <More label="More" menu="Show menu" testId="show-more">
              {(close) => (
                <>
                  {talk ? (
                    <>
                      <p className="olf-menu-of">This thread</p>
                      {talk(close)}
                      <hr />
                    </>
                  ) : null}
                  {/* The way to the editor: the same places as its tabs. */}
                  {sections(show, route, episodeId).filter((row) => !row.on && !row.off).map((row) => (
                    <button key={row.id} type="button" role="menuitem" onClick={() => (close(), onRoute(row.go))} data-testid={`shows-tab-${row.id}`}>
                      {row.label}
                    </button>
                  ))}
                  <hr />
                  {onAdd && route.view === "direct" && !route.at ? (
                    <>
                      <button type="button" role="menuitem" aria-disabled={errors > 0} onClick={() => errors || (close(), onAdd("script"))} data-testid="script-open">
                        <span>
                          Shot list from script
                          {errors ? <span className="olf-menu-why">{LOCKED}</span> : null}
                        </span>
                      </button>
                      {/* A show with one episode opens here, not on the grid of episodes. A movie is one film. */}
                      {isMovie(show) ? null : (
                        <button type="button" role="menuitem" onClick={() => (close(), onAdd("episode"))} data-testid="new-episode">
                          New {thing(show)}
                        </button>
                      )}
                      <hr />
                    </>
                  ) : null}
                  {/* No way to load the show again: these pages follow its files by themselves (COREPRODUC-1022). */}
                  {film ? (
                    <button type="button" role="menuitem" aria-disabled={Boolean(film.off)} onClick={() => film.off || (close(), film.run())} data-testid="film-export">
                      <span>
                        Export film
                        {film.off ? <span className="olf-menu-why">{film.off}</span> : null}
                      </span>
                    </button>
                  ) : null}
                  {copy ? null : share("menuitem")}
                  <hr />
                  <button type="button" role="menuitem" onClick={() => (close(), onClose())} data-testid="all-shows">
                    All shows
                  </button>
                </>
              )}
            </More>
          </>
        ) : (
          <>
            <code className="top-file">{route.view === "cut" && ep?.file ? `${ep.file} · cut` : entry?.file || `spec: ${show.spec}`}</code>
            {checks}
            <button type="button" className="olf-x" title="Reload from disk" aria-label="Reload" onClick={onReload}>
              ↻
            </button>
            {guide}
            {/* Design "Share", named Export (COREPRODUC-699): the show as one .volf package (SPEC.md, Package). */}
            {copy || share()}
            <button type="button" className="ghost olf-small" onClick={onClose}>
              Close show
            </button>
          </>
        )}
      </span>
    </>
  );
}
