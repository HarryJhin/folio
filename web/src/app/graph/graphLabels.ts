/**
 * Which node labels the graph draws, and where (pure, tested in graphLabels.test.ts). Text comes in with the zoom
 * instead of all of it being drawn at once, and a label is either there or not: none is left half transparent on a
 * still screen.
 *
 *  - The focus (hovered / selected node) and the centre of a local graph are ALWAYS labelled, unless a tooltip shows
 *    the focus's title instead; the focus's neighbours follow at any zoom, at the strength of the hover highlight.
 *  - A small graph (up to SMALL_GRAPH nodes): every label from just under `labelZoom` ("Text fade threshold").
 *  - A big one: the hubs (more than HUB_OVER_MEDIAN times the links of the median node, at most MAX_HUBS of those in
 *    view) at any zoom; every other label from REVEAL_AT of the reveal zoom, which is `labelZoom` or twice the zoom
 *    that fits the whole graph when that is more. So the fitted overview of a big graph is its hubs, whatever the
 *    window size.
 *  - Labels are placed by degree, ties nearest the centre of the canvas first. A label tries eight spots around its
 *    node (below, above, right, left, then the diagonals) and takes the first that stays on the canvas and clear of
 *    the labels already placed and of every node; a label with no clear spot is skipped. A hub, rather than lose its
 *    label, takes the spot clear of other labels that covers the fewest nodes.
 */

export interface LabelCandidate {
  id: string;
  /** Screen position of the node's centre (CSS px) and its radius on screen. */
  sx: number;
  sy: number;
  radiusPx: number;
  degree: number;
  text: string;
  isCenter: boolean;
}

export interface PlannedLabel {
  id: string;
  text: string;
  /** Anchor of the text on screen, CSS px: `y` is the top of the text, `x` its left, centre or right per `align`. */
  x: number;
  y: number;
  align: 'left' | 'center' | 'right';
  alpha: number;
}

/** A screen box, CSS px: [left, top, right, bottom]. */
export type Box = readonly [number, number, number, number];

export interface LabelPlanInput {
  /** Nodes in view, in any order. */
  candidates: readonly LabelCandidate[];
  /** All nodes of the graph (not only those in view): the size class decides how the zoom reveals labels. */
  total: number;
  k: number;
  labelZoom: number;
  /** The zoom that fits the whole graph in view (0 when unknown). */
  fitK?: number;
  /** Canvas size, CSS px: a label stays inside it. */
  width: number;
  height: number;
  /** The median degree of the graph's nodes: a hub has more than HUB_OVER_MEDIAN times that many links. */
  medianDegree: number;
  /** The hovered / selected node, or null. */
  focusId?: string | null;
  /** 0..1: how much a node is part of the hovered neighbourhood (its label is drawn at that strength). */
  heat?: (id: string) => number;
  /** 0..1: how much a label outside the focus steps back (1 when nothing is in focus). */
  dim?: (id: string) => number;
  /** Eases a zoom label's 0/1 step over time; returns the target as it is by default. */
  ease?: (id: string, target: number) => number;
  /** A tooltip showing a node's full title: that node's label is left out and the tooltip's box kept clear. */
  tooltip?: { id: string; box: Box } | null;
  /** A node whose label is left out (one a tooltip stood for a moment ago, while its highlight fades). */
  skipId?: string | null;
  /** Text width on screen, px. */
  measure: (text: string) => number;
  fontPx: number;
  /** Most labels besides the focus, its neighbours and the centre. */
  maxLabels: number;
}

/** Up to this many nodes every label comes in at `labelZoom`; above it the hubs lead. */
export const SMALL_GRAPH = 40;
export const MAX_HUBS = 15;
/** A hub has more than this many times the links of the median node. */
export const HUB_OVER_MEDIAN = 2;
/** The share of the reveal zoom from which a big graph shows every label. */
export const REVEAL_AT = 0.85;

/** A small graph's labels come in this far under the threshold. */
const SMALL_GRAPH_LEAD = 0.175;
const PAD = 3;
const CELL = 64;
const EDGE = 2;

class BoxGrid {
  private cells = new Map<number, Box[]>();
  private key(cx: number, cy: number): number {
    return cx * 100003 + cy;
  }
  private *touching(b: Box): Generator<Box> {
    for (let cx = Math.floor(b[0] / CELL); cx <= Math.floor(b[2] / CELL); cx++) {
      for (let cy = Math.floor(b[1] / CELL); cy <= Math.floor(b[3] / CELL); cy++) {
        const list = this.cells.get(this.key(cx, cy));
        if (list) for (const o of list) if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) yield o;
      }
    }
  }
  overlaps(b: Box): boolean {
    return !this.touching(b).next().done;
  }
  /** How many boxes overlap `b` (a box spanning several cells counted once). */
  count(b: Box): number {
    return new Set(this.touching(b)).size;
  }
  add(b: Box): void {
    for (let cx = Math.floor(b[0] / CELL); cx <= Math.floor(b[2] / CELL); cx++) {
      for (let cy = Math.floor(b[1] / CELL); cy <= Math.floor(b[3] / CELL); cy++) {
        const key = this.key(cx, cy);
        const list = this.cells.get(key);
        if (list) list.push(b);
        else this.cells.set(key, [b]);
      }
    }
  }
}

interface Spot {
  x: number;
  y: number;
  align: PlannedLabel['align'];
  box: Box;
}

