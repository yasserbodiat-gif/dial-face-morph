/**
 * Dial face morph engine.
 *
 * Framework-agnostic. Renders into an <svg> element you provide and animates
 * between the 11 brand expressions and 6 UI states with spring physics.
 * Angular, React or plain JS can all wrap this class. The Flutter port in
 * /flutter mirrors this file one-to-one; keep the two in step.
 *
 *   const face = new DialFace(svgElement, data);   // data = dial-face-data.json
 *   face.setState('loading');
 *   face.setInverted(true);
 *   face.destroy();
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ExpressionId =
  | 'grin' | 'starstruck' | 'wink' | 'happy' | 'cheeky' | 'delighted'
  | 'surprised' | 'cool' | 'laughing' | 'flustered' | 'overjoyed';
export type UiStateId = 'loading' | 'success' | 'error' | 'warning' | 'empty' | 'processing';
export type DialFaceId = ExpressionId | UiStateId;

type Pt = [number, number];
type Layer = 'fg' | 'bg';

/** One feature: a closed outline of N points, drawn with fill and a round stroke. */
interface Part { pts: Pt[]; sw: number; fa: number; }
interface Layers { fg: Part[]; bg: Part[]; }

/** Shape of data/dial-face-data.json. */
export interface DialFaceData {
  version: number;
  grid: number;
  pointsPerShape: number;
  slots: { fg: number; bg: number };
  square: string;
  colors: { orange: string; blue: string };
  faces: { id: string; name: string; fg: RawPart[]; bg: RawPart[] }[];
}
interface RawPart { pts: number[]; sw: number; fa: number; }

export interface DialFaceOptions {
  /** Start on this face or state. Default 'happy'. */
  initial?: DialFaceId;
  /** Swap the colours: blue tile, orange features. */
  inverted?: boolean;
  /** Calmer springs, no squash, states shown at rest. Defaults to the OS setting. */
  reducedMotion?: boolean;
}

interface Item {
  id: DialFaceId;
  name: string;
  group: 'expression' | 'state';
  /** Time-varying items rebuild their targets every frame. */
  live: boolean;
  loops: boolean;
  /** Size of the squash-and-stretch kick when entering. */
  kick: number;
  /** Seconds into the animation used for a static (reduced-motion / thumbnail) frame. */
  restAt: number;
  parts(t: number): Layers;
}

// ---------------------------------------------------------------------------
// Tuning. These are the values the prototype uses; change them here only.
// ---------------------------------------------------------------------------

export const TUNING = {
  stiffness: 230,          // spring pull towards the target shape
  damping: 16,             // lower = more wobble
  stiffnessReduced: 140,
  dampingReduced: 26,
  substeps: 3,             // physics steps per frame, for stability
  maxFrameSeconds: 0.033,  // clamp after a dropped frame or a background tab
  squashStiffness: 260,    // whole-tile squash and stretch
  squashDamping: 11,
  squashKickScale: 9,
  breatheAmount: 0.01,     // idle scale wobble
  breatheSpeed: 2.2,       // radians per second
  newSlotPenalty: 2500,    // prefer reusing visible features over growing hidden ones
};

const N = 120;              // points per outline (must match the data file)
const SIDE = 196;           // tile grid
const MID = SIDE / 2;
const SVG_NS = 'http://www.w3.org/2000/svg';

// ---------------------------------------------------------------------------
// Geometry helpers for the UI state icons (same 196 grid as the faces)
// ---------------------------------------------------------------------------

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ease = (v: number) => v * v * (3 - 2 * v);

function centroid(pts: Pt[]): Pt {
  let x = 0, y = 0;
  for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}

/** Filled superellipse. n = 2 is an ellipse. Starts at angle 0, clockwise on screen. */
function blob(cx: number, cy: number, rx: number, ry: number, n = 2): Part {
  const pts: Pt[] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    pts.push([cx + rx * Math.sign(c) * Math.abs(c) ** (2 / n), cy + ry * Math.sign(s) * Math.abs(s) ** (2 / n)]);
  }
  return { pts, sw: 0, fa: 1 };
}

/** Hollow outline (fill off, stroke on). */
function ring(cx: number, cy: number, rx: number, ry: number, w: number): Part {
  const b = blob(cx, cy, rx, ry);
  return { pts: b.pts, sw: w, fa: 0 };
}

/**
 * A thick round-capped stroke along a polyline, stored as an outline that
 * goes out and back along the line, so it can morph with filled shapes.
 * progress 0..1 draws the line on.
 */
