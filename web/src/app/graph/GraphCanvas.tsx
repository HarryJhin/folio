/**
 * Graph view, the drawing half: a <canvas> (2D) driven by d3-force.
 *
 * Why d3-force + our own canvas rather than a graph library: it is the same
 * force model as Obsidian's graph (centre, repel, link force, link distance map
 * one-to-one onto forceX/Y, forceManyBody, forceLink), it is ~15 KB gzipped
 * with no further dependencies (force-graph pulls ~10 packages and its own DOM
 * tooltips; sigma needs WebGL and a separate layout package), and a canvas we
 * draw ourselves takes the page's light/dark colours, culls what is off screen
 * and batches the edges and nodes into one path per style and opacity step —
 * 5k nodes / 20k edges stay interactive.
 *
 * Interactions: wheel / pinch zoom, drag the background to pan, drag a node to
 * move it (dropped, it springs back into the layout), hover highlights the node
 * and its neighbours, a click opens the page. A title cut short on the canvas
 * shows whole in a tooltip under its node. On touch the first tap selects
 * (title + an "Open" button from the host), so a finger can read before it
 * navigates. Highlights, revealed labels and the camera of "fit" and the zoom
 * buttons ease (graphMotion.ts). A set of nodes none of which this canvas has
 * placed before is laid out, fitted and then faded in; in any other set a
 * node placed before starts from its last place. With prefers-reduced-motion
 * the layout is computed in one go and nothing animates.
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import { getColorScheme, subscribeColorScheme, type ColorScheme } from '../../diagrams/colorScheme';
import { planLabels, type Box, type LabelCandidate } from './graphLabels';
import { cameraFlight, easingFrame, FADE_IN_MS, followStep, isNewNodeSet, transformOf, tweenAt, type CameraFlight, type Transform, type Tween } from './graphMotion';
import { neighbourhood, type GraphSettings, type ViewLink, type ViewNode } from './graphModel';

interface SimNode extends SimulationNodeDatum {
  id: string;
  view: ViewNode;
  /** Opacity: faded outside the hovered neighbourhood or the highlighted group. */
  fade: Tween;
  /** Part of the hovered neighbourhood: its label is drawn at this strength. */
  heat: Tween;
  /** Its label as the zoom reveals it. */
  shown: Tween;
  /** This frame's values of `fade` and `heat`. */
  fadeNow: number;
  heatNow: number;
}
type SimLink = SimulationLinkDatum<SimNode> & { count: number; tree: boolean; lit: Tween; heat: Tween };

export interface GraphCanvasHandle {
  /** Moves the camera to the whole graph. */
  fit: () => void;
  /** Zooms around the centre of the canvas. */
  zoomBy: (factor: number) => void;
  /** Fits the next nodes the host passes, and keeps them in view while they settle (after a filter changes). */
  refit: () => void;
}

export interface GraphCanvasProps {
  nodes: ViewNode[];
  links: ViewLink[];
  settings: GraphSettings;
  /** A page node was clicked (or a selected node's "Open" pressed). */
  onOpen: (node: ViewNode) => void;
  /** Touch selection / keyboard-free hover, for the host to show a card. */
  onSelect?: (node: ViewNode | null) => void;
  selectedId?: string | null;
  /** Nodes to bring forward (a legend entry under the pointer); the others fade as around a hovered node. */
  highlight?: ReadonlySet<string> | null;
  /** Screen space (px) the host's overlays take at the top and the bottom of the canvas, kept free when fitting. */
  fitInsets?: () => { top: number; bottom: number };
  /** Small panel (local graph beside the page): smaller labels, fewer of them. */
  compact?: boolean;
  ariaLabel: string;
  handleRef?: Ref<GraphCanvasHandle>;
}

interface Theme {
  link: string;
  linkHot: string;
  label: string;
  labelHalo: string;
  ring: string;
}

const THEMES: Record<ColorScheme, Theme> = {
  light: { link: 'rgba(100,116,139,0.35)', linkHot: 'rgba(79,70,229,0.85)', label: '#262626', labelHalo: 'rgba(255,255,255,0.85)', ring: '#171717' },
  dark: { link: 'rgba(148,163,184,0.28)', linkHot: 'rgba(165,180,252,0.9)', label: '#e5e5e5', labelHalo: 'rgba(10,10,10,0.8)', ring: '#fafafa' },
};

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Opacity of a node outside the focus, and of an edge (as a share of its normal opacity). */
const FADED = 0.18;
const LINK_FADED = 0.22;
/** Opacity steps the batches are drawn in (FADED is one of them). */
const LEVELS = 50;

/** Before the first frame the layout runs until it is this calm, or for this long, so the graph appears settled. */
const WARM_UP_ALPHA = 0.05;
const WARM_UP_MS = 150;

