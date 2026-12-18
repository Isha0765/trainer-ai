import {
  FilesetResolver,
  PoseLandmarker,
  DrawingUtils,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import {
  computeFrame, fillAndSmooth, segmentReps, summarize, bestSideOfClip,
  type LM, type Report,
} from "./analysis";
import { EXERCISES, getExercise } from "./exercises";

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";
const FPS = 30;        // we sample the video at 30 frames per second
const SHOW_SCORE_FOR = 1.5; // seconds to keep a rep's score on screen after it ends

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const fileInput = $<HTMLInputElement>("file");
const exerciseSel = $<HTMLSelectElement>("exercise");
const analyzeBtn = $<HTMLButtonElement>("analyze");
const statusEl = $<HTMLDivElement>("status");
const video = $<HTMLVideoElement>("video");
const canvas = $<HTMLCanvasElement>("overlay");
const summaryEl = $<HTMLDivElement>("summary");
const repsEl = $<HTMLOListElement>("reps");
const ctx = canvas.getContext("2d")!;
const tipEl = $<HTMLDivElement>("tip");

// Fill the dropdown from the exercise list in exercises.ts
for (const ex of EXERCISES) exerciseSel.add(new Option(ex.label, ex.id));
const showTip = () => (tipEl.textContent = `Filming tip: ${getExercise(exerciseSel.value).cameraTip}`);
showTip();
exerciseSel.onchange = () => {
  showTip();
  // Old results belong to the previous exercise, so clear them.
  frames = []; repRanges = []; report = null;
  summaryEl.textContent = ""; repsEl.innerHTML = "";
};

let landmarker: PoseLandmarker | null = null;
let frames: (LM[] | null)[] = [];
let repRanges: [number, number][] = [];
let report: Report | null = null;
let timestampMs = 0; // MediaPipe needs strictly increasing timestamps across calls

const setStatus = (msg: string) => (statusEl.textContent = msg);
const scoreClass = (s: number) => (s >= 80 ? "good" : s >= 60 ? "ok" : "bad");
const scoreColor = (s: number) => (s >= 80 ? "#2e9e4f" : s >= 60 ? "#f0b400" : "#e5483f");

async function getLandmarker(): Promise<PoseLandmarker> {
  if (landmarker) return landmarker;
  setStatus("Loading pose model…");
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  landmarker = await PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
    runningMode: "VIDEO",
    numPoses: 1,
  });
  return landmarker;
}

function waitForMetadata(): Promise<void> {
  return new Promise((resolve) => {
    if (video.readyState >= 1) resolve();
    else video.addEventListener("loadedmetadata", () => resolve(), { once: true });
  });
}

function seekTo(t: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 1e-3) return resolve();
    video.addEventListener("seeked", () => resolve(), { once: true });
    video.currentTime = t;
  });
}

// ---- 1. User picks a video file: it never leaves their computer ----
fileInput.onchange = () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  video.src = URL.createObjectURL(file);
  frames = []; repRanges = []; report = null;
  summaryEl.textContent = ""; repsEl.innerHTML = "";
  analyzeBtn.disabled = false;
  setStatus("Video loaded. Click “Analyze form”.");
};