function stroke(points: Pt[], w: number, progress = 1): Part {
  const seg = [0];
  for (let i = 1; i < points.length; i++) {
    seg.push(seg[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  }
  const total = seg[seg.length - 1] * Math.max(0.0001, progress);
  const half = N / 2, fwd: Pt[] = [];
  let j = 1;
  for (let i = 0; i < half; i++) {
    const d = (total * i) / (half - 1);
    while (j < points.length - 1 && seg[j] < d) j++;
    const a = points[j - 1], b = points[j], f = (d - seg[j - 1]) / (seg[j] - seg[j - 1] || 1);
    fwd.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  const back = fwd.slice().reverse().map(p => [p[0], p[1]] as Pt);
  return { pts: fwd.concat(back), sw: w * (progress > 0.02 ? 1 : progress * 50), fa: 0 };
}

function arcPoints(cx: number, cy: number, r: number, a0: number, a1: number, n = 30): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / (n - 1);
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Pt;
  });
}

function shift(part: Part, dx: number, dy: number): Part {
  return { ...part, pts: part.pts.map(([x, y]) => [x + dx, y + dy] as Pt) };
}

// ---------------------------------------------------------------------------
// UI states. t = seconds since the state was entered.
// ---------------------------------------------------------------------------

const W = 26; // stroke weight, close to the smiles in the brand faces

const STATES: Item[] = [
  {
    id: 'loading', name: 'Loading', group: 'state', live: true, loops: true, kick: 0.12, restAt: 0.6,
    parts: t => ({
      fg: [62, 98, 134].map((x, i) => {
        const b = Math.max(0, Math.sin(2 * Math.PI * (t / 1.1 - i * 0.16))) ** 2;
        const r = 15 * (1 + 0.12 * b);
        return blob(x, 100 - 14 * b, r, r);
      }),
      bg: [],
    }),
  },
  {
    id: 'success', name: 'Success', group: 'state', live: true, loops: false, kick: 0.26, restAt: 1.2,
    parts: t => ({ fg: [stroke([[56, 102], [86, 132], [142, 72]], W, ease(clamp01((t - 0.08) / 0.4)))], bg: [] }),
  },
  {
    id: 'error', name: 'Error', group: 'state', live: true, loops: false, kick: 0.1, restAt: 1.2,
    parts: t => {
      const dx = t < 1.2 ? 8 * Math.sin(t * 40) * Math.exp(-t * 4.5) : 0;
      return { fg: [stroke([[64, 64], [132, 132]], W), stroke([[132, 64], [64, 132]], W)].map(p => shift(p, dx, 0)), bg: [] };
    },
  },
  {
    id: 'warning', name: 'Warning', group: 'state', live: true, loops: false, kick: 0.2, restAt: 1.2,
    parts: t => {
      const dy = t < 0.4 ? -12 * Math.sin((Math.PI * t) / 0.4) : 0;
      return { fg: [stroke([[98, 52], [98, 106]], 28), blob(98, 144, 16, 16)].map(p => shift(p, 0, dy)), bg: [] };
    },
  },
  {
    id: 'empty', name: 'Empty', group: 'state', live: true, loops: true, kick: 0.12, restAt: 0.4,
    parts: t => {
      const k = 1 + 0.04 * Math.sin(t * 2.4);
      return {
        fg: [ring(98, 98, 42 * k, 42 * k, 22), stroke([[98 - 50 * k, 98 + 50 * k], [98 + 50 * k, 98 - 50 * k]], 22)],
        bg: [],
      };
    },
  },
  {
    id: 'processing', name: 'Processing', group: 'state', live: true, loops: true, kick: 0.12, restAt: 0.5,
    parts: t => {
      const start = t * 5.2, span = 3.4 + 1.2 * Math.sin(t * 2.6);
      return { fg: [stroke(arcPoints(98, 98, 44, start, start + span, 40), W)], bg: [] };
    },
  },
];

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

interface Slot {
  el: SVGPathElement;
  pts: Pt[];
  vel: Pt[];
  tgt: Pt[];
  sw: number; swV: number; tsw: number;
  fa: number;
  /** Which feature of the current item this slot is showing, and its point rotation. */
  src: { k: number; off: number } | null;
}

export class DialFace {
  /** Every expression and state, in display order. */
  readonly items: ReadonlyArray<Pick<Item, 'id' | 'name' | 'group' | 'loops'>>;

  private readonly all: Item[];
  private readonly slots: Record<Layer, Slot[]> = { fg: [], bg: [] };
  private readonly body: SVGGElement;
  private readonly reduced: boolean;
  private current = -1;
  private enteredAt = 0;
  private clock = 0;
  private last = 0;
  private raf = 0;
  private squash = 0;
  private squashV = 0;
  private colors: { orange: string; blue: string };

