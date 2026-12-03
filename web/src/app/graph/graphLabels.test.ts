import { describe, expect, it } from 'vitest';
import { MAX_HUBS, planLabels, REVEAL_AT, SMALL_GRAPH, type Box, type LabelCandidate, type LabelPlanInput, type PlannedLabel } from './graphLabels';

/** `n` nodes on a wide grid (never touching): the first `hubs` have 20 links, the rest one. */
function grid(n: number, hubs = 0): LabelCandidate[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    sx: 100 + (i % 10) * 150,
    sy: 60 + Math.floor(i / 10) * 70,
    radiusPx: 4,
    degree: i < hubs ? 20 : 1,
    text: `Node ${i}`,
    isCenter: false,
  }));
}

const FONT = 12;
const measure = (t: string) => t.length * 6;
const base = (over: Partial<LabelPlanInput>): LabelPlanInput => ({
  candidates: [],
  total: 0,
  k: 1,
  labelZoom: 1.1,
  width: 1800,
  height: 1000,
  medianDegree: 1,
  measure,
  fontPx: FONT,
  maxLabels: 600,
  ...over,
});
const ids = (labels: Array<{ id: string }>) => labels.map((l) => l.id);

/** The screen box a planned label takes. */
function boxOf(l: PlannedLabel): Box {
  const w = measure(l.text);
  const x0 = l.align === 'center' ? l.x - w / 2 : l.align === 'left' ? l.x : l.x - w;
  return [x0, l.y, x0 + w, l.y + FONT];
}
const overlaps = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const circleBox = (c: LabelCandidate): Box => [c.sx - c.radiusPx, c.sy - c.radiusPx, c.sx + c.radiusPx, c.sy + c.radiusPx];

describe('planLabels: the zoom', () => {
  it('the fitted overview of a big graph labels its hubs: more than twice the links of the median, at most MAX_HUBS', () => {
    expect(ids(planLabels(base({ candidates: grid(109, 6), total: 109, k: 0.5, fitK: 0.5 }))).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5']);
    expect(planLabels(base({ candidates: grid(109, 30), total: 109, k: 0.5, fitK: 0.5 }))).toHaveLength(MAX_HUBS);
    // a leaf with one link besides its parent's has twice the median's: not a hub
    const withDegree = (degrees: Record<string, number>) => grid(109, 6).map((c) => (c.id in degrees ? { ...c, degree: degrees[c.id] } : c));
    expect(ids(planLabels(base({ candidates: withDegree({ n50: 2, n60: 3 }), total: 109, k: 0.5, fitK: 0.5 }))).sort()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n60']);
  });

  it('every other label comes in at once from REVEAL_AT of the reveal zoom (the threshold, or twice the fit)', () => {
    const candidates = grid(109, 6);
    const count = (k: number, fitK: number) => planLabels(base({ candidates, total: 109, k, fitK })).length;
    // fit 1: the reveal zoom is 2
    expect(count(2 * REVEAL_AT - 0.01, 1)).toBe(6);
    expect(count(2 * REVEAL_AT, 1)).toBe(109);
    // fit 0.25: the reveal zoom is the threshold, 1.1
    expect(count(1.1 * REVEAL_AT - 0.01, 0.25)).toBe(6);
    expect(count(1.1 * REVEAL_AT, 0.25)).toBe(109);
  });

  it('no label is left half transparent while nothing is in focus', () => {
    const candidates = grid(109, 6);
    for (const k of [0.3, 0.9, 1.5, 2.4]) {
      expect(planLabels(base({ candidates, total: 109, k, fitK: 1 })).every((l) => l.alpha === 1)).toBe(true);
    }
  });

  it('the caller eases the step: a label the zoom shows takes the eased strength', () => {
    const labels = planLabels(base({ candidates: grid(50), total: 50, k: 2, ease: (_id, target) => target * 0.4 }));
    expect(labels).toHaveLength(50);
    expect(labels.every((l) => l.alpha === 0.4)).toBe(true);
  });

  it('a small graph: no label under the threshold, every label from just under it', () => {
    const candidates = grid(SMALL_GRAPH);
    expect(planLabels(base({ candidates, total: SMALL_GRAPH, k: 0.8 }))).toHaveLength(0);
    expect(planLabels(base({ candidates, total: SMALL_GRAPH, k: 1.0 }))).toHaveLength(SMALL_GRAPH);
  });

  it('equal degrees: the nodes nearest the centre of the canvas come first', () => {
    const candidates = grid(30);
    const labels = planLabels(base({ candidates, total: 30, k: 2, width: 1000, height: 200, maxLabels: 2 }));
    const byDistance = [...candidates].sort((a, b) => Math.hypot(a.sx - 500, a.sy - 100) - Math.hypot(b.sx - 500, b.sy - 100));
    expect(ids(labels)).toEqual(ids(byDistance.slice(0, 2)));
  });
});

describe('planLabels: placement', () => {
  it('a label keeps clear of other nodes: blocked below, it goes above', () => {
    const top: LabelCandidate = { id: 'top', sx: 200, sy: 100, radiusPx: 4, degree: 1, text: 'Upper page', isCenter: false };
    const under: LabelCandidate = { id: 'under', sx: 200, sy: 114, radiusPx: 4, degree: 1, text: 'x', isCenter: false };
    const labels = planLabels(base({ candidates: [top, under], total: 2, k: 2 }));
    const label = labels.find((l) => l.id === 'top')!;
    expect(label.y).toBeLessThan(top.sy);
    for (const l of labels) for (const c of [top, under]) if (c.id !== l.id) expect(overlaps(boxOf(l), circleBox(c))).toBe(false);
  });

  it('no label covers a node or another label in a crowded graph', () => {
    const candidates = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, sx: 100 + (i % 12) * 40, sy: 100 + Math.floor(i / 12) * 22, radiusPx: 4, degree: 1, text: `Page ${i}`, isCenter: false }));
    const labels = planLabels(base({ candidates, total: 60, k: 2 }));
    expect(labels.length).toBeGreaterThan(0);
    for (const l of labels) {
      for (const c of candidates) if (c.id !== l.id) expect(overlaps(boxOf(l), circleBox(c))).toBe(false);
      for (const o of labels) if (o !== l) expect(overlaps(boxOf(l), boxOf(o))).toBe(false);
    }
  });

  it('a label stays on the canvas', () => {
    const edge: LabelCandidate = { id: 'edge', sx: 1790, sy: 990, radiusPx: 4, degree: 1, text: 'At the corner', isCenter: false };
    const [label] = planLabels(base({ candidates: [edge], total: 1, k: 2 }));
    const b = boxOf(label);
    expect(b[0]).toBeGreaterThanOrEqual(0);
    expect(b[2]).toBeLessThanOrEqual(1800);
    expect(b[3]).toBeLessThanOrEqual(1000);
  });

  it('a hub with no clear spot keeps its label where it covers the fewest nodes; another node goes without', () => {
    const hub: LabelCandidate = { id: 'hub', sx: 400, sy: 300, radiusPx: 8, degree: 9, text: 'Hub', isCenter: false };
    const leaf = (id: string, sx: number, sy: number): LabelCandidate => ({ id, sx, sy, radiusPx: 1, degree: 1, text: id, isCenter: false });
    // two nodes in each of the eight spots around the hub, but one in the spot above it
    const leaves = [
      leaf('b1', 396, 316), leaf('b2', 403, 316),
      leaf('a1', 400, 284),
      leaf('r1', 421, 298), leaf('r2', 425, 302),
      leaf('l1', 379, 298), leaf('l2', 375, 302),
      leaf('dr1', 419, 316), leaf('dr2', 423, 316),
      leaf('dl1', 381, 316), leaf('dl2', 377, 316),
      leaf('ur1', 419, 284), leaf('ur2', 423, 284),
      leaf('ul1', 381, 284), leaf('ul2', 377, 284),
    ];
    const plan = (h: LabelCandidate) => planLabels(base({ candidates: [h, ...leaves], total: 100, k: 0.5, fitK: 0.5, medianDegree: 1 }));
    const label = plan(hub).find((l) => l.id === 'hub')!;
    expect(label).toBeDefined();
    expect(label.align).toBe('center');
    expect(label.y).toBeLessThan(hub.sy);
    // the same node without hub status is left unlabelled
    expect(plan({ ...hub, degree: 1 }).find((l) => l.id === 'hub')).toBeUndefined();
  });
});

