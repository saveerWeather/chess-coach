// Move grades. They are based on how much a move changes your chance of winning, not raw
// centipawns: dropping a pawn matters in an equal game and hardly matters when a queen up.

export const GRADES = {
  brilliant: { label: "Brilliant", symbol: "!!", color: "#1baca6" },
  great: { label: "Great move", symbol: "!", color: "#5c8bb0" },
  best: { label: "Best move", symbol: "★", color: "#6f9e3a" },
  excellent: { label: "Excellent", symbol: "✓", color: "#81a94f" },
  good: { label: "Good move", symbol: "•", color: "#7fa07a" },
  book: { label: "Book", symbol: "≡", color: "#a88865" },
  forced: { label: "Forced", symbol: "→", color: "#96928a" },
  inaccuracy: { label: "Inaccuracy", symbol: "?!", color: "#d9a521" },
  mistake: { label: "Mistake", symbol: "?", color: "#e07b28" },
  miss: { label: "Missed chance", symbol: "✕", color: "#dc5f55" },
  blunder: { label: "Blunder", symbol: "??", color: "#c9302c" },
};

export const PIECE_VALUES = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

// White's winning chances from 0 to 1. This is the curve Lichess fitted to real games.
export function winChance(score) {
  if (score.winner === "w") return 1;
  if (score.winner === "b") return 0;
  if (score.mate !== null && score.mate !== undefined) return score.mate > 0 ? 1 : 0;
  const cp = Math.max(-1500, Math.min(1500, score.cp));
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

export function chanceFor(color, score) {
  const white = winChance(score);
  return color === "w" ? white : 1 - white;
}

// Centipawns from one side's view, with mates turned into very large numbers.
export function centipawnsFor(color, score) {
  let cp;
  if (score.winner) cp = score.winner === "w" ? 10000 : -10000;
  else if (score.mate !== null && score.mate !== undefined) {
    cp = score.mate > 0 ? 10000 - score.mate * 10 : -10000 - score.mate * 10;
  } else cp = score.cp;
  return color === "w" ? cp : -cp;
}

export function gradeMove(details) {
  const { ply, before, after, inBook, legalMoveCount, previousLoss, givesUpMaterial } = details;
  const best = before.lines[0];
  const second = before.lines[1];
  const chanceBest = chanceFor(ply.color, best.score);
  const chancePlayed = chanceFor(ply.color, after.score);
  const playedBest = best.pv[0] === ply.uci;
  const loss = playedBest ? 0 : Math.max(0, chanceBest - chancePlayed);

  let grade;
  if (legalMoveCount === 1) grade = "forced";
  else if (inBook && loss <= 0.1) grade = "book";
  else if (loss > 0.2) grade = "blunder";
  else if (loss > 0.1) grade = "mistake";
  else if (loss > 0.05) grade = "inaccuracy";
  else if (loss > 0.02) grade = "good";
  else if (playedBest) grade = "best";
  else grade = "excellent";

  // The opponent had just slipped and the chance went unused.
  const wasGiftedAChance = previousLoss > 0.1;
  const stillFine = chancePlayed >= 0.4;
  if ((grade === "mistake" || grade === "blunder") && wasGiftedAChance && stillFine) grade = "miss";

  if (grade === "best" || (grade === "excellent" && givesUpMaterial)) {
    const notAlreadyWon = second ? chanceFor(ply.color, second.score) < 0.95 : true;
    if (givesUpMaterial && chancePlayed >= 0.5 && notAlreadyWon) {
      grade = "brilliant";
    } else if (grade === "best" && second) {
      const gapToSecond = chanceBest - chanceFor(ply.color, second.score);
      const isPlainRecapture = details.isRecapture;
      if (gapToSecond > 0.12 && !isPlainRecapture && chanceBest > 0.35) grade = "great";
    }
  }
  return { grade, loss, chanceBefore: chanceBest, chanceAfter: chancePlayed };
}

function average(numbers) {
  let total = 0;
  for (const number of numbers) total += number;
  return total / numbers.length;
}

// Lichess's per-move accuracy curve, blended so a few bad moves pull the total down.
export function accuracyFor(color, moves) {
  const values = [];
  for (const move of moves) {
    if (move.color !== color) continue;
    const raw = 103.1668 * Math.exp(-0.04354 * move.loss * 100) - 3.1669;
    values.push(Math.max(1, Math.min(100, raw)));
  }
  if (values.length === 0) return null;
  const mean = average(values);
  const harmonic = 1 / average(values.map((value) => 1 / value));
  return Math.round(((mean + harmonic) / 2) * 10) / 10;
}
