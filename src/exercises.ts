// One entry per exercise. To add a new exercise, copy an entry and change the numbers.
import { angle, vertTilt, midpoint, type Body, type Side } from "./analysis";

export type Metric = {
  key: string;                       // name used in the report
  label: string;                     // plain-English meaning (the LLM reads this)
  agg: "max" | "min" | "atPeak";     // how to boil a whole rep down to one number
  value: (b: Body) => number;        // computed on every frame
};

// Used only by the offline fallback grader (when no API key is set).
export type Rule = {
  on: string;                        // "peakAngle", "toPeakS", "returnS", or a metric key
  bad: (v: number) => boolean;
  penalty: number;
  issue: string;
};

export type ExerciseConfig = {
  id: string;
  label: string;
  cameraTip: string;
  mainLabel: string;                 // what "peakAngle" means for this exercise
  main: (b: Body) => number;         // the angle that drives rep counting
  // direction "down": angle shrinks during the effort (squat, curl).
  // direction "up": angle grows during the effort (overhead press).
  // A rep starts when the angle passes `start`, ends when it passes `end`,
  // and only counts if it reached `extreme`.
  rep: { direction: "down" | "up"; start: number; end: number; extreme: number };
  metrics: Metric[];
  reference: string;                 // reference ranges given to the LLM
  rules: Rule[];
};

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

const kneeAngle = (b: Body, s: Side) => angle(b.pt("hip", s), b.pt("knee", s), b.pt("ank", s));
const elbowAngle = (b: Body, s: Side) => angle(b.pt("sh", s), b.pt("el", s), b.pt("wr", s));
const hipAngle = (b: Body, s: Side) => angle(b.pt("sh", s), b.pt("hip", s), b.pt("knee", s));
const torsoLean = (b: Body) =>
  vertTilt(midpoint(b.pt("sh", "l"), b.pt("sh", "r")), midpoint(b.pt("hip", "l"), b.pt("hip", "r")));

