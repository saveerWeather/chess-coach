// Plain functions for reading the text a UCI chess engine prints.

export function parseInfoLine(line) {
  if (!line.startsWith("info ")) return null;
  const words = line.split(/\s+/);
  const info = { depth: null, multipv: 1, cp: null, mate: null, bound: null, nps: null, pv: [] };
  let i = 1;
  while (i < words.length) {
    const word = words[i];
    if (word === "string") return null;
    if (word === "depth") {
      info.depth = Number(words[i + 1]);
      i += 2;
    } else if (word === "multipv") {
      info.multipv = Number(words[i + 1]);
      i += 2;
    } else if (word === "nps") {
      info.nps = Number(words[i + 1]);
      i += 2;
    } else if (word === "cp") {
      info.cp = Number(words[i + 1]);
      i += 2;
    } else if (word === "mate") {
      info.mate = Number(words[i + 1]);
      i += 2;
    } else if (word === "lowerbound" || word === "upperbound") {
      info.bound = word;
      i += 1;
    } else if (word === "pv") {
      info.pv = words.slice(i + 1).filter(Boolean);
      break;
    } else {
      i += 1;
    }
  }
  const hasScore = info.cp !== null || info.mate !== null;
  if (!hasScore || info.depth === null) return null;
  return info;
}

export function parseBestMoveLine(line) {
  if (!line.startsWith("bestmove")) return null;
  const move = line.split(/\s+/)[1];
  if (!move || move === "(none)") return { move: null };
  return { move };
}

// How far up White's side of the bar goes, from 0 (Black is winning) to 1 (White is winning).
export function centipawnsToBarFraction(cp) {
  return 1 / (1 + Math.exp(-cp / 400));
}

// A score is always { cp, mate } from White's point of view. mate > 0 means White mates.
// A position that is already checkmate has mate 0 and says who won in "winner".
export function scoreToBarFraction(score) {
  if (!score) return 0.5;
  if (score.winner === "w") return 1;
  if (score.winner === "b") return 0;
  if (score.mate !== null && score.mate !== undefined) return score.mate > 0 ? 1 : 0;
  return centipawnsToBarFraction(score.cp);
}

export function formatScore(score) {
  if (!score) return "";
  if (score.winner === "w") return "1-0";
  if (score.winner === "b") return "0-1";
  if (score.mate !== null && score.mate !== undefined) {
    return (score.mate > 0 ? "M" : "-M") + Math.abs(score.mate);
  }
  const pawns = score.cp / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return (pawns > 0 ? "+" : "") + pawns.toFixed(1);
}

// Engine scores are from the side to move. Turn them round so they are always from White's side.
export function toWhiteScore(info, sideToMove) {
  const sign = sideToMove === "w" ? 1 : -1;
  if (info.mate !== null) return { cp: null, mate: info.mate * sign };
  return { cp: info.cp * sign, mate: null };
}
