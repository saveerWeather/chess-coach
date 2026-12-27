import { analyzeGame } from "./analyze.js";
import { createLesson } from "./lesson.js";
import { parseGame } from "./game.js";
import { getKey } from "./claude.js";
import { getSetting } from "./settings.js";
import { saveReview, putReview, loadReview, loadAllReviews, loadAllScans } from "./store.js";
import { scanSummary } from "./scan.js";
import { historyForCoach, belongsTo } from "./trends.js";
import { coachingNotes } from "./cloud.js";

// One game is worked on at a time. The job carries on while the visitor looks at other pages.
let current = null;
const listeners = new Set();

// Phones pause a page when the screen turns off, which would interrupt the work.
export async function keepScreenOn() {
  try {
    const lock = await navigator.wakeLock.request("screen");
    return () => lock.release().catch(() => {});
  } catch (error) {
    return () => {};
  }
}

export function watchJobs(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function tell(change) {
  for (const listener of listeners) listener(change);
}

export function currentJob() {
  return current;
}

export function stopJob() {
  if (current) current.controller.abort();
}

function update(changes) {
  Object.assign(current, changes);
  tell({ type: "progress", job: current });
}

function describeStage(progress) {
  if (progress.stage === "scan") return "Stockfish is grading every move (" + progress.done + " of " + progress.total + ")";
  if (progress.stage === "deep") return "Stockfish is looking deeper at the key moments (" + (progress.done + 1) + " of " + progress.total + ")";
  return "Finishing the analysis";
}

async function runAnalysis(game, engine, signal, earlier, record) {
  update({ text: "Starting the engine", fraction: 0 });
  await engine.start((fraction) => update({ text: "Downloading the engine, first time only (" + Math.round(fraction * 100) + "%)", fraction }));
  const startedAt = Date.now();
  const analysis = await analyzeGame({
    engine,
    pgn: game.pgn,
    level: getSetting("level"),
    signal,
    onProgress: (progress) => update({ text: describeStage(progress), fraction: progress.fraction }),
    onPosition: (index, evaluation) => tell({ type: "position", id: game.id, index, evaluation }),
  });
  record({ kind: "engine", level: analysis.level, engine: analysis.engine, engines: engine.engines.length, positions: analysis.evaluations.length, seconds: (Date.now() - startedAt) / 1000 });
  await saveReview({ ...earlier, id: game.id, game, analysis, lesson: earlier.lesson || null });
  tell({ type: "saved", id: game.id });
  return analysis;
}

async function runLesson(game, analysis, engine, signal, record) {
  update({ text: "Claude is preparing your lesson", fraction: null, log: [] });
  await engine.start((fraction) => update({ text: "Downloading the engine, first time only (" + Math.round(fraction * 100) + "%)", fraction }));
  const startedAt = Date.now();
  const scans = (await loadAllScans()).filter((scan) => belongsTo(scan, game.myName));
  const reviews = (await loadAllReviews()).filter((review) => belongsTo(review, game.myName));
  const lesson = await createLesson({
    engine,
    game,
    parsed: parseGame(game.pgn),
    analysis,
    history: [coachingNotes(), scanSummary(scans), historyForCoach(reviews, game.id)].filter(Boolean).join("\n"),
    goal: getSetting("goal"),
    model: getSetting("model"),
    effort: getSetting("effort"),
    signal,
    record,
    onActivity: (text, detail) => {
      current.log.push({ text, detail });
      update({ text });
    },
  });
  record({ kind: "done", model: lesson.model, effort: lesson.effort, seconds: (Date.now() - startedAt) / 1000, cost: lesson.cost, engineSeconds: lesson.engineSeconds, removed: lesson.removed || 0 });
  const saved = await loadReview(game.id);
  await saveReview({ ...saved, id: game.id, game, analysis, lesson });
  tell({ type: "saved", id: game.id });
}

// wantAnalysis: grade the moves again. The lesson follows whenever there is a key.
export async function startJob(game, engine, { wantAnalysis }) {
  if (current) throw new Error("Another game is still being worked on. Let it finish or stop it first.");
  const controller = new AbortController();
  current = { id: game.id, controller, text: "Starting", fraction: 0, log: [] };
  tell({ type: "progress", job: current });
  const beganAt = Date.now();
  const log = [];
  const record = (entry) => log.push({ at: Math.round((Date.now() - beganAt) / 100) / 10, ...entry });
  const letScreenSleep = await keepScreenOn();
  let failure = null;
  try {
    const saved = await loadReview(game.id);
    let analysis = saved ? saved.analysis : null;
    if (wantAnalysis || !analysis) analysis = await runAnalysis(game, engine, controller.signal, saved || {}, record);
    if (getKey()) await runLesson(game, analysis, engine, controller.signal, record);
  } catch (error) {
    if (error.name !== "AbortError") {
      console.error(error);
      failure = error;
    }
    record({ kind: "stopped", text: error.name === "AbortError" ? "Stopped by you" : error.message });
  }
  letScreenSleep();
  // Keep the logs of the last few runs with the review, whether or not they worked.
  const latest = await loadReview(game.id);
  if (latest) {
    latest.logs = [{ startedAt: beganAt, entries: log }].concat(latest.logs || []).slice(0, 5);
    await putReview(latest);
    tell({ type: "saved", id: game.id });
  }
  const id = current.id;
  current = null;
  tell({ type: "finished", id, error: failure });
}
