"use client";

import type { ReactNode } from "react";
import type { OlfQuestion } from "../lib/shows-activity";
import { effectTile, showTile, templateTile } from "../lib/tiles";
import { arrowFocus } from "./shows-direct";
import "./shows-templates.css";

/**
 * The templates of a new show (COREPRODUC-1013): three cards below the message field of the start page, and in the popup of
 * an agent that asks which one it is. What a template does (its words, what the agent asks and how it plans) is in the
 * engine (`vinci_olf/templates.py`).
 */

type Template = {
  /** Its ID in the engine (`POST /olf/start`). */
  id: "ad" | "movie" | "series";
  name: string;
  line: string;
  /** The words of the empty message field while it is chosen. */
  hint: string;
  /** What the person makes with it, with its article. */
  thing: string;
  view: () => ReactNode;
};

/** A picture of a small view; `crop`: its part, for a tile with more pictures in it (`background-size`, then its position). */
const Pic = ({ src, crop }: { src: string | null; crop?: [string, string] }) => <i style={{ backgroundImage: `url("${src}")`, ...(crop ? { backgroundSize: crop[0], backgroundPosition: crop[1] } : {}) }} />;

/** The step line below a picture: `on` are the steps with a colour. */
const Steps = ({ n, on = {} }: { n: number; on?: Record<number, string> }) => <u>{Array.from({ length: n }, (_, step) => <b key={step} className={on[step]} />)}</u>;

const FILMS: Parameters<typeof Pic>[0][] = [
  { src: effectTile("motion-clip") },
  { src: templateTile("cinema-sequence", ""), crop: ["206%", "0 100%"] },
  { src: templateTile("reframe", ""), crop: ["310%", "50% 22%"] },
  { src: templateTile("video-upscale", "") },
  { src: templateTile("product-reveal", "") },
  { src: effectTile("product-hero") },
];
const SCENES = [templateTile("cinema-still", ""), effectTile("cinema-still"), templateTile("emote", ""), templateTile("upscale-still", ""), templateTile("still-image", ""), templateTile("motion", "")];
const EPISODES = ["cliff-path", "stair", "oil", "light"];

export const TEMPLATES: readonly Template[] = [
  {
    id: "ad",
    name: "Ad campaign",
    line: "One film or more for a brand",
    hint: "Tell me about the brand and the film",
    thing: "an ad campaign",
    view: () => FILMS.map((film, n) => <span key={n}><Pic {...film} /><Steps n={3 + (n % 3)} /></span>),
  },
  { id: "movie", name: "Movie", line: "One story, scene by scene", hint: "Tell me the story in a few sentences", thing: "a movie", view: () => SCENES.map((src, n) => <Pic key={n} src={src} />) },
  {
    id: "series",
    name: "Series",
    line: "Seasons and episodes",
    hint: "Tell me about the world and the people in it",
    thing: "a series",
    view: () => EPISODES.map((name, n) => <span key={name}><Pic src={showTile(name)} /><Steps n={8} on={n === 0 ? { 0: "is-work", 1: "is-work" } : n === 2 ? { 4: "is-decide" } : {}} /></span>),
  },
];

/** The templates that a question of an agent offers, its own choice first: each option has the name of one. None for another question. */
export function askedTemplates(questions: readonly OlfQuestion[]): readonly Template[] {
  if (questions.length !== 1) return [];
  const found = questions[0].options.map(({ label }) => TEMPLATES.find((one) => one.name.toLowerCase() === label.toLowerCase()));
  return found.flatMap((one) => one || []).length === found.length ? (found as Template[]) : [];
}

/**
 * The cards: a choice of one. A press chooses, and a press on the chosen one takes the choice back. The arrow keys move
 * in the group and choose nothing, because a choice sends the focus to the message field.
 *
 * Args:
 *   list: The templates to choose from.
 *   chosen: The ID of the chosen template, or "".
 *   onChoose: Gets the new choice, or "".
 */
export function TemplateCards({ list = TEMPLATES, chosen, onChoose }: { list?: readonly Template[]; chosen: string; onChoose: (id: string) => void }) {
  const stop = list.some((one) => one.id === chosen) ? chosen : list[0].id; // Tab comes to one card
  return (
    <div className="olf-tpls" role="radiogroup" aria-label="Template" onKeyDown={(event) => arrowFocus(event, ".olf-tpl")} data-testid="templates">
      {list.map(({ id, name, line, view }) => (
        <button key={id} type="button" role="radio" className="olf-gcard olf-tpl" aria-checked={id === chosen} tabIndex={id === stop ? 0 : -1} onClick={() => onChoose(id === chosen ? "" : id)} data-testid="template" data-template={id}>
          <span className={`olf-gcard-still olf-mini is-${id}`} aria-hidden>
            {view()}
          </span>
          <span className="olf-gcard-words">
            <b className="olf-gcard-name">{name}</b>
            <span className="olf-gcard-facts">{line}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
