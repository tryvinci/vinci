import type { OlfClip, OlfCut, OlfGrade, OlfGradeProposal, OlfShow, OlfTakeProposal, OlfThread } from "./shows";

/**
 * The color grade of a clip in the Studio (COREPRODUC-905): the same matrix as the export
 * (`vinci_olf.grade.matrix`), so the preview shows the color that the exported film gets.
 */

/** The four sliders, in the order that the matrix applies them. */
export const GRADE_FIELDS = ["warmth", "brightness", "contrast", "saturation"] as const;

/** One press sets all four sliders. */
export const LOOKS: { name: string; grade: OlfGrade }[] = [
  { name: "Golden hour", grade: { warmth: 45, brightness: 8, contrast: 10, saturation: 15 } },
  { name: "Cold dusk", grade: { warmth: -45, brightness: -18, contrast: 10, saturation: -20 } },
  { name: "Noir", grade: { brightness: -5, contrast: 45, saturation: -100 } },
  { name: "Faded", grade: { warmth: 8, brightness: 12, contrast: -30, saturation: -30 } },
];

const LUMA = [0.2126, 0.7152, 0.0722];
const [RED, BLUE, GAIN, SLOPE] = [0.25, 0.35, 0.5, 0.5]; // what 100 does, as in vinci_olf/grade.py

/** A grade without its zeros, or null when nothing is left (as `clean_grade` writes it). */
export function cleanGrade(grade: OlfGrade | null | undefined): OlfGrade | null {
  const rows = GRADE_FIELDS.filter((key) => grade?.[key]).map((key) => [key, grade?.[key]]);
  return rows.length ? (Object.fromEntries(rows) as OlfGrade) : null;
}

/** True when two grades give the same color. */
export function sameGrade(a: OlfGrade | null | undefined, b: OlfGrade | null | undefined): boolean {
  return GRADE_FIELDS.every((key) => (a?.[key] || 0) === (b?.[key] || 0));
}

/**
 * The 12 numbers of a grade, or null: `vinci_olf.grade.matrix`, step by step in the same order, so the
 * two give equal numbers (tests/test_shows_grade.py).
 */
export function gradeMatrix(value: OlfGrade | null | undefined): number[] | null {
  const grade = cleanGrade(value);
  if (!grade) return null;
  const [warm, bright, contrast, color] = GRADE_FIELDS.map((key) => (grade[key] || 0) / 100);
  const green = (LUMA[2] * BLUE - LUMA[0] * RED) / LUMA[1];
  const tint = [1 + RED * warm, 1 + green * warm, 1 - BLUE * warm];
  const gain = (1 + GAIN * bright) * (1 + SLOPE * contrast);
  const keep = 1 + color;
  const round = (n: number) => Number(n.toFixed(6));
  return [0, 1, 2].flatMap((row) => {
    const mix = LUMA.map((luma, i) => luma * (1 - keep) + (i === row ? keep : 0));
    return [...mix.map((part, i) => round(gain * tint[i] * part)), round((-SLOPE * contrast) / 2)];
  });
}

/** The matrix as the `values` of an SVG `feColorMatrix`: a 0 (alpha) before each offset, then the alpha row. */
export function colorValues(matrix: readonly number[]): string {
  return [0, 4, 8].map((at) => [...matrix.slice(at, at + 3), 0, matrix[at + 3]].join(" ")).join(" ") + " 0 0 0 1 0";
}

/** A slider's value with its sign: `+40`, `-15`, `0`. */
export const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

/** A grade in words: `warmth +40, contrast +10`; "" when there is none. */
export function gradeText(grade: OlfGrade | null | undefined): string {
  return GRADE_FIELDS.filter((key) => grade?.[key]).map((key) => `${key} ${signed(grade?.[key] || 0)}`).join(", ");
}

/** The cut with another grade on one clip (its place in the cut), for the preview. */
export function withGrade(cut: OlfCut, index: number, grade: OlfGrade | null): OlfCut {
  return { ...cut, clips: cut.clips.map((clip) => (clip.index === index ? { ...clip, grade: cleanGrade(grade), matrix: gradeMatrix(grade) } : clip)) };
}

/**
 * A clip again after the cut changed: the clip at the same place when it still plays that shot, else the
 * nearest clip of the shot, else undefined (the shot left the cut).
 */
export function sameClip(cut: OlfCut | null | undefined, was: Pick<OlfClip, "index" | "shot">): OlfClip | undefined {
  const far = (clip: OlfClip) => Math.abs(clip.index - was.index);
  return cut?.clips.filter((clip) => clip.shot === was.shot).sort((a, b) => far(a) - far(b))[0];
}

/**
 * The clip of the cut that a proposal is about, or undefined when that is not sure: the place that the
 * engine gives (`at`) when it read this cut, else the same play of the same take with the same file, as
 * `vinci_olf.proposal._find`. A proposed take has no grade, so it has no clip here: Use it would take the
 * clip's own grade off.
 */
export function proposedClip(show: OlfShow, cut: OlfCut | null | undefined, { kind, episode, clip, at }: OlfGradeProposal | OlfTakeProposal): OlfClip | undefined {
  if (kind || !clip || !cut || cut.episode !== episode) return undefined;
  if (at?.revision === cut.revision) return cut.clips.find((row) => row.index === at?.clip);
  const plays = cut.clips.filter((row) => row.take === clip.take);
  const row = plays[clip.nth - 1];
  if (plays.length !== clip.of || show.takes[clip.take]?.output !== clip.output) return undefined;
  // `out` 0 is no trim; the cut has the clip's real end there, so only a set one can be compared.
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  return clip.of === 1 || (same(row.in, clip.in) && (!clip.out || same(row.out, clip.out))) ? row : undefined;
}

/** True when a thread has a proposed color that waits for the director. */
export const colorWaits = (thread: OlfThread): boolean => thread.messages.some(({ proposal }) => proposal?.state === "open" && proposal.current && !proposal.kind);