/** The eight places a label may take around its node, in order of preference. */
function spotsAround(c: LabelCandidate, w: number, fontPx: number): Spot[] {
  const r = c.radiusPx;
  const below = c.sy + r + 2;
  const above = c.sy - r - 2 - fontPx;
  const middle = c.sy - fontPx / 2;
  const d = r + 2;
  const centred = (y: number): Spot => ({ x: c.sx, y, align: 'center', box: [c.sx - w / 2 - PAD, y - 1, c.sx + w / 2 + PAD, y + fontPx + 1] });
  const leftAligned = (x: number, y: number): Spot => ({ x, y, align: 'left', box: [x - PAD, y - 1, x + w + PAD, y + fontPx + 1] });
  const rightAligned = (x: number, y: number): Spot => ({ x, y, align: 'right', box: [x - w - PAD, y - 1, x + PAD, y + fontPx + 1] });
  return [
    centred(below),
    centred(above),
    leftAligned(c.sx + r + 4, middle),
    rightAligned(c.sx - r - 4, middle),
    leftAligned(c.sx + d, c.sy + d),
    rightAligned(c.sx - d, c.sy + d),
    leftAligned(c.sx + d, c.sy - d - fontPx),
    rightAligned(c.sx - d, c.sy - d - fontPx),
  ];
}

/** Whether the zoom shows the label of a node that is no hub: 0 or 1. */
export function zoomShows(total: number, k: number, labelZoom: number, fitK = 0): 0 | 1 {
  const from = total <= SMALL_GRAPH ? labelZoom - SMALL_GRAPH_LEAD : REVEAL_AT * Math.max(labelZoom, 2 * fitK);
  return k >= from ? 1 : 0;
}

/** The labels to draw, in drawing order. */
export function planLabels(input: LabelPlanInput): PlannedLabel[] {
  const { candidates, total, k, labelZoom, fitK = 0, width, height, medianDegree, focusId = null, tooltip = null, skipId = null, measure, fontPx, maxLabels } = input;
  const heat = input.heat ?? (() => 0);
  const dim = input.dim ?? (() => 1);
  const ease = input.ease ?? ((_id: string, target: number) => target);

  const labels = new BoxGrid();
  if (tooltip) labels.add(tooltip.box);
  const nodes = new BoxGrid();
  for (const c of candidates) nodes.add([c.sx - c.radiusPx, c.sy - c.radiusPx, c.sx + c.radiusPx, c.sy + c.radiusPx]);
  const onCanvas = (b: Box) => b[0] >= EDGE && b[2] <= width - EDGE && b[1] >= EDGE && b[3] <= height - EDGE;

  const out: PlannedLabel[] = [];
  const commit = (c: LabelCandidate, s: Spot, alpha: number) => {
    labels.add(s.box);
    out.push({ id: c.id, text: c.text, x: s.x, y: s.y, align: s.align, alpha });
    return true;
  };
  const place = (c: LabelCandidate, alpha: number, rule: 'force' | 'hub' | 'normal'): boolean => {
    const spots = spotsAround(c, measure(c.text), fontPx);
    for (const s of spots) if (onCanvas(s.box) && !labels.overlaps(s.box) && !nodes.overlaps(s.box)) return commit(c, s, alpha);
    if (rule === 'force') return commit(c, spots[0], alpha);
    if (rule === 'hub') {
      const open = spots.filter((s) => onCanvas(s.box) && !labels.overlaps(s.box));
      if (open.length) return commit(c, open.reduce((best, s) => (nodes.count(s.box) < nodes.count(best.box) ? s : best)), alpha);
    }
    return false;
  };

  const fromCentre = (c: LabelCandidate) => Math.hypot(c.sx - width / 2, c.sy - height / 2);
  const ordered = [...candidates].sort((a, b) => b.degree - a.degree || fromCentre(a) - fromCentre(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const tooltipId = tooltip?.id ?? null;

  // The centre and the focus first, never skipped (the focus gives way to a tooltip showing its title).
  for (const c of ordered) if (c.isCenter && c.id !== tooltipId) place(c, 1, 'force');
  for (const c of ordered) if (c.id === focusId && !c.isCenter && c.id !== tooltipId) place(c, 1, 'force');
  const done = (c: LabelCandidate) => c.isCenter || c.id === focusId || c.id === tooltipId || c.id === skipId;

  // Every other node: a hub, or a label the zoom shows (eased, so a step in the zoom fades it in or out).
  const strength = new Map<string, number>();
  const hubs = new Set<string>();
  for (const c of ordered) {
    if (done(c)) continue;
    if (total > SMALL_GRAPH && c.degree > HUB_OVER_MEDIAN * medianDegree && hubs.size < MAX_HUBS) {
      hubs.add(c.id);
      strength.set(c.id, 1);
    } else strength.set(c.id, ease(c.id, zoomShows(total, k, labelZoom, fitK)));
  }

  // The focus's neighbours next, at any zoom; then the rest.
  const rest: LabelCandidate[] = [];
  for (const c of ordered) {
    if (done(c)) continue;
    const h = heat(c.id);
    if (h > 0.01) place(c, Math.max(h, (strength.get(c.id) ?? 0) * dim(c.id)), 'normal');
    else rest.push(c);
  }
  let drawn = 0;
  for (const c of rest) {
    if (drawn >= maxLabels) break;
    const s = strength.get(c.id) ?? 0;
    if (s <= 0.02) continue;
    if (place(c, s * dim(c.id), hubs.has(c.id) ? 'hub' : 'normal')) drawn++;
  }
  return out;
}