// ---- 2-4. Analyze: pose per frame -> reps -> grade ----
analyzeBtn.onclick = async () => {
  analyzeBtn.disabled = true;
  try {
    const lm = await getLandmarker();
    await waitForMetadata();
    video.pause();
    const w = video.videoWidth, h = video.videoHeight;
    canvas.width = w; canvas.height = h;

    // Step through the video one frame at a time and find the body joints in each.
    frames = [];
    const total = Math.floor(video.duration * FPS);
    for (let i = 0; i < total; i++) {
      await seekTo(i / FPS);
      timestampMs += 1000 / FPS;
      const res = lm.detectForVideo(video, timestampMs);
      const pose = res.landmarks[0];
      frames.push(pose ? pose.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 0 })) : null);
      if (i % 5 === 0) setStatus(`Reading your form… ${Math.round((i / total) * 100)}%`);
    }

    // Turn joints into the numbers this exercise cares about (see exercises.ts).
    const cfg = getExercise(exerciseSel.value);
    const side = bestSideOfClip(frames);
    const raw = frames.map((f) => computeFrame(f, cfg, w, h, side));
    const series = fillAndSmooth(raw);
    if (!series) { setStatus("No person detected. Try a clearer, full-body video."); return; }

    repRanges = segmentReps(series.map((f) => f.main), cfg);
    if (!repRanges.length) {
      setStatus(`No full ${cfg.label.toLowerCase()} reps found. ${cfg.cameraTip}`);
      return;
    }
    const summaries = repRanges.map(([s, e], i) => summarize(i + 1, s, e, series, FPS, cfg));

    // Send only small numbers (not the video) to the server, which asks the LLM to grade.
    setStatus(`Found ${summaries.length} reps. Your coach is grading them…`);
    const resp = await fetch("/api/grade", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exercise: exerciseSel.value, reps: summaries }),
    });
    if (!resp.ok) throw new Error(`Grader error ${resp.status}`);
    report = (await resp.json()) as Report;

    renderReport();
    setStatus("Done. Press play to watch the graded overlay.");
    video.currentTime = 0;
  } catch (err) {
    console.error(err);
    setStatus(`Something went wrong: ${(err as Error).message}`);
  } finally {
    analyzeBtn.disabled = false;
  }
};

// ---- Report list with clickable timestamps ----
function renderReport() {
  if (!report) return;
  summaryEl.innerHTML = `<strong>Overall: <span class="score ${scoreClass(report.overallScore)}">${report.overallScore}/100</span></strong><br>${escapeHtml(report.summary)}`;
  repsEl.innerHTML = "";
  for (const g of report.reps) {
    const li = document.createElement("li");
    li.innerHTML = `
      <button data-t="${g.timestampS}">Jump to ${g.timestampS.toFixed(1)}s</button>
      <span class="score ${scoreClass(g.score)}">Rep ${g.rep}: ${g.score}/100</span>
      <div>${g.issues.length ? g.issues.map(escapeHtml).join(" · ") : "Clean rep."}</div>
      <div style="opacity:.75">${escapeHtml(g.tip)}</div>`;
    li.querySelector("button")!.addEventListener("click", () => {
      video.currentTime = g.timestampS;
      video.play();
    });
    repsEl.appendChild(li);
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
}

// ---- 5. Overlay: runs continuously and draws on top of the playing video ----
const drawing = new DrawingUtils(ctx);

function tick() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (frames.length) {
    const t = video.currentTime;
    const pose = frames[Math.min(frames.length - 1, Math.round(t * FPS))];

    // Which rep are we in (or just finished)?
    const repIdx = repRanges.findIndex(([s, e]) => t >= s / FPS && t <= e / FPS + SHOW_SCORE_FOR);
    const grade = report?.reps.find((g) => g.rep === repIdx + 1);
    const color = grade ? scoreColor(grade.score) : "#ffffff";

    if (pose) {
      const lms = pose as NormalizedLandmark[];
      drawing.drawConnectors(lms, PoseLandmarker.POSE_CONNECTIONS, { color, lineWidth: Math.max(2, canvas.height / 250) });
      drawing.drawLandmarks(lms, { color: "#fff", fillColor: color, radius: Math.max(2, canvas.height / 300) });
    }
    if (grade) {
      const fs = Math.round(canvas.height / 20);
      ctx.font = `700 ${fs}px system-ui, sans-serif`;
      const label = `Rep ${grade.rep}: ${grade.score}/100`;
      const pad = fs * 0.4;
      ctx.fillStyle = "rgba(0,0,0,0.65)";
      ctx.fillRect(pad, pad, ctx.measureText(label).width + pad * 2, fs * 1.5);
      ctx.fillStyle = color;
      ctx.fillText(label, pad * 2, pad + fs * 1.1);
      if (grade.issues[0]) {
        ctx.font = `600 ${Math.round(fs * 0.7)}px system-ui, sans-serif`;
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        const msg = grade.issues[0];
        ctx.fillRect(pad, canvas.height - fs * 1.8, ctx.measureText(msg).width + pad * 2, fs * 1.2);
        ctx.fillStyle = color;
        ctx.fillText(msg, pad * 2, canvas.height - fs * 0.9);
      }
    }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);