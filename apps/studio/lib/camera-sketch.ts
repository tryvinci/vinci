/**
 * The camera move mini-preview's drawing: a small fixed world (a floor grid, a box and two pins)
 * seen through the shot camera as `cameraPose` plays a move, so the preview moves exactly as the
 * scene lab and the pin video do. Pure math with no three.js and no video file: the Studio tests
 * load it, and `shows-camera-preview.tsx` draws it as SVG. `handheld` and `shake` (which the lab
 * keeps still) get a small drift or jitter of the aim, so a person sees what the words ask a model for.
 */
import { type ShotMove, type V3, cameraPose, verticalFov } from "./scenelab";

/** The preview's camera: a medium-wide shot of the first pin from 9 m, at eye height. */
export const SKETCH_CAMERA: { at: V3; looks_at: V3 } = { at: [0, 1.6, 9], looks_at: [0, 1.0, 0] };
/** The preview's two people (feet and height), as pins. */
export const SKETCH_PINS: { at: V3; h: number }[] = [
  { at: [0, 0, 0], h: 1.7 },
  { at: [1.6, 0, -1.8], h: 1.6 },
];
const NEAR = 0.1; // metres: nearer lines are clipped
type Seg = [V3, V3];
// The floor grid (every 1.5 m) and a box at the left, for parallax.
const GRID: Seg[] = [
  ...[-6, -4.5, -3, -1.5, 0, 1.5, 3, 4.5, 6].map((x): Seg => [[x, 0, -10], [x, 0, 5]]),
  ...[-10, -8.5, -7, -5.5, -4, -2.5, -1, 0.5, 2, 3.5, 5].map((z): Seg => [[-6, 0, z], [6, 0, z]]),
];
const BOX: Seg[] = (() => {
  const [x0, x1, z0, z1, h] = [-2.6, -1.6, -1.2, -0.2, 0.9];
  const c = (x: number, y: number, z: number): V3 => [x, y, z];
  const ring = (y: number) => [c(x0, y, z0), c(x1, y, z0), c(x1, y, z1), c(x0, y, z1)];
  const [lo, hi] = [ring(0), ring(h)];
  return [0, 1, 2, 3].flatMap((i): Seg[] => [[lo[i], lo[(i + 1) % 4]], [hi[i], hi[(i + 1) % 4]], [lo[i], hi[i]]]);
})();

const vSub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vDot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vCross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vUnit = (a: V3): V3 => {
  const n = Math.hypot(...a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** The aim's drift (`handheld`) or jitter (`shake`) at loop time `u` (0..1), as yaw and pitch in
 * radians; whole sine cycles per loop, so the preview loops with no jump. Other moves: none.
 *
 * @param move The shot's camera words; `shake` takes its size from `amount` (default 0.02).
 * @param u Time in the preview's loop, 0..1.
 * @param vfov The lens's vertical field in radians (a shake's size is a part of the frame).
 */
export function wobble(move: ShotMove, u: number, vfov: number): [number, number] {
  const s = 2 * Math.PI * u;
  if (move.move === "handheld") return [0.012 * Math.sin(s) + 0.006 * Math.sin(3 * s + 1), 0.009 * Math.sin(2 * s + 2) + 0.004 * Math.sin(5 * s)];
  if (move.move !== "shake") return [0, 0];
  const size = Math.min(Math.max(move.amount ?? 0.02, 0.005), 0.1) * vfov;
  return [size * Math.sin(23 * s), size * Math.sin(31 * s + 2)];
}

/** One preview frame: the world's lines and pins in frame units (0..1 across and down).
 * `pins[i].x` is the foot's centre, `y` the foot, `top` the head, `w` the width; a pin behind the
 * camera is left out.
 */
export type Sketch = { lines: [number, number, number, number][]; pins: { x: number; y: number; top: number; w: number }[] };

/** Draw the preview world under the shot's move at time `t`.
 *
 * @param move The shot's camera words: move, direction, amount, ease and lens.
 * @param t Time in the move, 0..1 (eased by `move.ease`, as `cameraPose` plays it).
 * @param aspect The frame shape as width over height.
 * @param u Loop time for the handheld drift or the shake (defaults to `t`).
 * @returns The lines and pins in frame units.
 */
export function sketchFrame(move: ShotMove & { lens?: string }, t: number, aspect = 16 / 9, u = t): Sketch {
  const pose = cameraPose(SKETCH_CAMERA, move, t, aspect);
  const vfov = (verticalFov(move.lens, aspect) * Math.PI) / 180;
  const [yaw, pitch] = wobble(move, u, vfov);
  const ahead = vUnit(vSub(pose.looks_at, pose.at));
  const side = vUnit(vCross(ahead, [0, 1, 0]));
  const lift = vCross(side, ahead);
  // A small turn of the aim: the drift or the jitter (none for the other moves).
  const fwd = vUnit([0, 1, 2].map((k) => ahead[k] + side[k] * yaw + lift[k] * pitch) as V3);
  const right = vUnit(vCross(fwd, [0, 1, 0]));
  const up = vCross(right, fwd);
  const [tv, th] = [Math.tan(vfov / 2), Math.tan(vfov / 2) * aspect];
  const view = (p: V3): V3 => {
    const v = vSub(p, pose.at);
    return [vDot(v, right), vDot(v, up), vDot(v, fwd)];
  };
  const screen = ([x, y, z]: V3): [number, number] => [0.5 + x / (2 * th * z), 0.5 - y / (2 * tv * z)];
  const lines: Sketch["lines"] = [];
  for (const [a, b] of [...GRID, ...BOX]) {
    let [va, vb] = [view(a), view(b)];
    if (va[2] < NEAR && vb[2] < NEAR) continue;
    // Clip the part behind the camera at the near plane.
    if (va[2] < NEAR || vb[2] < NEAR) {
      const k = (NEAR - va[2]) / (vb[2] - va[2]);
      const cut = [0, 1, 2].map((i) => va[i] + (vb[i] - va[i]) * k) as V3;
      if (va[2] < NEAR) va = cut;
      else vb = cut;
    }
    lines.push([...screen(va), ...screen(vb)]);
  }
  const pins = SKETCH_PINS.flatMap(({ at, h }) => {
    const [foot, head] = [view(at), view([at[0], h, at[2]])];
    if (foot[2] < NEAR || head[2] < NEAR) return [];
    const [x, y] = screen(foot);
    return [{ x, y, top: screen(head)[1], w: 0.45 / (2 * th * foot[2]) }];
  });
  return { lines, pins };
}

/** The camera's way on the floor plan (x, z) from the start to the end of the move, in `steps` steps. */
export function sketchPath(move: ShotMove & { lens?: string }, steps = 12, aspect = 16 / 9): [number, number][] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const { at } = cameraPose(SKETCH_CAMERA, move, i / steps, aspect);
    return [at[0], at[2]];
  });
}

/** A move in words for the preview's caption: `Pan right · 0.3 · ease in out`. */
export function moveWords(move: ShotMove): string {
  if (!move.move || move.move === "static") return "Static · the camera holds";
  const say = (word: string) => word.replace(/_/g, " ");
  const head = say(move.move).replace(/^./, (c) => c.toUpperCase());
  return [move.direction ? `${head} ${move.direction}` : head, move.amount === undefined ? "" : String(move.amount), move.ease ? `ease ${say(move.ease)}` : ""]
    .filter(Boolean)
    .join(" · ");
}