/** Space kept round the graph when it is fitted, px. */
const FIT_MARGIN = 40;

/** Longest label (characters, before the ellipsis) on the full canvas and on the small local-graph canvas. */
const LABEL_CHARS = 39;
const COMPACT_LABEL_CHARS = 16;

function labelText(title: string, compact: boolean): string {
  const keep = compact ? COMPACT_LABEL_CHARS : LABEL_CHARS;
  return title.length > keep + 1 ? `${title.slice(0, keep).trimEnd()}…` : title;
}

export function GraphCanvas({ nodes, links, settings, onOpen, onSelect, selectedId, highlight = null, fitInsets, compact = false, ariaLabel, handleRef }: GraphCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const simNodesRef = useRef<Map<string, SimNode>>(new Map());
  /** Where each node last stood, so that one the host filtered out comes back to its place. */
  const lastPlaceRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const simLinksRef = useRef<SimLink[]>([]);
  const transformRef = useRef<Transform>({ k: 1, x: 0, y: 0 });
  const cameraRef = useRef<CameraFlight | null>(null);
  const followRef = useRef<Transform | null>(null);
  const sizeRef = useRef({ w: 300, h: 200, dpr: 1 });
  const aspectRef = useRef(1);
  const medianDegreeRef = useRef(0);
  const hoverRef = useRef<string | null>(null);
  const hotRef = useRef<Set<string> | null>(null);
  /** The node whose full title the tooltip shows, and the one it showed last (its label waits for its highlight to fade). */
  const tipForRef = useRef<string | null>(null);
  const tipGhostRef = useRef<string | null>(null);
  const fitKRef = useRef(0);
  const widthCacheRef = useRef<{ font: number; map: Map<string, number> }>({ font: 0, map: new Map() });
  const frameRef = useRef(0);
  const lastFrameRef = useRef(0);
  // Keep the whole graph in view while the layout spreads out — until the viewer zooms or pans themselves.
  const autoFitRef = useRef(true);
  const userMovedRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const selectedRef = useRef<string | null>(selectedId ?? null);
  selectedRef.current = selectedId ?? null;
  const highlightRef = useRef(highlight);
  highlightRef.current = highlight;
  const fitInsetsRef = useRef(fitInsets);
  fitInsetsRef.current = fitInsets;
  const linksRef = useRef(links);
  linksRef.current = links;
  const [scheme, setScheme] = useState<ColorScheme>(() => getColorScheme());
  const schemeRef = useRef(scheme);
  schemeRef.current = scheme;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  useEffect(() => subscribeColorScheme(setScheme), []);

  // ---------- drawing ----------
  const draw = useCallback(() => {
    frameRef.current = 0;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const now = performance.now();
    const dt = lastFrameRef.current ? Math.min(64, now - lastFrameRef.current) : 16;
    lastFrameRef.current = now;
    const instant = prefersReducedMotion();
    const { w, h, dpr } = sizeRef.current;

    // The camera: a flight ("fit", the zoom buttons), else following the fitted view while the layout settles.
    let moving = false;
    const flight = cameraRef.current;
    if (flight) {
      const p = instant ? 1 : Math.min(1, (now - flight.start) / flight.ms);
      if (p < 1) {
        transformRef.current = transformOf(flight.at(p), w, h);
        moving = true;
      } else {
        transformRef.current = flight.to;
        cameraRef.current = null;
      }
    } else if (followRef.current) {
      const next = instant ? null : followStep(transformRef.current, followRef.current, dt, w, h);
      if (next) {
        transformRef.current = next;
        moving = true;
      } else {
        transformRef.current = followRef.current;
        followRef.current = null;
      }
    }

    const { k, x, y } = transformRef.current;
    const s = settingsRef.current;
    const theme = THEMES[schemeRef.current];
    const motion = easingFrame(now, instant);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * x, dpr * y);

    const focus = hoverRef.current ?? selectedRef.current;
    const hot = focus ? (hotRef.current ??= neighbourhood(focus, linksRef.current)) : null;
    const lit = hot ?? highlightRef.current;
    // Visible world rectangle, with a margin, for culling.
    const pad = 40 / k;
    const x0 = -x / k - pad;
    const y0 = -y / k - pad;
    const x1 = (w - x) / k + pad;
    const y1 = (h - y) / k + pad;
    const inView = (n: SimNode) => n.x! >= x0 && n.x! <= x1 && n.y! >= y0 && n.y! <= y1;
    const level = (v: number) => Math.round(v * LEVELS);

    // Edges, in batches of style and opacity step: the plain ones, then the hovered node's on top.
    const lw = (0.8 * s.linkThickness) / Math.max(0.35, Math.sqrt(k));
    const simLinks = simLinksRef.current;
    const plain = new Map<number, SimLink[]>();
    const glowing = new Map<number, SimLink[]>();
    const add = (batches: Map<number, SimLink[]>, key: number, l: SimLink) => {
      const list = batches.get(key);
      if (list) list.push(l);
      else batches.set(key, [l]);
    };
    for (const l of simLinks) {
      const a = l.source as SimNode;
      const b = l.target as SimNode;
      const isHot = !!hot && (a.id === focus || b.id === focus);
      const shown = !lit ? 1 : hot ? (isHot ? 1 : 0) : lit.has(a.id) && lit.has(b.id) ? 1 : 0;
      const litNow = motion.ease(l.lit, shown);
      const heatNow = motion.ease(l.heat, isHot ? 1 : 0);
      if ((a.x! < x0 && b.x! < x0) || (a.x! > x1 && b.x! > x1) || (a.y! < y0 && b.y! < y0) || (a.y! > y1 && b.y! > y1)) continue;
      const tree = l.tree ? 1 : 0;
      add(plain, level(litNow) * 2 + tree, l);
      if (heatNow > 0.01) add(glowing, level(heatNow) * 2 + tree, l);
    }
    const arrows = s.arrows && (simLinks.length < 4000 || k > 1);
    const arrowSize = Math.max(3, 4 * s.linkThickness) / Math.max(0.6, Math.sqrt(k));
    // Tree edges (parent → child, not links): dashed and thinner.
    const treeDash = [4 / k, 3 / k];
    const strokeBatch = (list: SimLink[], tree: boolean, color: string, arrowColor: string, width: number, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (const l of list) {
        const a = l.source as SimNode;
        const b = l.target as SimNode;
        ctx.moveTo(a.x!, a.y!);
        ctx.lineTo(b.x!, b.y!);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (tree) ctx.setLineDash(treeDash);
      ctx.stroke();
      if (tree) ctx.setLineDash([]);
      if (!arrows || tree) return; // a tree edge is no link: no arrow
      ctx.beginPath();
      for (const l of list) {
        const a = l.source as SimNode;
        const b = l.target as SimNode;
        if (!inView(b)) continue;
        const dx = b.x! - a.x!;
        const dy = b.y! - a.y!;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const tipX = b.x! - ux * (b.view.radius + 1);
        const tipY = b.y! - uy * (b.view.radius + 1);
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * arrowSize - uy * arrowSize * 0.5, tipY - uy * arrowSize + ux * arrowSize * 0.5);
        ctx.lineTo(tipX - ux * arrowSize + uy * arrowSize * 0.5, tipY - uy * arrowSize - ux * arrowSize * 0.5);
        ctx.closePath();
      }
      ctx.fillStyle = arrowColor;
      ctx.fill();
    };
    const plainArrow = theme.link.replace(/0\.\d+\)$/, '0.6)');
    for (const [key, list] of plain) {
      const tree = key % 2 === 1;
      strokeBatch(list, tree, theme.link, plainArrow, tree ? lw * 0.7 : lw, LINK_FADED + ((1 - LINK_FADED) * (key >> 1)) / LEVELS);
    }
    for (const [key, list] of glowing) {
      const tree = key % 2 === 1;
      const heat = (key >> 1) / LEVELS;
      strokeBatch(list, tree, theme.linkHot, theme.linkHot, (tree ? lw * 0.7 : lw) * (1 + 0.6 * heat), heat);
    }

    // Nodes, batched by opacity step, shape and colour; faded ones first.
    const all = [...simNodesRef.current.values()];
    const batches = new Map<string, SimNode[]>();
    for (const n of all) {
      n.fadeNow = motion.ease(n.fade, !lit || lit.has(n.id) ? 1 : FADED);
      n.heatNow = motion.ease(n.heat, hot?.has(n.id) ? 1 : 0);
      if (!inView(n)) continue;
      const key = `${String(level(n.fadeNow)).padStart(2, '0')}|${n.view.kind === 'file' ? 's' : n.view.kind === 'unresolved' ? 'r' : n.view.space ? 'o' : 'c'}|${n.view.color}`;
      const list = batches.get(key);
      if (list) list.push(n);
      else batches.set(key, [n]);
    }
    for (const [key, list] of [...batches.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const [opacity, shape, color] = key.split('|');
      ctx.globalAlpha = Number(opacity) / LEVELS;
      ctx.beginPath();
      for (const n of list) {
        const r = n.view.radius;
        if (shape === 's') {
          ctx.rect(n.x! - r, n.y! - r, r * 2, r * 2);
        } else {
          ctx.moveTo(n.x! + r, n.y!);
          ctx.arc(n.x!, n.y!, r, 0, Math.PI * 2);
        }
      }
      if (shape === 'r') {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5 / Math.sqrt(k);
        ctx.setLineDash([2 / k, 2 / k]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (shape === 'o') {
        // A page of another space: a pale disc with a solid ring in its colour.
        const alpha = ctx.globalAlpha;
        ctx.globalAlpha = alpha * 0.3;
        ctx.fillStyle = color;
        ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 / Math.sqrt(k);
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Rings: the centre of a local graph, the selected node.
    for (const id of [selectedRef.current, ...all.filter((n) => n.view.isCenter).map((n) => n.id)]) {
      const n = id ? simNodesRef.current.get(id) : undefined;
      if (!n) continue;
      ctx.beginPath();
      if (compact && n.view.isCenter) {
        // The local graph's current page: a soft halo in the node's own colour instead of a hard outline.
        ctx.arc(n.x!, n.y!, n.view.radius + 3.5 / k, 0, Math.PI * 2);
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = n.view.color;
        ctx.lineWidth = 2.5 / k;
        ctx.stroke();
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.arc(n.x!, n.y!, n.view.radius + 2.5 / k, 0, Math.PI * 2);
      ctx.strokeStyle = theme.ring;
      ctx.lineWidth = 1.5 / k;
      ctx.stroke();
    }

    // Labels: screen-size text, chosen and placed by graphLabels.ts.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fontPx = compact ? 10 : 12;
    ctx.font = `${fontPx}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const widths = widthCacheRef.current;
    if (widths.font !== fontPx) {
      widths.font = fontPx;
      widths.map.clear();
    }
    const measure = (text: string) => {
      let width = widths.map.get(text);
      if (width === undefined) {
        width = ctx.measureText(text).width;
        widths.map.set(text, width);
      }
      return width;
    };
    const candidates: LabelCandidate[] = [];
    for (const n of all) {
      if (!inView(n)) continue;
      candidates.push({ id: n.id, sx: n.x! * k + x, sy: n.y! * k + y, radiusPx: n.view.radius * k, degree: n.view.degree, text: labelText(n.view.title, compact), isCenter: n.view.isCenter });
    }
    const tipNode = tipForRef.current && tipForRef.current === hoverRef.current ? simNodesRef.current.get(tipForRef.current) : undefined;
    const tooltip = tipNode ? { id: tipNode.id, box: placeTooltip(tipRef.current, tipNode, transformRef.current, w, h) } : null;
    const ghost = tipGhostRef.current ? simNodesRef.current.get(tipGhostRef.current) : undefined;
    if (ghost && (hoverRef.current || ghost.heatNow <= 0.01)) tipGhostRef.current = null;
    const nodeOf = (id: string) => simNodesRef.current.get(id);
    const planned = planLabels({
      candidates,
      total: all.length,
      k,
      labelZoom: s.labelZoom,
      fitK: fitKRef.current,
      width: w,
      height: h,
      medianDegree: medianDegreeRef.current,
      focusId: focus,
      heat: (id) => nodeOf(id)?.heatNow ?? 0,
      // While something is in focus the other labels step back with their nodes.
      dim: (id) => 0.25 + (0.75 * ((nodeOf(id)?.fadeNow ?? 1) - FADED)) / (1 - FADED),
      ease: (id, target) => {
        const n = nodeOf(id);
        return n ? motion.ease(n.shown, target) : target;
      },
      tooltip,
      skipId: tipGhostRef.current,
      measure,
      fontPx,
      maxLabels: compact ? 8 : 600,
    });
    for (const label of planned) {
      ctx.globalAlpha = label.alpha;
      ctx.textAlign = label.align;
      ctx.strokeStyle = theme.labelHalo;
      ctx.lineWidth = 3;
      ctx.strokeText(label.text, label.x, label.y);
      ctx.fillStyle = theme.label;
      ctx.fillText(label.text, label.x, label.y);
    }
    ctx.globalAlpha = 1;
    if ((moving || motion.moving) && !frameRef.current) frameRef.current = requestAnimationFrame(draw);
  }, [compact]);

  const requestDraw = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(draw);
  }, [draw]);

  useEffect(() => {
    hotRef.current = null; // the highlighted neighbourhood follows the selection
    requestDraw();
  }, [scheme, selectedId, highlight, settings.arrows, settings.labelZoom, settings.linkThickness, requestDraw]);

  // ---------- fit / zoom ----------
  const fitTarget = useCallback((): Transform | null => {
    const list = [...simNodesRef.current.values()];
    if (!list.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of list) {
      minX = Math.min(minX, n.x! - n.view.radius);
      minY = Math.min(minY, n.y! - n.view.radius);
      maxX = Math.max(maxX, n.x! + n.view.radius);
      maxY = Math.max(maxY, n.y! + n.view.radius + 14);
    }
    const { w, h } = sizeRef.current;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    if (compact) {
      // Padding all round, and every node's (truncated, centred) label counted by its own width, so nothing is clipped.
      const pad = 12;
      let kx = 1.6;
      for (const n of list) {
        const text = n.view.title.length > COMPACT_LABEL_CHARS + 1 ? COMPACT_LABEL_CHARS + 1 : n.view.title.length;
        const half = Math.max(n.view.radius + 4, (text * 5.3) / 2);
        const dx = Math.abs(n.x! - cx);
        if (dx > 0) kx = Math.min(kx, (w / 2 - pad - half) / dx);
      }
      let top = Infinity, bottom = -Infinity, rMax = 0;
      for (const n of list) {
        top = Math.min(top, n.y!);
        bottom = Math.max(bottom, n.y!);
        rMax = Math.max(rMax, n.view.radius);
      }
      const LABEL_PX = 16; // the label under the lowest node, screen size
      const ky = (h - pad * 2 - LABEL_PX) / Math.max(1, bottom - top + 2 * rMax);
      const k = Math.max(0.05, Math.min(1.6, kx, ky));
      const contentH = (bottom - top + 2 * rMax) * k + LABEL_PX;
      return { k, x: w / 2 - cx * k, y: (h - contentH) / 2 + rMax * k - top * k };
    }
    // Keep clear of the host's overlays, unless that would leave too little room.
    const insets = fitInsetsRef.current?.() ?? { top: 0, bottom: 0 };
    let top = Math.max(FIT_MARGIN, insets.top + 8);
    let bottom = Math.max(FIT_MARGIN, insets.bottom + 8);
    if (h - top - bottom < h / 3) top = bottom = Math.min(FIT_MARGIN, h / 4);
    const usable = h - top - bottom;
    const k = Math.min(2, Math.max(0.05, Math.min((w - FIT_MARGIN * 2) / Math.max(1, maxX - minX), usable / Math.max(1, maxY - minY))));
    return { k, x: w / 2 - cx * k, y: top + usable / 2 - cy * k };
  }, [compact]);

  const fit = useCallback(
    (animate: boolean) => {
      const target = fitTarget();
      if (!target) return;
      fitKRef.current = target.k;
      followRef.current = null;
      const { w, h } = sizeRef.current;
      if (animate && !prefersReducedMotion()) cameraRef.current = cameraFlight(transformRef.current, target, w, h, performance.now());
      else {
        cameraRef.current = null;
        transformRef.current = target;
      }
      requestDraw();
    },
    [fitTarget, requestDraw],
  );

  /** One simulation tick while the layout settles: the camera follows the fitted view. */
  const follow = useCallback(() => {
    const target = fitTarget();
    if (target) {
      fitKRef.current = target.k;
      followRef.current = target;
    }
    requestDraw();
  }, [fitTarget, requestDraw]);

  const zoomAt = useCallback(
    (factor: number, sx: number, sy: number, animate: boolean) => {
      autoFitRef.current = false;
      userMovedRef.current = true;
      followRef.current = null;
      const glide = animate && !prefersReducedMotion();
      // Pressed again mid-flight, the zoom builds on where the camera is going.
      const from = glide && cameraRef.current ? cameraRef.current.to : transformRef.current;
      const k = Math.min(8, Math.max(0.03, from.k * factor));
      const wx = (sx - from.x) / from.k;
      const wy = (sy - from.y) / from.k;
      const target = { k, x: sx - wx * k, y: sy - wy * k };
      const { w, h } = sizeRef.current;
      if (glide) cameraRef.current = cameraFlight(transformRef.current, target, w, h, performance.now());
      else {
        cameraRef.current = null;
        transformRef.current = target;
      }
      requestDraw();
    },
    [requestDraw],
  );

  const panBy = useCallback(
    (dx: number, dy: number) => {
      autoFitRef.current = false;
      userMovedRef.current = true;
      cameraRef.current = null;
      followRef.current = null;
      const t = transformRef.current;
      transformRef.current = { k: t.k, x: t.x + dx, y: t.y + dy };
      requestDraw();
    },
    [requestDraw],
  );

  useImperativeHandle(
    handleRef,
    () => ({
      fit: () => fit(true),
      zoomBy: (f) => zoomAt(f, sizeRef.current.w / 2, sizeRef.current.h / 2, true),
      refit: () => {
        cameraRef.current = null;
        userMovedRef.current = false;
        autoFitRef.current = true;
      },
    }),
    [fit, zoomAt],
  );

  // ---------- size ----------
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const apply = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w: Math.max(1, rect.width), h: Math.max(1, rect.height), dpr };
      canvas.width = Math.round(sizeRef.current.w * dpr);
      canvas.height = Math.round(sizeRef.current.h * dpr);
      canvas.style.width = `${sizeRef.current.w}px`;
      canvas.style.height = `${sizeRef.current.h}px`;
      // Turned between portrait and landscape: the layout takes the new shape.
      const aspect = sizeRef.current.h / sizeRef.current.w;
      const sim = simRef.current;
      if (sim && simNodesRef.current.size && Math.abs(Math.log(aspect / aspectRef.current)) > 0.1) {
        aspectRef.current = aspect;
        applyForces(sim, settingsRef.current, simNodesRef.current.size, aspect);
        autoFitRef.current = !userMovedRef.current;
        if (prefersReducedMotion()) {
          for (let i = 0; i < 120; i++) sim.tick();
          if (autoFitRef.current) fit(false);
        } else sim.alpha(Math.max(sim.alpha(), 0.3)).restart();
      }
      requestDraw();
    };
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(apply);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [fit, requestDraw]);

  // ---------- simulation: rebuilt on new data, positions kept by id ----------
  useEffect(() => {
    const prev = simNodesRef.current;
    const lastPlace = lastPlaceRef.current;
    for (const n of prev.values()) if (n.x !== undefined && n.y !== undefined) lastPlace.set(n.id, { x: n.x, y: n.y });
    const isNew = isNewNodeSet(nodes.map((n) => n.id), lastPlace);
    // Where the viewer took the camera on another graph says nothing about this one: a new set is fitted.
    if (isNew) userMovedRef.current = false;
    const next = new Map<string, SimNode>();
    nodes.forEach((view, i) => {
      const old = prev.get(view.id);
      if (old) {
        old.view = view;
        next.set(view.id, old);
        return;
      }
      const place = lastPlace.get(view.id);
      // Spiral seed: deterministic, compact, no overlap at the start.
      const a = i * 2.399963;
      const r = 10 * Math.sqrt(i + 1);
      const { x, y } = place ?? { x: Math.cos(a) * r, y: Math.sin(a) * r };
      next.set(view.id, { id: view.id, view, x, y, fade: tweenAt(1), heat: tweenAt(0), shown: tweenAt(0), fadeNow: 1, heatNow: 0 });
    });
    simNodesRef.current = next;
    // A hovered node the host has just filtered out lets go of the highlight and the tooltip.
    if (hoverRef.current && !next.has(hoverRef.current)) hoverRef.current = null;
    if (tipForRef.current && !next.has(tipForRef.current)) {
      if (tipRef.current) tipRef.current.hidden = true;
      tipForRef.current = null;
    }
    simLinksRef.current = links
      .filter((l) => next.has(l.source) && next.has(l.target))
      .map((l) => ({ source: next.get(l.source)!, target: next.get(l.target)!, count: l.count, tree: l.tree === true, lit: tweenAt(1), heat: tweenAt(0) }));
    hotRef.current = null;
    const degrees = nodes.map((n) => n.degree).sort((a, b) => a - b);
    medianDegreeRef.current = degrees.length ? degrees[Math.floor((degrees.length - 1) / 2)] : 0;

    const sim = simRef.current ?? forceSimulation<SimNode, SimLink>();
    simRef.current = sim;
    sim.nodes([...next.values()]);
    sim.force('link', forceLink<SimNode, SimLink>(simLinksRef.current).id((n) => n.id));
    aspectRef.current = sizeRef.current.h / sizeRef.current.w;
    applyForces(sim, settingsRef.current, next.size, aspectRef.current);
    autoFitRef.current = !userMovedRef.current;
    sim.on('tick', () => (autoFitRef.current ? follow() : requestDraw()));
    sim.on('end', () => {
      autoFitRef.current = false;
    });

    if (prefersReducedMotion()) {
      sim.stop();
      sim.alpha(1);
      const steps = Math.min(300, Math.max(60, Math.round(120000 / Math.max(1, next.size))));
      for (let i = 0; i < steps; i++) sim.tick();
      if (!userMovedRef.current) fit(false);
      autoFitRef.current = false;
    } else if (isNew) {
      // Lay the graph out before it is first seen, then fade it in; the rest of the settling stays animated.
      sim.alpha(1).stop();
      const start = performance.now();
      while (sim.alpha() > WARM_UP_ALPHA && performance.now() - start < WARM_UP_MS) sim.tick();
      if (!userMovedRef.current) fit(false);
      sim.restart();
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.style.transition = 'none';
        canvas.style.opacity = '0';
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            canvas.style.transition = `opacity ${FADE_IN_MS}ms ease-out`;
            canvas.style.opacity = '1';
          }),
        );
      }
    } else {
      sim.alpha(0.5).restart();
    }
    requestDraw();
  }, [nodes, links, fit, follow, requestDraw]);

  // Forces follow the sliders without rebuilding (not on mount: the simulation effect above has just applied them).
  const forcesMountedRef = useRef(false);
  useEffect(() => {
    const sim = simRef.current;
    if (!forcesMountedRef.current) {
      forcesMountedRef.current = true;
      return;
    }
    if (!sim) return;
    applyForces(sim, settingsRef.current, simNodesRef.current.size, aspectRef.current);
    if (prefersReducedMotion()) {
      for (let i = 0; i < 120; i++) sim.tick();
      requestDraw();
    } else {
      sim.alpha(0.4).restart();
    }
  }, [settings.centerForce, settings.repelForce, settings.linkForce, settings.linkDistance, requestDraw]);

  useEffect(
    () => () => {
      simRef.current?.stop();
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  // ---------- pointer input ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pointers = new Map<number, { x: number; y: number }>();
    let drag: { kind: 'pan' | 'node'; node?: SimNode; startX: number; startY: number; moved: boolean; pointerType: string } | null = null;
    let pinch: { dist: number } | null = null;

    const local = (e: PointerEvent | WheelEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const nodeAt = (sx: number, sy: number): SimNode | undefined => {
      const t = transformRef.current;
      const wx = (sx - t.x) / t.k;
      const wy = (sy - t.y) / t.k;
      let best: SimNode | undefined;
      let bestD = Infinity;
      for (const n of simNodesRef.current.values()) {
        const d = Math.hypot(n.x! - wx, n.y! - wy);
        const hit = n.view.radius + 4 / t.k;
        if (d <= hit && d < bestD) {
          best = n;
          bestD = d;
        }
      }
      return best;
    };
    // The tooltip shows a title only where the canvas label cuts it short.
    const showTip = (n: SimNode | undefined) => {
      const tip = tipRef.current;
      if (!tip) return;
      if (n && labelText(n.view.title, compact) !== n.view.title) {
        if (tipForRef.current === n.id) return;
        tip.textContent = n.view.title;
        tip.hidden = false;
        tipForRef.current = n.id;
        requestDraw();
      } else if (tipForRef.current) {
        tip.hidden = true;
        tipGhostRef.current = tipForRef.current;
        tipForRef.current = null;
        requestDraw();
      }
    };
    const setHover = (n: SimNode | undefined) => {
      const id = n?.id ?? null;
      if (hoverRef.current !== id) {
        hoverRef.current = id;
        hotRef.current = null;
        requestDraw();
      }
      showTip(n);
      canvas.style.cursor = n ? 'pointer' : drag?.kind === 'pan' ? 'grabbing' : 'grab';
    };

    const onDown = (e: PointerEvent) => {
      const p = local(e);
      pointers.set(e.pointerId, p);
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
        if (drag?.node) {
          drag.node.fx = null;
          drag.node.fy = null;
        }
        drag = null;
        return;
      }
      const n = nodeAt(p.x, p.y);
      drag = { kind: n ? 'node' : 'pan', node: n, startX: p.x, startY: p.y, moved: false, pointerType: e.pointerType };
    };
    const onMove = (e: PointerEvent) => {
      const p = local(e);
      const prev = pointers.get(e.pointerId);
      if (prev) pointers.set(e.pointerId, p);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch.dist > 0) zoomAt(dist / pinch.dist, (a.x + b.x) / 2, (a.y + b.y) / 2, false);
        pinch.dist = dist;
        return;
      }
      if (!drag) {
        if (e.pointerType === 'mouse') setHover(nodeAt(p.x, p.y));
        return;
      }
      if (!drag.moved && Math.hypot(p.x - drag.startX, p.y - drag.startY) < 4) return;
      drag.moved = true;
      if (drag.kind === 'pan' && prev) {
        panBy(p.x - prev.x, p.y - prev.y);
        canvas.style.cursor = 'grabbing';
      } else if (drag.node) {
        const t = transformRef.current;
        drag.node.fx = (p.x - t.x) / t.k;
        drag.node.fy = (p.y - t.y) / t.k;
        const sim = simRef.current;
        if (sim) {
          if (prefersReducedMotion()) {
            drag.node.x = drag.node.fx;
            drag.node.y = drag.node.fy;
            requestDraw();
          } else sim.alphaTarget(0.25).restart();
        }
        if (e.pointerType === 'mouse') setHover(drag.node);
      }
    };
    const onUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pinch) {
        if (pointers.size < 2) pinch = null;
        return;
      }
      const d = drag;
      drag = null;
      const sim = simRef.current;
      sim?.alphaTarget(0);
      canvas.style.cursor = 'grab';
      if (!d) return;
      if (d.node && d.moved) {
        // Let go of a dragged node: the layout takes it back.
        d.node.fx = null;
        d.node.fy = null;
        if (sim) {
          if (prefersReducedMotion()) {
            sim.alpha(0.3);
            for (let i = 0; i < 120; i++) sim.tick();
            requestDraw();
          } else sim.alpha(Math.max(sim.alpha(), 0.3)).restart();
        }
        return;
      }
      if (d.moved) return;
      if (d.node) {
        if (d.pointerType === 'mouse') onOpenRef.current(d.node.view);
        else onSelectRef.current?.(d.node.view);
      } else {
        onSelectRef.current?.(null);
      }
    };
    const onLeave = () => {
      if (!drag) setHover(undefined);
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = local(e);
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      zoomAt(factor, p.x, p.y, false);
    };
    const onKey = (e: KeyboardEvent) => {
      const { w, h } = sizeRef.current;
      if (e.key === '+' || e.key === '=') zoomAt(1.25, w / 2, h / 2, true);
      else if (e.key === '-') zoomAt(0.8, w / 2, h / 2, true);
      else if (e.key === '0') fit(true);
      else if (e.key.startsWith('Arrow')) {
        const step = e.shiftKey ? 120 : 40;
        panBy(e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0, e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0);
      } else return;
      e.preventDefault();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('keydown', onKey);
    return () => {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('keydown', onKey);
    };
  }, [compact, fit, panBy, requestDraw, zoomAt]);

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden">
      <canvas ref={canvasRef} role="img" aria-label={ariaLabel} tabIndex={0} className="block touch-none outline-none focus-visible:ring-2 focus-visible:ring-indigo-400" style={{ cursor: 'grab' }} />
      <div
        ref={tipRef}
        hidden
        className="pointer-events-none absolute left-0 top-0 z-10 max-w-64 break-words rounded bg-neutral-900/90 px-2 py-1 text-xs text-white shadow dark:bg-neutral-100/90 dark:text-neutral-900"
      />
    </div>
  );
}

/** Puts the tooltip under its node (above it near the bottom edge) and returns the screen box it takes. */
function placeTooltip(tip: HTMLDivElement | null, n: SimNode, t: Transform, w: number, h: number): Box {
  const tw = tip?.offsetWidth ?? 0;
  const th = tip?.offsetHeight ?? 0;
  const sx = n.x! * t.k + t.x;
  const sy = n.y! * t.k + t.y;
  const r = n.view.radius * t.k;
  const left = Math.max(8, Math.min(sx - tw / 2, w - tw - 8));
  const top = sy + r + 2 + th > h - 8 ? sy - r - 2 - th : sy + r + 2;
  if (tip) {
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }
  return [left - 3, top - 1, left + tw + 3, top + th + 1];
}

/** Settings → forces (Obsidian's four sliders). */
function applyForces(sim: Simulation<SimNode, SimLink>, s: GraphSettings, count: number, aspect: number): void {
  const link = sim.force('link') as ReturnType<typeof forceLink<SimNode, SimLink>> | undefined;
  if (link) {
    link.distance(s.linkDistance);
    // d3's default strength, scaled: 1 / min(degree of the two ends).
    const deg = new Map<string, number>();
    for (const l of link.links()) {
      const a = typeof l.source === 'object' ? (l.source as SimNode).id : String(l.source);
      const b = typeof l.target === 'object' ? (l.target as SimNode).id : String(l.target);
      deg.set(a, (deg.get(a) ?? 0) + 1);
      deg.set(b, (deg.get(b) ?? 0) + 1);
    }
    link.strength((l) => {
      const a = (l.source as SimNode).id;
      const b = (l.target as SimNode).id;
      return (s.linkForce * 1.6) / Math.min(deg.get(a) ?? 1, deg.get(b) ?? 1);
    });
  }
  sim.force('charge', forceManyBody<SimNode>().strength(-s.repelForce * 20).theta(count > 2000 ? 1.2 : 0.9).distanceMax(count > 2000 ? 600 : 1200));
  // A tall canvas (a phone held upright) pulls harder across than down, so the layout fills its height.
  const tall = aspect > 1 ? aspect ** 0.75 : 1;
  sim.force('x', forceX<SimNode>(0).strength(s.centerForce * 0.15 * tall));
  sim.force('y', forceY<SimNode>(0).strength((s.centerForce * 0.15) / tall));
  sim.alphaDecay(count > 2000 ? 0.04 : 0.0228);
}
