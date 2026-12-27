import { analyzeGame } from "./analyze.js";
import { moveInWords, materialCount } from "./facts.js";
import { playMoves } from "./game.js";
import { saveScan, loadAllScans } from "./store.js";

// A quick, free look at many games: Stockfish spends a moment on every position and plain code sorts
// the mistakes into themes. No Claude, so it costs nothing. The themes are rough: they say where to look.

export const THEMES = {
  allowed_mate: "Allowed a forced checkmate",
  missed_mate: "Missed a checkmate",
  hung_piece: "Left a piece where it could be taken",
  lost_material: "Walked into a tactic that lost material",
  missed_material: "Missed a way to win material",
  lost_pawn: "Gave away a pawn",
  position: "Made the position worse without losing anything yet",
};

const SERIOUS_LOSS = 0.1;
const FAST_SECONDS = 5;
const WINNING_CHANCE = 0.85;

const LINE_LENGTH = 8;

// How much material a line of moves wins (or, below zero, loses) for one side, in pawns.
export function materialSwing(fen, uciMoves, color) {
  const played = playMoves(fen, uciMoves.slice(0, LINE_LENGTH)).played;
  // A line that stops on a capture may be about to be recaptured, so look before it.
  while (played.length > 0 && played[played.length - 1].san.includes("x")) played.pop();
  if (played.length === 0) return 0;
  const balance = (position) => {
    const count = materialCount(position);
    return color === "w" ? count.w - count.b : count.b - count.w;
  };
  return balance(played[played.length - 1].fen) - balance(fen);
}

export function themeOf(move, bestLine, replyLine) {
  const text = move.facts.join("; ");
  if (/allows a forced checkmate/.test(text)) return "allowed_mate";
  if (/misses a forced checkmate/.test(text)) return "missed_mate";
  const swing = materialSwing(move.fenBefore, [move.uci].concat(replyLine), move.color);
  if (swing <= -2) return /(leaves|puts|stops protecting) the (knight|bishop|rook|queen)/.test(text) ? "hung_piece" : "lost_material";
  const possible = materialSwing(move.fenBefore, bestLine, move.color);
  if (possible >= 2 && possible - swing >= 2) return "missed_material";
  if (swing <= -1) return "lost_pawn";
  return "position";
}

function firstLine(analysis, position) {
  const line = analysis.evaluations[position].lines[0];
  return line ? line.pv : [];
}

export function summarizeGame(game, analysis) {
  const mine = analysis.moves.filter((move) => move.color === game.myColor);
  const timed = mine.filter((move) => move.spent !== null);
  const phases = {};
  for (const move of mine) {
    const phase = phases[move.phase] || (phases[move.phase] = { moves: 0, loss: 0 });
    phase.moves += 1;
    phase.loss += move.loss;
  }
  return {
    id: game.id,
    game,
    scannedAt: Date.now(),
    opening: analysis.opening.name,
    accuracy: analysis.accuracy[game.myColor],
    phases,
    moves: mine.length,
    timedMoves: timed.length,
    fastMoves: timed.filter((move) => move.spent < FAST_SECONDS).length,
    lostWin: game.result !== "win" && mine.some((move) => move.chanceBefore > WINNING_CHANCE),
    mistakes: mine.filter((move) => move.loss >= SERIOUS_LOSS).map((move) => ({
      ply: move.index, san: move.san, best: move.bestSan, bestInWords: moveInWords(move.fenBefore, move.bestSan), loss: move.loss, phase: move.phase, spent: move.spent, theme: themeOf(move, firstLine(analysis, move.index - 1), firstLine(analysis, move.index)),
    })),
  };
}

export async function scanGames({ games, engine, signal, onProgress }) {
  const known = new Set((await loadAllScans()).map((scan) => scan.id));
  const waiting = games.filter((game) => !known.has(game.id));
  let failed = 0;
  for (let i = 0; i < waiting.length; i += 1) {
    onProgress(i, waiting.length);
    try {
      const analysis = await analyzeGame({ engine, pgn: waiting[i].pgn, level: "scan", signal, onProgress: () => {}, onPosition: () => {} });
      await saveScan(summarizeGame(waiting[i], analysis));
    } catch (error) {
      if (error.name === "AbortError") throw error;
      console.error(error);
      failed += 1;
    }
  }
  onProgress(waiting.length, waiting.length);
  return { scanned: waiting.length - failed, failed };
}

export function scanOverview(scans) {
  const themes = Object.fromEntries(Object.keys(THEMES).map((name) => [name, { name, label: THEMES[name], count: 0, games: new Set(), cost: 0, examples: [] }]));
  const phases = {};
  const total = { games: scans.length, mistakes: 0, moves: 0, timedMoves: 0, fastMoves: 0, timedMistakes: 0, fastMistakes: 0, lostWins: 0, accuracy: 0 };
  for (const scan of scans) {
    total.moves += scan.moves;
    total.timedMoves += scan.timedMoves;
    total.fastMoves += scan.fastMoves;
    total.accuracy += scan.accuracy / scans.length;
    if (scan.lostWin) total.lostWins += 1;
    for (const [name, phase] of Object.entries(scan.phases)) {
      const sum = phases[name] || (phases[name] = { moves: 0, loss: 0 });
      sum.moves += phase.moves;
      sum.loss += phase.loss;
    }
    for (const mistake of scan.mistakes) {
      const theme = themes[mistake.theme];
      theme.count += 1;
      theme.games.add(scan.id);
      theme.cost += mistake.loss;
      theme.examples.push({ ...mistake, game: scan.game });
      total.mistakes += 1;
      if (mistake.spent !== null) {
        total.timedMistakes += 1;
        if (mistake.spent < FAST_SECONDS) total.fastMistakes += 1;
      }
    }
  }
  const list = Object.values(themes).filter((theme) => theme.count > 0).map((theme) => ({ ...theme, games: theme.games.size, examples: theme.examples.sort((a, b) => b.loss - a.loss) }));
  list.sort((a, b) => b.cost - a.cost);
  return { total, themes: list, phases };
}

// The same picture in words, for Claude.
export function scanSummary(scans) {
  if (scans.length === 0) return "";
  const { total, themes, phases } = scanOverview(scans);
  const lines = ["A quick engine scan of the student's last " + total.games + " games, sorted into themes by code. Treat it as a rough guide:"];
  lines.push("- Average accuracy " + total.accuracy.toFixed(0) + ". " + (total.mistakes / total.games).toFixed(1) + " serious mistakes a game. A winning position was not won in " + total.lostWins + " games.");
  lines.push("- Most costly first: " + themes.map((theme) => theme.label.toLowerCase() + " (" + theme.count + " times in " + theme.games + " games)").join(", ") + ".");
  lines.push("- Winning chance lost per move: " + Object.entries(phases).map(([name, phase]) => name + " " + ((100 * phase.loss) / phase.moves).toFixed(1) + "%").join(", ") + ".");
  if (total.timedMistakes > 0) lines.push("- " + Math.round((100 * total.fastMistakes) / total.timedMistakes) + "% of serious mistakes were played in under " + FAST_SECONDS + " seconds, compared with " + Math.round((100 * total.fastMoves) / total.timedMoves) + "% of all moves.");
  return lines.join("\n");
}