describe('planLabels: focus', () => {
  it('the focus and its neighbours are labelled at any zoom; the neighbours at the highlight strength, the others step back', () => {
    const candidates = grid(109, 6);
    const hot = new Set(['n100', 'n101', 'n105']);
    const labels = planLabels(base({ candidates, total: 109, k: 0.3, fitK: 0.5, focusId: 'n100', heat: (id) => (hot.has(id) && id !== 'n100' ? 0.6 : 0), dim: (id) => (hot.has(id) ? 1 : 0.25) }));
    expect(labels[0]).toMatchObject({ id: 'n100', alpha: 1 });
    expect(labels.find((l) => l.id === 'n101')?.alpha).toBe(0.6);
    expect(labels.find((l) => l.id === 'n105')?.alpha).toBe(0.6);
    const hubs = labels.filter((l) => !hot.has(l.id));
    expect(hubs).toHaveLength(6);
    expect(hubs.every((l) => l.alpha === 0.25)).toBe(true);
  });

  it('the centre of a local graph is always labelled', () => {
    const candidates = grid(5);
    candidates[4].isCenter = true;
    expect(ids(planLabels(base({ candidates, total: 5, k: 0.2 })))).toEqual(['n4']);
  });

  it('a tooltip stands in for the focus label and keeps its box clear', () => {
    const focus: LabelCandidate = { id: 'f', sx: 200, sy: 100, radiusPx: 5, degree: 1, text: 'A very long title…', isCenter: false };
    const near: LabelCandidate = { id: 'near', sx: 200, sy: 150, radiusPx: 4, degree: 1, text: 'Near', isCenter: false };
    const box: Box = [120, 106, 280, 160];
    const labels = planLabels(base({ candidates: [focus, near], total: 2, k: 2, focusId: 'f', tooltip: { id: 'f', box } }));
    expect(ids(labels)).not.toContain('f');
    for (const l of labels) expect(overlaps(boxOf(l), box)).toBe(false);
  });

  it('the label a tooltip stood for stays out while its highlight fades', () => {
    const labels = planLabels(base({ candidates: grid(5), total: 5, k: 2, skipId: 'n1', heat: (id) => (id === 'n1' ? 0.5 : 0) }));
    expect(ids(labels)).not.toContain('n1');
  });

  it('the cap on the other labels holds', () => {
    expect(planLabels(base({ candidates: grid(60), total: 60, k: 2, maxLabels: 8 }))).toHaveLength(8);
  });
});
