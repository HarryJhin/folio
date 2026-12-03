import { describe, expect, it } from 'vitest';
import { CAMERA_MAX_MS, CAMERA_MIN_MS, cameraFlight, easingFrame, followStep, HOVER_MS, isNewNodeSet, transformOf, tweenAt, viewOf } from './graphMotion';

describe('easingFrame', () => {
  it('eases out towards a new target over HOVER_MS, and turns back from where it is', () => {
    const t = tweenAt(1);
    expect(easingFrame(0, false).ease(t, 0.18)).toBe(1);
    const half = easingFrame(HOVER_MS / 2, false);
    const v = half.ease(t, 0.18);
    expect(half.moving).toBe(true);
    expect(v).toBeLessThan(1 - (1 - 0.18) / 2); // ease-out: past the linear midpoint
    const back = easingFrame(HOVER_MS / 2, false);
    expect(back.ease(t, 1)).toBeCloseTo(v);
    const done = easingFrame(HOVER_MS * 1.5 + 1, false);
    expect(done.ease(t, 1)).toBe(1);
    expect(done.moving).toBe(false);
  });

  it('with reduced motion the value is at its target at once', () => {
    const t = tweenAt(1);
    const frame = easingFrame(0, true);
    expect(frame.ease(t, 0.18)).toBe(0.18);
    expect(frame.moving).toBe(false);
  });
});

describe('camera', () => {
  const w = 800;
  const h = 600;

  it('a flight starts at the current view, ends at the target and takes 250–400 ms', () => {
    const from = { k: 1, x: 0, y: 0 };
    for (const to of [{ k: 1.3, x: -120, y: -90 }, { k: 0.2, x: 300, y: 200 }, { k: 6, x: -3000, y: -2000 }]) {
      const flight = cameraFlight(from, to, w, h, 0);
      expect(flight.ms).toBeGreaterThanOrEqual(CAMERA_MIN_MS);
      expect(flight.ms).toBeLessThanOrEqual(CAMERA_MAX_MS);
      const start = transformOf(flight.at(0), w, h);
      const end = transformOf(flight.at(1), w, h);
      for (const key of ['k', 'x', 'y'] as const) {
        expect(start[key]).toBeCloseTo(from[key], 6);
        expect(end[key]).toBeCloseTo(to[key], 6);
      }
    }
  });

  it('following moves part of the way each frame and stops once it is there', () => {
    const target = { k: 2, x: -400, y: -300 };
    let t: { k: number; x: number; y: number } | null = { k: 1, x: 0, y: 0 };
    const first = followStep(t, target, 16, w, h)!;
    expect(first.k).toBeGreaterThan(1);
    expect(first.k).toBeLessThan(2);
    let frames = 0;
    while (t && frames < 200) {
      t = followStep(t, target, 16, w, h);
      frames++;
    }
    expect(t).toBeNull();
    expect(frames).toBeLessThan(60); // about a second at 60 fps
    expect(viewOf(target, w, h)[2]).toBeCloseTo(w / 2);
  });
});

describe('isNewNodeSet', () => {
  const placed = new Map(['a', 'b'].map((id) => [id, { x: 0, y: 0 }]));

  it('a set of which no node was ever placed on the canvas is new', () => {
    expect(isNewNodeSet(['a', 'b'], new Map())).toBe(true);
    expect(isNewNodeSet(['c', 'd'], placed)).toBe(true);
  });

  it('a set with a node placed before is not, nor is an empty one', () => {
    expect(isNewNodeSet(['a', 'c'], placed)).toBe(false);
    // a search that hid every node, cleared
    expect(isNewNodeSet(['a', 'b'], placed)).toBe(false);
    expect(isNewNodeSet([], new Map())).toBe(false);
  });
});