  constructor(private readonly svg: SVGSVGElement, data: DialFaceData, opts: DialFaceOptions = {}) {
    if (data.pointsPerShape !== N) throw new Error(`dial-face: data has ${data.pointsPerShape} points per shape, engine expects ${N}`);
    this.reduced = opts.reducedMotion ?? matchMedia('(prefers-reduced-motion: reduce)').matches;

    const expressions: Item[] = data.faces.map(f => {
      const toPart = (p: RawPart): Part => {
        const pts: Pt[] = [];
        for (let i = 0; i < p.pts.length; i += 2) pts.push([p.pts[i], p.pts[i + 1]]);
        return { pts, sw: p.sw, fa: p.fa };
      };
      const layers: Layers = { fg: f.fg.map(toPart), bg: f.bg.map(toPart) };
      return { id: f.id as ExpressionId, name: f.name, group: 'expression', live: false, loops: false, kick: 0.16, restAt: 0, parts: () => layers };
    });
    this.all = [...expressions, ...STATES];
    this.items = this.all.map(({ id, name, group, loops }) => ({ id, name, group, loops }));

    // Build the SVG: tile, clip, and a pool of feature paths per layer.
    svg.setAttribute('viewBox', '-30 -30 256 256');
    svg.style.overflow = 'visible';
    const clipId = 'dial-clip-' + Math.random().toString(36).slice(2, 8);
    svg.innerHTML =
      `<defs><clipPath id="${clipId}"><path d="${data.square}"/></clipPath></defs>` +
      `<g><path d="${data.square}" fill="var(--dial-tile)"/><g clip-path="url(#${clipId})"></g></g>`;
    this.body = svg.querySelector('g') as SVGGElement;
    const featureGroup = this.body.querySelector('g') as SVGGElement;

    for (const layer of ['fg', 'bg'] as Layer[]) {
      for (let i = 0; i < data.slots[layer]; i++) {
        const el = document.createElementNS(SVG_NS, 'path');
        const colour = layer === 'fg' ? 'var(--dial-feature)' : 'var(--dial-tile)';
        el.setAttribute('fill', colour);
        el.setAttribute('stroke', colour);
        el.setAttribute('stroke-linejoin', 'round');
        el.setAttribute('stroke-linecap', 'round');
        featureGroup.appendChild(el);
        const pts: Pt[] = Array.from({ length: N }, () => [MID, MID] as Pt);
        this.slots[layer].push({
          el, pts, vel: pts.map(() => [0, 0] as Pt), tgt: pts.map(p => [p[0], p[1]] as Pt),
          sw: 0, swV: 0, tsw: 0, fa: 0, src: null,
        });
      }
    }

    this.colors = data.colors;
    this.setInverted(opts.inverted ?? false);
    this.setState(opts.initial ?? 'happy', { instant: true });
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Morph to an expression or state. */
  setState(id: DialFaceId, opts: { instant?: boolean } = {}): void {
    const i = this.all.findIndex(it => it.id === id);
    if (i < 0) throw new Error(`dial-face: unknown state "${id}"`);
    const item = this.all[i];
    if (i === this.current && !item.live) { this.kick(0.1); return; }
    this.current = i;
    this.enteredAt = this.clock;
    const L = item.parts(0);

    for (const layer of ['fg', 'bg'] as Layer[]) {
      const parts = L[layer], pool = this.slots[layer];
      const cents = parts.map(p => centroid(p.pts));
      // Match each feature to the nearest slot, so eyes stay eyes and mouths stay mouths.
      const cost = cents.map(c => pool.map(s => {
        const h = centroid(s.pts);
        return (h[0] - c[0]) ** 2 + (h[1] - c[1]) ** 2 + (s.src ? 0 : TUNING.newSlotPenalty);
      }));
      const map = parts.length ? bestAssignment(cost, parts.length, pool.length) : [];
      pool.forEach(s => (s.src = null));
      parts.forEach((p, k) => {
        const s = pool[map[k]];
        s.src = { k, off: bestOffset(s.pts, p.pts) };
      });
      // Unused slots shrink into the nearest remaining feature.
      for (const s of pool) {
        if (s.src) continue;
        const here = centroid(s.pts);
        let to = here, bd = Infinity;
        for (const c of cents) {
          const d = (c[0] - here[0]) ** 2 + (c[1] - here[1]) ** 2;
          if (d < bd) { bd = d; to = c; }
        }
        s.tgt = s.pts.map(() => [to[0], to[1]] as Pt);
        s.tsw = 0;
        s.fa = 0;
      }
    }
    this.setTargets(L);

    if (opts.instant) {
      for (const layer of ['fg', 'bg'] as Layer[]) for (const s of this.slots[layer]) {
        s.pts = s.tgt.map(p => [p[0], p[1]] as Pt);
        s.vel = s.pts.map(() => [0, 0] as Pt);
        s.sw = s.tsw;
        s.swV = 0;
      }
    } else {
      this.kick(item.kick);
    }
  }

  /** Swap tile and feature colours. */
  setInverted(on: boolean): void {
    this.svg.style.setProperty('--dial-tile', on ? this.colors.blue : this.colors.orange);
    this.svg.style.setProperty('--dial-feature', on ? this.colors.orange : this.colors.blue);
  }

  /** Stop the animation loop. Call when the host component is destroyed. */
  destroy(): void {
    cancelAnimationFrame(this.raf);
  }

  // -------------------------------------------------------------------------

  private kick(amount: number): void {
    if (!this.reduced) this.squashV += amount * TUNING.squashKickScale;
  }

  private setTargets(L: Layers): void {
    for (const layer of ['fg', 'bg'] as Layer[]) for (const s of this.slots[layer]) {
      if (!s.src) continue;
      const p = L[layer][s.src.k], off = s.src.off;
      s.tgt = p.pts.map((_, j) => p.pts[(j + off) % N]);
      s.tsw = p.sw;
      s.fa = p.fa;
    }
  }

  private frame = (now: number): void => {
    const dt = Math.min(TUNING.maxFrameSeconds, (now - this.last) / 1000);
    this.last = now;
    this.clock += dt;

    const item = this.all[this.current];
    if (item.live) this.setTargets(item.parts(this.reduced ? item.restAt : this.clock - this.enteredAt));

    const k = this.reduced ? TUNING.stiffnessReduced : TUNING.stiffness;
    const c = this.reduced ? TUNING.dampingReduced : TUNING.damping;
    const h = dt / TUNING.substeps;
    for (let n = 0; n < TUNING.substeps; n++) {
      for (const layer of ['fg', 'bg'] as Layer[]) for (const s of this.slots[layer]) {
        for (let i = 0; i < N; i++) {
          const p = s.pts[i], v = s.vel[i], g = s.tgt[i];
          v[0] += ((g[0] - p[0]) * k - v[0] * c) * h;
          v[1] += ((g[1] - p[1]) * k - v[1] * c) * h;
          p[0] += v[0] * h;
          p[1] += v[1] * h;
        }
        s.swV += ((s.tsw - s.sw) * k - s.swV * c) * h;
        s.sw += s.swV * h;
      }
      this.squashV += (-this.squash * TUNING.squashStiffness - this.squashV * TUNING.squashDamping) * h;
      this.squash += this.squashV * h;
    }

    for (const layer of ['fg', 'bg'] as Layer[]) for (const s of this.slots[layer]) {
      s.el.setAttribute('d', toPathData(s.pts));
      s.el.setAttribute('stroke-width', Math.max(0, s.sw).toFixed(2));
      s.el.setAttribute('fill-opacity', String(s.fa));
    }

    // Squash and stretch, anchored at the bottom centre of the tile.
    const breathe = this.reduced ? 0 : Math.sin(this.clock * TUNING.breatheSpeed) * TUNING.breatheAmount;
    const sx = 1 + this.squash + breathe;
    const sy = 1 - this.squash * 0.9 - breathe * 0.5;
    this.body.setAttribute('transform',
      `translate(${MID} ${SIDE}) scale(${sx.toFixed(4)} ${sy.toFixed(4)}) translate(${-MID} ${-SIDE})`);

    this.raf = requestAnimationFrame(this.frame);
  };
}

// ---------------------------------------------------------------------------
// Matching helpers
// ---------------------------------------------------------------------------

function toPathData(pts: Pt[]): string {
  return 'M' + pts.map(p => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z';
}

/** Cheapest one-to-one feature→slot mapping. Brute force is fine for ≤5 slots. */
function bestAssignment(cost: number[][], nParts: number, nSlots: number): number[] {
  let best: number[] = [], bestCost = Infinity;
  const used = new Array<boolean>(nSlots).fill(false), pick: number[] = [];
  const go = (i: number, acc: number): void => {
    if (acc >= bestCost) return;
    if (i === nParts) { bestCost = acc; best = pick.slice(); return; }
    for (let s = 0; s < nSlots; s++) {
      if (used[s]) continue;
      used[s] = true; pick[i] = s;
      go(i + 1, acc + cost[i][s]);
      used[s] = false;
    }
  };
  go(0, 0);
  return best;
}

/** Rotation of the target's point order that makes each point travel least (stops twisting). */
function bestOffset(current: Pt[], target: Pt[]): number {
  let best = 0, bestCost = Infinity;
  for (let k = 0; k < N; k++) {
    let c = 0;
    for (let j = 0; j < N; j += 2) {
      const t = target[(j + k) % N], p = current[j];
      c += (t[0] - p[0]) ** 2 + (t[1] - p[1]) ** 2;
      if (c >= bestCost) break;
    }
    if (c < bestCost) { bestCost = c; best = k; }
  }
  return best;
}