export const EXERCISES: ExerciseConfig[] = [
  {
    id: "squat",
    label: "Squat",
    cameraTip: "Film from the side, full body in frame, camera at hip height.",
    mainLabel: "knee angle at the bottom of the squat (lower = deeper)",
    main: (b) => (kneeAngle(b, "l") + kneeAngle(b, "r")) / 2,
    rep: { direction: "down", start: 150, end: 160, extreme: 135 },
    metrics: [
      { key: "torsoLeanDeg", label: "max forward torso lean from vertical, degrees", agg: "max", value: torsoLean },
      {
        key: "leftRightKneeDiffDeg",
        label: "difference between left and right knee angle at the bottom, degrees",
        agg: "atPeak",
        value: (b) => Math.abs(kneeAngle(b, "l") - kneeAngle(b, "r")),
      },
    ],
    reference:
      "peakAngle about 70-95 (parallel or deeper; above 100 is shallow); torsoLeanDeg under 45; " +
      "toPeakS (lowering) 1.5-3s; returnS (standing up) 0.5-1.5s; leftRightKneeDiffDeg under 10.",
    rules: [
      { on: "peakAngle", bad: (v) => v > 100, penalty: 25, issue: "Not deep enough" },
      { on: "torsoLeanDeg", bad: (v) => v > 45, penalty: 20, issue: "Too much forward lean" },
      { on: "leftRightKneeDiffDeg", bad: (v) => v > 10, penalty: 15, issue: "Uneven left and right sides" },
      { on: "toPeakS", bad: (v) => v < 1, penalty: 10, issue: "Dropping too fast" },
    ],
  },
  {
    id: "pushup",
    label: "Push-up",
    cameraTip: "Film from the side at floor level so your whole body, head to feet, is in frame.",
    mainLabel: "elbow angle at the bottom of the push-up (lower = deeper)",
    main: (b) => elbowAngle(b, b.best),
    rep: { direction: "down", start: 150, end: 160, extreme: 110 },
    metrics: [
      {
        key: "bodyLineDeg",
        label: "lowest shoulder-hip-ankle angle during the rep (180 = perfectly straight plank)",
        agg: "min",
        value: (b) => angle(b.pt("sh", b.best), b.pt("hip", b.best), b.pt("ank", b.best)),
      },
    ],
    reference:
      "peakAngle about 70-95 (chest near the floor; above 110 is a partial rep); bodyLineDeg 165-180 " +
      "(lower means hips sagging or piking); toPeakS (lowering) 1-2.5s; returnS (pushing up) 0.5-1.5s.",
    rules: [
      { on: "peakAngle", bad: (v) => v > 100, penalty: 25, issue: "Not going low enough" },
      { on: "bodyLineDeg", bad: (v) => v < 160, penalty: 25, issue: "Hips sagging or piking" },
      { on: "toPeakS", bad: (v) => v < 0.8, penalty: 10, issue: "Dropping too fast" },
    ],
  },
  {
    id: "deadlift",
    label: "Deadlift / hip hinge",
    cameraTip: "Film from the side, full body in frame, camera at hip height.",
    mainLabel: "hip angle (shoulder-hip-knee) at the bottom (lower = more hinged)",
    main: (b) => hipAngle(b, b.best),
    rep: { direction: "down", start: 150, end: 160, extreme: 135 },
    metrics: [
      {
        key: "kneeAtBottomDeg",
        label: "knee angle at the bottom of the rep, degrees",
        agg: "atPeak",
        value: (b) => kneeAngle(b, b.best),
      },
      {
        key: "torsoLeanAtBottomDeg",
        label: "torso lean from vertical at the bottom, degrees",
        agg: "atPeak",
        value: torsoLean,
      },
    ],
    reference:
      "peakAngle about 70-110; kneeAtBottomDeg 110-150 (below 100 means squatting the lift, above 160 is stiff-legged); " +
      "torsoLeanAtBottomDeg 30-60; toPeakS (lowering) 1-3s; returnS (lifting) 0.5-2s. " +
      "Back rounding and bar path cannot be measured from this data, so do not comment on them.",
    rules: [
      { on: "peakAngle", bad: (v) => v > 130, penalty: 20, issue: "Barely hinging at the hips" },
      { on: "kneeAtBottomDeg", bad: (v) => v < 100, penalty: 15, issue: "Turning it into a squat" },
      { on: "toPeakS", bad: (v) => v < 0.8, penalty: 10, issue: "Dropping the weight too fast" },
    ],
  },
  {
    id: "lunge",
    label: "Lunge",
    cameraTip: "Film from the side, full body in frame, with room to step forward or back.",
    mainLabel: "front knee angle at the bottom of the lunge (lower = deeper)",
    main: (b) => Math.min(kneeAngle(b, "l"), kneeAngle(b, "r")),
    rep: { direction: "down", start: 150, end: 160, extreme: 125 },
    metrics: [
      { key: "torsoLeanDeg", label: "max forward torso lean from vertical, degrees", agg: "max", value: torsoLean },
      {
        key: "kneeTravelRatio",
        label: "how far the front knee sits ahead of the front ankle at the bottom (0 = directly above, higher = further forward)",
        agg: "atPeak",
        value: (b) => {
          const s: Side = kneeAngle(b, "l") <= kneeAngle(b, "r") ? "l" : "r";
          const k = b.pt("knee", s), a = b.pt("ank", s);
          return Math.abs(k.x - a.x) / (dist(k, a) + 1e-9);
        },
      },
    ],
    reference:
      "peakAngle about 80-100; torsoLeanDeg under 25; kneeTravelRatio under 0.6; " +
      "toPeakS (lowering) 1-2.5s; returnS (driving up) 0.5-1.5s.",
    rules: [
      { on: "peakAngle", bad: (v) => v > 110, penalty: 25, issue: "Not going deep enough" },
      { on: "torsoLeanDeg", bad: (v) => v > 30, penalty: 20, issue: "Leaning too far forward" },
      { on: "kneeTravelRatio", bad: (v) => v > 0.6, penalty: 15, issue: "Front knee drifting far past the toes" },
    ],
  },
  {
    id: "curl",
    label: "Bicep curl",
    cameraTip: "Film from the side so the working arm faces the camera, full upper body in frame.",
    mainLabel: "elbow angle at the top of the curl (lower = more complete curl)",
    main: (b) => elbowAngle(b, b.best),
    rep: { direction: "down", start: 140, end: 150, extreme: 80 },
    metrics: [
      {
        key: "elbowDriftDeg",
        label: "max angle of the upper arm away from vertical, degrees (elbow swinging forward)",
        agg: "max",
        value: (b) => vertTilt(b.pt("el", b.best), b.pt("sh", b.best)),
      },
      { key: "torsoSwayDeg", label: "max torso lean from vertical, degrees (body swing)", agg: "max", value: torsoLean },
    ],
    reference:
      "peakAngle about 30-55 (above 70 is a half rep); elbowDriftDeg under 20; torsoSwayDeg under 10; " +
      "toPeakS (curling up) 1-2s; returnS (lowering) 1.5-3s.",
    rules: [
      { on: "peakAngle", bad: (v) => v > 70, penalty: 25, issue: "Not curling all the way up" },
      { on: "elbowDriftDeg", bad: (v) => v > 25, penalty: 20, issue: "Elbows swinging forward" },
      { on: "torsoSwayDeg", bad: (v) => v > 12, penalty: 20, issue: "Swinging the body to cheat" },
      { on: "returnS", bad: (v) => v < 1, penalty: 10, issue: "Dropping the weight too fast" },
    ],
  },
  {
    id: "press",
    label: "Shoulder press",
    cameraTip: "Film from the front or side, upper body and the weights fully in frame.",
    mainLabel: "elbow angle at the top of the press (higher = more locked out)",
    main: (b) => elbowAngle(b, b.best),
    rep: { direction: "up", start: 120, end: 110, extreme: 150 },
    metrics: [
      { key: "torsoLeanDeg", label: "max torso lean from vertical, degrees (leaning back)", agg: "max", value: torsoLean },
      {
        key: "elbowDiffAtTopDeg",
        label: "difference between left and right elbow angle at the top, degrees",
        agg: "atPeak",
        value: (b) => Math.abs(elbowAngle(b, "l") - elbowAngle(b, "r")),
      },
    ],
    reference:
      "peakAngle 160-180 (below 150 is an incomplete lockout); torsoLeanDeg under 12; elbowDiffAtTopDeg under 15; " +
      "toPeakS (pressing up) 0.5-1.5s; returnS (lowering) 1-3s.",
    rules: [
      { on: "peakAngle", bad: (v) => v < 160, penalty: 20, issue: "Not locking out overhead" },
      { on: "torsoLeanDeg", bad: (v) => v > 15, penalty: 20, issue: "Leaning back during the press" },
      { on: "elbowDiffAtTopDeg", bad: (v) => v > 15, penalty: 15, issue: "Arms moving unevenly" },
    ],
  },
];

export function getExercise(id: string): ExerciseConfig {
  return EXERCISES.find((e) => e.id === id) ?? EXERCISES[0];
}