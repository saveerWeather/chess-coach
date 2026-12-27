import { parseGame, uciLineToSan, Chess } from "./game.js";
import { gradeMove, accuracyFor, centipawnsFor, GRADES } from "./classify.js";
import { describeMove, givesUpMaterial, gamePhase } from "./facts.js";
import { findOpening, isBookPosition } from "./library.js";

// Seconds per position. The scan covers every position; the deep pass revisits the moments that decided the game.
export const DEPTH_LEVELS = {
  scan: { label: "Scan", scanMs: 150, deepMs: 0, deepCount: 0, hidden: true },
  // for the website's own server, when Claude asks for a game
  server: { label: "Server", scanMs: 400, deepMs: 1500, deepCount: 10, hidden: true },
  quick: { label: "Quick", scanMs: 500, deepMs: 2000, deepCount: 6 },
  deep: { label: "Deep", scanMs: 1000, deepMs: 5000, deepCount: 12 },
  extreme: { label: "Very deep", scanMs: 3000, deepMs: 20000, deepCount: 20 },
};

export function estimateSeconds(level, positions, engines) {
  const settings = DEPTH_LEVELS[level];
  return Math.ceil(Math.ceil(positions / engines) * settings.scanMs / 1000 + Math.ceil(settings.deepCount / engines) * settings.deepMs / 1000);
}

const LINES_PER_POSITION = 3;
const LONGEST_LINE = 12;

// Positions where the game is already over never go to the engine.
function finishedScore(fen) {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) return { cp: null, mate: 0, winner: chess.turn() === "w" ? "b" : "w" };
  if (chess.isStalemate() || chess.isInsufficientMaterial()) return { cp: 0, mate: null };
  return null;
}

function trimLines(fen, lines) {
  return lines.map((line) => {
    const pv = line.pv.slice(0, LONGEST_LINE);
    return { depth: line.depth, score: line.score, pv, san: uciLineToSan(fen, pv) };
  });
}

export async function evaluatePosition(engine, fen, movetime, options = {}) {
  const finished = finishedScore(fen);
  if (finished) return { fen, score: finished, lines: [], depth: 0, finished: true };
  const result = await engine.search({ fen, movetime, multipv: options.multipv || LINES_PER_POSITION, signal: options.signal, onInfo: options.onInfo, searchmoves: options.searchmoves, urgent: options.urgent });
  if (result.aborted) throw new DOMException("Analysis was stopped.", "AbortError");
  if (result.lines.length === 0) throw new Error("The engine gave no answer for a position.");
  const lines = trimLines(fen, result.lines);
  return { fen, score: lines[0].score, lines, depth: lines[0].depth };
}

function buildMoves(game, evaluations) {
  const moves = [];
  let previousLoss = 0;
  for (const ply of game.plies) {
    const before = evaluations[ply.index - 1];
    const after = evaluations[ply.index];
    const previousPly = game.plies[ply.index - 2];
    const isRecapture = Boolean(ply.captured && previousPly && previousPly.captured && previousPly.to === ply.to);
    const legalMoveCount = new Chess(ply.fenBefore).moves().length;
    const graded = gradeMove({
      ply,
      before,
      after,
      previousLoss,
      isRecapture,
      legalMoveCount,
      inBook: isBookPosition(ply.fenAfter),
      givesUpMaterial: givesUpMaterial(ply),
    });
    const playedBest = before.lines[0].pv[0] === ply.uci;
    const loss = centipawnsFor(ply.color, before.score) - centipawnsFor(ply.color, after.score);
    moves.push({
      ...ply,
      ...graded,
      centipawnLoss: playedBest ? 0 : Math.max(0, Math.min(1000, loss)),
      bestSan: before.lines[0].san[0],
      phase: gamePhase(ply.fenBefore, ply.index),
      facts: describeMove(ply, before, after),
    });
    previousLoss = graded.loss;
  }
  return moves;
}

// The positions worth more engine time: the biggest swings, plus the points just before them.
function momentsToDeepen(moves, count) {
  const ranked = moves.slice().sort((a, b) => b.loss - a.loss);
  const chosen = new Set();
  for (const move of ranked) {
    if (chosen.size >= count) break;
    if (move.loss < 0.03) break;
    chosen.add(move.index - 1);
    if (chosen.size < count) chosen.add(move.index);
  }
  return Array.from(chosen).sort((a, b) => a - b);
}

function countGrades(moves, color) {
  const counts = {};
  for (const name of Object.keys(GRADES)) counts[name] = 0;
  for (const move of moves) {
    if (move.color === color) counts[move.grade] += 1;
  }
  return counts;
}

export function findLastBookPly(game) {
  let last = 0;
  for (const ply of game.plies) {
    if (isBookPosition(ply.fenAfter)) last = ply.index;
  }
  return last;
}

export async function analyzeGame({ engine, pgn, level, signal, onProgress, onPosition }) {
  const game = parseGame(pgn);
  const settings = DEPTH_LEVELS[level];
  const evaluations = [];
  const totalMs = game.fens.length * settings.scanMs + settings.deepCount * settings.deepMs;
  let doneMs = 0;

  let scanned = 0;
  onProgress({ stage: "scan", fraction: 0, done: 0, total: game.fens.length });
  await Promise.all(game.fens.map(async (fen, i) => {
    evaluations[i] = await evaluatePosition(engine, fen, settings.scanMs, { signal });
    scanned += 1;
    doneMs += settings.scanMs;
    onProgress({ stage: "scan", fraction: doneMs / totalMs, done: scanned, total: game.fens.length });
    onPosition(i, evaluations[i]);
  }));

  let moves = buildMoves(game, evaluations);
  const deepList = momentsToDeepen(moves, settings.deepCount).filter((position) => !evaluations[position].finished);
  let deepened = 0;
  if (deepList.length > 0) onProgress({ stage: "deep", fraction: doneMs / totalMs, done: 0, total: deepList.length });
  await Promise.all(deepList.map(async (position) => {
    evaluations[position] = await evaluatePosition(engine, game.fens[position], settings.deepMs, { signal });
    deepened += 1;
    doneMs += settings.deepMs;
    onProgress({ stage: "deep", fraction: Math.min(1, doneMs / totalMs), done: deepened, total: deepList.length });
    onPosition(position, evaluations[position]);
  }));
  moves = buildMoves(game, evaluations);
  onProgress({ stage: "done", fraction: 1, done: 1, total: 1 });

  return {
    version: 1,
    engine: engine.build.name,
    level,
    analyzedAt: Date.now(),
    opening: findOpening(game.fens),
    lastBookPly: findLastBookPly(game),
    evaluations,
    moves,
    accuracy: { w: accuracyFor("w", moves), b: accuracyFor("b", moves) },
    counts: { w: countGrades(moves, "w"), b: countGrades(moves, "b") },
  };
}
