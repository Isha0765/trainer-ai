import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { EXERCISES, type ExerciseConfig } from "../src/exercises";
import type { RepSummary, Grade, Report } from "../src/analysis";

// Keeps your API key on the server so it never reaches the browser.
const app = express();
app.use(express.json({ limit: "1mb" }));

const client = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

const prompt = (cfg: ExerciseConfig, reps: RepSummary[]) => `You are a strict but encouraging strength coach. Exercise: ${cfg.label}.
Each rep below was measured with 2D pose estimation from a phone video. Field meanings:
- peakAngle: ${cfg.mainLabel}
- toPeakS: seconds from the start of the rep to its hardest point; returnS: seconds from that point back to the start
${cfg.metrics.map((m) => `- metrics.${m.key}: ${m.label}`).join("\n")}
Reference ranges: ${cfg.reference}
Only comment on what these numbers show. Grade EVERY rep.
Respond with ONLY a JSON object, no markdown fences:
{"reps":[{"rep":1,"score":0-100,"issues":["short phrase"],"tip":"one actionable cue","timestampS":0.0}],
 "overallScore":0-100,"summary":"2 sentences"}
Set timestampS to the moment in that rep (between startS and endS) where the main issue happens.
Data:
${JSON.stringify(reps)}`;

function valueFor(r: RepSummary, on: string): number | undefined {
  if (on === "peakAngle") return r.peakAngle;
  if (on === "toPeakS") return r.toPeakS;
  if (on === "returnS") return r.returnS;
  return r.metrics[on];
}

// Used if there is no API key or the model call fails, so the app still works offline.
function heuristicGrade(cfg: ExerciseConfig, reps: RepSummary[]): Report {
  const grades = reps.map((r): Grade => {
    let score = 100;
    const issues: string[] = [];
    for (const rule of cfg.rules) {
      const v = valueFor(r, rule.on);
      if (v !== undefined && rule.bad(v)) { score -= rule.penalty; issues.push(rule.issue); }
    }
    return { rep: r.rep, score: Math.max(0, score), issues, tip: "", timestampS: r.startS };
  });
  const avg = Math.round(grades.reduce((a, g) => a + g.score, 0) / Math.max(1, grades.length));
  return { reps: grades, overallScore: avg, summary: "Rule-based grade (LLM unavailable)." };
}

app.post("/api/grade", async (req, res) => {
  const { exercise, reps } = req.body as { exercise?: string; reps?: RepSummary[] };
  const cfg = EXERCISES.find((e) => e.id === exercise);
  if (!cfg || !Array.isArray(reps) || reps.length === 0) {
    res.status(400).json({ error: "valid exercise and reps required" });
    return;
  }
  if (!client) {
    res.json(heuristicGrade(cfg, reps));
    return;
  }
  try {
    const msg = await client.messages.create({
      model: "claude-sonnet-5-5",
      max_tokens: 2000,
      messages: [{ role: "user", content: prompt(cfg, reps) }],
    });
    const block = msg.content[0];
    const text = block.type === "text" ? block.text : "";
    const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
    res.json(JSON.parse(json) as Report);
  } catch (err) {
    console.error("LLM grading failed, falling back:", err);
    res.json(heuristicGrade(cfg, reps));
  }
});

app.listen(3001, () => console.log("Grader API on http://localhost:3001"));