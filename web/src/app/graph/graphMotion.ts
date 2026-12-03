/**
 * Graph view, the timing half (pure, tested in graphMotion.test.ts): how values ease from one state to the next and
 * how the camera travels. With prefers-reduced-motion every change is applied at once.
 *
 *  - Hover and legend highlights, and a label the zoom reveals, ease over HOVER_MS (ease-out): short, because they
 *    follow the pointer.
 *  - "Fit", the zoom buttons and the zoom keys move the camera along d3's interpolateZoom path (zoom out, pan, zoom
 *    in, van Wijk and Nuij), for its suggested time clamped to CAMERA_MIN_MS..CAMERA_MAX_MS.
 *  - While the layout settles, the camera follows the fitted view smoothly (an exponential approach with time
 *    constant FOLLOW_MS) instead of jumping to it on every simulation tick.
 */
import { interpolateZoom } from 'd3-interpolate';

export const HOVER_MS = 150;
export const CAMERA_MIN_MS = 250;
export const CAMERA_MAX_MS = 400;
export const FOLLOW_MS = 90;
/** A new set of nodes (isNewNodeSet) fades in this long once it is laid out. */
export const FADE_IN_MS = 250;

/**
 * Whether none of `ids` was ever placed on this canvas, as with the first data or another space's graph on a canvas
 * the host keeps. Such a set is laid out before it is drawn and fades in. In any other set, such as one a filter
 * leaves or one that comes back when a search that hid every node is cleared, a node placed before starts from its
 * last place.
 */
export function isNewNodeSet(ids: readonly string[], placedBefore: ReadonlyMap<string, unknown>): boolean {
  return ids.length > 0 && !ids.some((id) => placedBefore.has(id));
}

export const easeOutCubic = (p: number): number => 1 - (1 - p) ** 3;
export const easeCubicInOut = (p: number): number => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);

/** A value on its way from `from` to `to`, started at `start` (ms). */
export interface Tween {
  from: number;
  to: number;
  start: number;
}

export const tweenAt = (value: number): Tween => ({ from: value, to: value, start: -Infinity });

function valueAt(t: Tween, now: number, ms: number): number {
  const p = (now - t.start) / ms;
  if (p >= 1) return t.to;
  return t.from + (t.to - t.from) * easeOutCubic(Math.max(0, p));
}

/**
 * One frame of easing: `ease(t, target)` aims the tween at `target` (from wherever it is now, when the target
 * changes) and returns its value at `now`. `moving` tells whether any tween eased this frame has yet to arrive.
 */
export function easingFrame(now: number, instant: boolean, ms = HOVER_MS) {
  const frame = {
    moving: false,
    ease(t: Tween, target: number): number {
      if (t.to !== target) {
        t.from = instant ? target : valueAt(t, now, ms);
        t.to = target;
        t.start = now;
      }
      if (instant) {
        t.from = t.to;
        return t.to;
      }
      const v = valueAt(t, now, ms);
      if (v !== t.to) frame.moving = true;
      return v;
    },
  };
  return frame;
}

export interface Transform {
  k: number;
  x: number;
  y: number;
}

/** What the camera shows: the world point at the centre of the canvas and the world width across it. */
export type View = [cx: number, cy: number, width: number];

export const viewOf = (t: Transform, w: number, h: number): View => [(w / 2 - t.x) / t.k, (h / 2 - t.y) / t.k, w / t.k];

export function transformOf(v: View, w: number, h: number): Transform {
  const k = w / v[2];
  return { k, x: w / 2 - v[0] * k, y: h / 2 - v[1] * k };
}

export interface CameraFlight {
  at: (p: number) => View;
  to: Transform;
  start: number;
  ms: number;
}

export function cameraFlight(from: Transform, to: Transform, w: number, h: number, now: number): CameraFlight {
  const path = interpolateZoom(viewOf(from, w, h), viewOf(to, w, h));
  return { at: (p) => path(easeCubicInOut(p)) as View, to, start: now, ms: Math.max(CAMERA_MIN_MS, Math.min(CAMERA_MAX_MS, path.duration)) };
}

/** The camera after one frame of following `target`, `dt` ms after the last one; null once it has arrived. */
export function followStep(current: Transform, target: Transform, dt: number, w: number, h: number): Transform | null {
  const a = viewOf(current, w, h);
  const b = viewOf(target, w, h);
  const f = 1 - Math.exp(-dt / FOLLOW_MS);
  const next = transformOf([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] * (b[2] / a[2]) ** f], w, h);
  const v = viewOf(next, w, h);
  const closeEnough = Math.hypot(b[0] - v[0], b[1] - v[1]) * next.k < 0.5 && Math.abs(v[2] / b[2] - 1) < 0.002;
  return closeEnough ? null : next;
}
