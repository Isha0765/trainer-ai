// Pure math: body points -> angles -> reps -> per-rep numbers. No browser or network code here.
// What to measure for each exercise lives in exercises.ts.
import type { ExerciseConfig } from "./exercises";

export type LM = { x: number; y: number; z: number; visibility: number };
export type Pt = { x: number; y: number };
export type Side = "l" | "r";
export type JointName = "sh" | "el" | "wr" | "hip" | "knee" | "ank";

// MediaPipe landmark indices as [left, right]
const IDX: Record<JointName, [number, number]> = {
  sh: [11, 12], el: [13, 14], wr: [15, 16], hip: [23, 24], knee: [25, 26], ank: [27, 28],
};

/** Gives exercise definitions easy access to joints in pixel coordinates. */
export type Body = {
  pt(name: JointName, side: Side): Pt;
  best: Side; // the side of the body the camera sees best
};

export function makeBody(lm: LM[], w: number, h: number, best: Side): Body {
  return {
    // Landmarks are normalized 0..1 separately for width and height, so scale to pixels first;
    // otherwise angles get distorted on non-square videos.
    pt: (name, side) => {
      const p = lm[IDX[name][side === "l" ? 0 : 1]];
      return { x: p.x * w, y: p.y * h };
    },
    best,
  };
}

/** In a side view one side of the body is hidden. Pick the side that is visible across the clip. */
export function bestSideOfClip(frames: (LM[] | null)[]): Side {
  let l = 0, r = 0;
  for (const f of frames) {
    if (!f) continue;
    for (const [li, ri] of Object.values(IDX)) { l += f[li].visibility; r += f[ri].visibility; }
  }
  return l >= r ? "l" : "r";
}

export const midpoint = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** Angle at point b (degrees) formed by a-b-c. */
export function angle(a: Pt, b: Pt, c: Pt): number {
  const v1 = { x: a.x - b.x, y: a.y - b.y };
  const v2 = { x: c.x - b.x, y: c.y - b.y };
  const cos = (v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) + 1e-9);
  return (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
}

/** Angle between the line top->bottom and straight up/down, degrees (0 = vertical). */
export function vertTilt(top: Pt, bottom: Pt): number {
  return (Math.atan2(Math.abs(top.x - bottom.x), Math.abs(top.y - bottom.y) + 1e-9) * 180) / Math.PI;
}

// ---------- per-frame numbers ----------
export type FrameData = { main: number; metrics: Record<string, number> };

export function computeFrame(
  lm: LM[] | null, cfg: ExerciseConfig, w: number, h: number, side: Side,
): FrameData | null {
  if (!lm) return null;
  const body = makeBody(lm, w, h, side);
  const metrics: Record<string, number> = {};
  for (const m of cfg.metrics) metrics[m.key] = m.value(body);
  return { main: cfg.main(body), metrics };
}

/** Moving average to remove jitter from the pose model. */
export function smooth(xs: number[], k = 5): number[] {
  const half = Math.floor(k / 2);
  return xs.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = i - half; j <= i + half; j++) {
      if (j >= 0 && j < xs.length) { sum += xs[j]; n++; }
    }
    return sum / n;
  });
}

/** Fill frames where the body was lost with the last good one, then smooth every number. */
export function fillAndSmooth(raw: (FrameData | null)[], k = 5): FrameData[] | null {
  let last: FrameData | null = raw.find((f) => f !== null) ?? null;
  if (!last) return null;
  const filled = raw.map((f) => {
    last = f ?? last;
    return { main: last!.main, metrics: { ...last!.metrics } };
  });
  const keys = Object.keys(filled[0].metrics);
  const main = smooth(filled.map((f) => f.main), k);
  const sm = Object.fromEntries(keys.map((key) => [key, smooth(filled.map((f) => f.metrics[key]), k)]));
  return filled.map((_, i) => ({
    main: main[i],
    metrics: Object.fromEntries(keys.map((key) => [key, sm[key][i]])),
  }));
}

// ---------- reps ----------
/** Returns [startFrame, endFrame] pairs. See ExerciseConfig.rep for how thresholds work. */
export function segmentReps(main: number[], cfg: ExerciseConfig): [number, number][] {
  const { direction, start, end, extreme } = cfg.rep;
  const sgn = direction === "down" ? 1 : -1; // flip the signal so every exercise looks like "dip then recover"
  const x = main.map((v) => sgn * v);
  const reps: [number, number][] = [];
  let inRep = false, s0 = 0;
  x.forEach((v, i) => {
    if (!inRep && v < sgn * start) { inRep = true; s0 = i; }
    else if (inRep && v > sgn * end) {
      if (Math.min(...x.slice(s0, i)) < sgn * extreme) reps.push([s0, i]); // ignore wobbles
      inRep = false;
    }
  });
  return reps;
}

export type RepSummary = {
  rep: number;
  startS: number;
  endS: number;
  peakAngle: number;   // main angle at the hardest point of the rep
  toPeakS: number;     // seconds from rep start to its peak
  returnS: number;     // seconds from the peak back to the start position
  metrics: Record<string, number>;
};

export function summarize(
  rep: number, s: number, e: number, frames: FrameData[], fps: number, cfg: ExerciseConfig,
): RepSummary {
  const sgn = cfg.rep.direction === "down" ? 1 : -1;
  const slice = frames.slice(s, e);
  const xs = slice.map((f) => sgn * f.main);
  const peak = xs.indexOf(Math.min(...xs));
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const r2 = (n: number) => Math.round(n * 100) / 100;

  const metrics: Record<string, number> = {};
  for (const m of cfg.metrics) {
    const vals = slice.map((f) => f.metrics[m.key]);
    metrics[m.key] = r1(m.agg === "max" ? Math.max(...vals) : m.agg === "min" ? Math.min(...vals) : vals[peak]);
  }
  return {
    rep,
    startS: r2(s / fps),
    endS: r2(e / fps),
    peakAngle: r1(sgn * xs[peak]),
    toPeakS: r2(peak / fps),
    returnS: r2((slice.length - peak) / fps),
    metrics,
  };
}

// ---------- grading results ----------
export type Grade = { rep: number; score: number; issues: string[]; tip: string; timestampS: number };
export type Report = { reps: Grade[]; overallScore: number; summary: string };