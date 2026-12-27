import { Chess } from "../vendor/chess.js/chess.js";

function clockToSeconds(comment) {
  const match = /\[%clk (\d+):(\d+):(\d+(?:\.\d+)?)\]/.exec(comment);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function incrementFrom(timeControl) {
  const match = /\+(\d+)$/.exec(timeControl || "");
  return match ? Number(match[1]) : 0;
}

export function uciOf(move) {
  return move.from + move.to + (move.promotion || "");
}

export function moveLabel(ply) {
  const number = Math.floor((ply.index - 1) / 2) + 1;
  return number + (ply.color === "w" ? ". " : "... ") + ply.san;
}

// Turns a PGN into { headers, fens, plies }. fens[n] is the position after n half-moves,
// and plies[n - 1] is the move that led to it.
export function parseGame(pgn) {
  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch (error) {
    throw new Error("That PGN could not be read: " + error.message);
  }
  const headers = chess.getHeaders();
  const moves = chess.history({ verbose: true });
  if (moves.length === 0) throw new Error("That PGN has no moves in it.");

  const commentByFen = new Map();
  for (const entry of chess.getComments()) commentByFen.set(entry.fen, entry.comment);

  const increment = incrementFrom(headers.TimeControl);
  const lastClock = { w: null, b: null };
  const baseTime = Number.parseInt(headers.TimeControl, 10);
  if (Number.isFinite(baseTime) && !String(headers.TimeControl).includes("/")) {
    lastClock.w = baseTime;
    lastClock.b = baseTime;
  }

  const fens = [moves[0].before];
  const plies = [];
  for (let i = 0; i < moves.length; i += 1) {
    const move = moves[i];
    const clock = clockToSeconds(commentByFen.get(move.after) || "");
    let spent = null;
    if (clock !== null && lastClock[move.color] !== null) {
      spent = Math.max(0, lastClock[move.color] - clock + increment);
    }
    if (clock !== null) lastClock[move.color] = clock;
    plies.push({
      index: i + 1,
      color: move.color,
      san: move.san,
      uci: uciOf(move),
      from: move.from,
      to: move.to,
      piece: move.piece,
      captured: move.captured || null,
      promotion: move.promotion || null,
      fenBefore: move.before,
      fenAfter: move.after,
      clock,
      spent,
    });
    fens.push(move.after);
  }
  return { headers, fens, plies };
}

// Builds the same shape as an imported game from a pasted PGN.
export function gameFromPgn(pgn, username) {
  const { headers } = parseGame(pgn);
  const white = headers.White || "White";
  const black = headers.Black || "Black";
  const iAmBlack = Boolean(username) && black.toLowerCase() === username.toLowerCase();
  const myColor = iAmBlack ? "b" : "w";
  let result = "draw";
  if (headers.Result === "1-0") result = iAmBlack ? "loss" : "win";
  if (headers.Result === "0-1") result = iAmBlack ? "win" : "loss";
  if (!headers.Result || headers.Result === "*") result = "unfinished";
  const dateText = (headers.UTCDate || headers.Date || "").replace(/\./g, "-");
  const playedAt = Date.parse(dateText);
  let hash = 5381;
  for (const character of pgn) hash = ((hash * 33) ^ character.charCodeAt(0)) >>> 0;
  return {
    id: "pgn:" + hash.toString(36),
    source: "pasted",
    url: headers.Link || headers.Site || "",
    pgn,
    playedAt: Number.isNaN(playedAt) ? Date.now() : playedAt,
    timeClass: "",
    timeControl: headers.TimeControl || "",
    rated: false,
    myColor,
    myName: iAmBlack ? black : white,
    myRating: Number(iAmBlack ? headers.BlackElo : headers.WhiteElo) || null,
    opponentName: iAmBlack ? white : black,
    opponentRating: Number(iAmBlack ? headers.WhiteElo : headers.BlackElo) || null,
    result,
    howItEnded: "",
    opening: headers.Opening || "",
  };
}

// Converts engine moves (e2e4) into readable moves (e4), stopping at the first one that does not fit.
export function uciLineToSan(fen, uciMoves) {
  const chess = new Chess(fen);
  const result = [];
  for (const uci of uciMoves) {
    try {
      const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      result.push(move.san);
    } catch (error) {
      break;
    }
  }
  return result;
}

// Accepts moves as SAN or UCI. Reports the first illegal move instead of throwing.
export function playMoves(fen, moves) {
  const chess = new Chess(fen);
  const played = [];
  for (const text of moves) {
    const cleaned = String(text).trim().replace(/^\d+\.(\.\.)?\s*/, "").replace(/[!?]+$/, "");
    let move = null;
    try {
      move = chess.move(cleaned);
    } catch (error) {
      move = null;
    }
    if (!move && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(cleaned)) {
      try {
        move = chess.move({ from: cleaned.slice(0, 2), to: cleaned.slice(2, 4), promotion: cleaned[4] });
      } catch (error) {
        move = null;
      }
    }
    if (!move) return { ok: false, illegal: text, fen: chess.fen(), played };
    played.push({ san: move.san, uci: uciOf(move), fen: move.after });
  }
  return { ok: true, fen: chess.fen(), played };
}

export { Chess };
