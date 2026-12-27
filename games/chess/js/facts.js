import { Chess } from "./game.js";
import { PIECE_VALUES } from "./classify.js";

// Facts about a position worked out by plain rules, so Claude never has to guess what is on the board.

const PIECE_NAMES = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const FILES = "abcdefgh";
const DIAGONALS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const STRAIGHTS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function otherColor(color) {
  return color === "w" ? "b" : "w";
}

export function sideName(color) {
  return color === "w" ? "White" : "Black";
}

function allPieces(chess) {
  const pieces = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (cell) pieces.push(cell);
    }
  }
  return pieces;
}

function describe(piece) {
  return PIECE_NAMES[piece.type] + " on " + piece.square;
}

function cheapestAttacker(chess, square, color) {
  let cheapest = null;
  for (const from of chess.attackers(square, color)) {
    const piece = chess.get(from);
    if (!cheapest || PIECE_VALUES[piece.type] < PIECE_VALUES[cheapest.type]) {
      cheapest = { square: from, type: piece.type, color };
    }
  }
  return cheapest;
}

// Static exchange: what "attacker" wins if both sides keep capturing on one square, cheapest piece first.
export function exchangeGain(chess, square, attackerColor) {
  const target = chess.get(square);
  if (!target) return 0;
  const attacker = cheapestAttacker(chess, square, attackerColor);
  if (!attacker) return 0;
  if (attacker.type === "k" && chess.attackers(square, otherColor(attackerColor)).length > 0) return 0;

  chess.remove(square);
  chess.remove(attacker.square);
  chess.put({ type: attacker.type, color: attackerColor }, square);
  const reply = exchangeGain(chess, square, otherColor(attackerColor));
  chess.remove(square);
  chess.put({ type: target.type, color: target.color }, square);
  chess.put({ type: attacker.type, color: attackerColor }, attacker.square);

  return Math.max(0, PIECE_VALUES[target.type] - reply);
}

function looseCopy(fen) {
  return new Chess(fen, { skipValidation: true });
}

export function materialCount(fen) {
  const totals = { w: 0, b: 0 };
  for (const piece of allPieces(looseCopy(fen))) {
    if (piece.type !== "k") totals[piece.color] += PIECE_VALUES[piece.type];
  }
  return totals;
}

// Pieces the other side could win by simply capturing.
export function piecesInDanger(fen, color) {
  const chess = looseCopy(fen);
  const found = [];
  for (const piece of allPieces(chess)) {
    if (piece.color !== color || piece.type === "k") continue;
    const gain = exchangeGain(chess, piece.square, otherColor(color));
    if (gain > 0) {
      const undefended = chess.attackers(piece.square, color).length === 0;
      found.push({ square: piece.square, type: piece.type, gain, undefended });
    }
  }
  return found.sort((a, b) => b.gain - a.gain);
}

function squareAt(fileIndex, rank) {
  if (fileIndex < 0 || fileIndex > 7 || rank < 1 || rank > 8) return null;
  return FILES[fileIndex] + rank;
}

function directionsFor(type) {
  if (type === "b") return DIAGONALS;
  if (type === "r") return STRAIGHTS;
  if (type === "q") return DIAGONALS.concat(STRAIGHTS);
  return [];
}

// Looks along each line of a bishop, rook or queen for two enemy pieces in a row.
function linedUpPieces(chess, color) {
  const pins = [];
  const skewers = [];
  for (const piece of allPieces(chess)) {
    if (piece.color !== color) continue;
    for (const [stepFile, stepRank] of directionsFor(piece.type)) {
      let file = FILES.indexOf(piece.square[0]) + stepFile;
      let rank = Number(piece.square[1]) + stepRank;
      let front = null;
      while (squareAt(file, rank)) {
        const square = squareAt(file, rank);
        const occupant = chess.get(square);
        if (occupant && occupant.color === color) break;
        if (occupant && !front) {
          front = { type: occupant.type, square };
        } else if (occupant) {
          const behind = { type: occupant.type, square };
          const attackerValue = PIECE_VALUES[piece.type];
          const text = sideName(color) + "'s " + describe(piece);
          if (front.type !== "p" && front.type !== "k" && PIECE_VALUES[behind.type] > PIECE_VALUES[front.type] && PIECE_VALUES[behind.type] > attackerValue) {
            pins.push(text + " pins the " + describe(front) + " to the " + describe(behind));
          } else if (PIECE_VALUES[front.type] > attackerValue && behind.type !== "p" && PIECE_VALUES[front.type] >= PIECE_VALUES[behind.type]) {
            skewers.push(text + " skewers the " + describe(front) + " with the " + describe(behind) + " behind it");
          }
          break;
        }
        file += stepFile;
        rank += stepRank;
      }
    }
  }
  return { pins, skewers };
}

// Valuable or loose enemy pieces that the piece on "square" attacks at the same time.
export function forkTargets(fen, square) {
  const chess = looseCopy(fen);
  const attacker = chess.get(square);
  if (!attacker) return [];
  const enemy = otherColor(attacker.color);
  if (attacker.type !== "k" && exchangeGain(chess, square, enemy) > 0) return [];
  const targets = [];
  for (const piece of allPieces(chess)) {
    if (piece.color !== enemy) continue;
    if (!chess.attackers(piece.square, attacker.color).includes(square)) continue;
    const isKing = piece.type === "k";
    const worthMore = PIECE_VALUES[piece.type] > PIECE_VALUES[attacker.type];
    const undefended = chess.attackers(piece.square, enemy).length === 0;
    if (isKing || worthMore || (undefended && piece.type !== "p")) targets.push(piece);
  }
  return targets.length >= 2 ? targets.map(describe) : [];
}

function pawnFacts(pieces, color) {
  const facts = [];
  const mine = pieces.filter((piece) => piece.type === "p" && piece.color === color);
  const theirs = pieces.filter((piece) => piece.type === "p" && piece.color !== color);
  const files = mine.map((pawn) => FILES.indexOf(pawn.square[0]));
  const doubledFiles = new Set();
  for (const pawn of mine) {
    const file = FILES.indexOf(pawn.square[0]);
    const rank = Number(pawn.square[1]);
    if (files.filter((other) => other === file).length > 1) doubledFiles.add(FILES[file]);
    if (!files.includes(file - 1) && !files.includes(file + 1)) facts.push("isolated pawn on " + pawn.square);
    const blocker = theirs.find((enemyPawn) => {
      const enemyFile = FILES.indexOf(enemyPawn.square[0]);
      const enemyRank = Number(enemyPawn.square[1]);
      const ahead = color === "w" ? enemyRank > rank : enemyRank < rank;
      return Math.abs(enemyFile - file) <= 1 && ahead;
    });
    if (!blocker) facts.push("passed pawn on " + pawn.square);
  }
  for (const file of doubledFiles) facts.push("doubled pawns on the " + file + "-file");
  return facts;
}

function kingFacts(chess, pieces, color) {
  const king = pieces.find((piece) => piece.type === "k" && piece.color === color);
  if (!king) return "";
  const homeRank = color === "w" ? 1 : 8;
  const forward = color === "w" ? 1 : -1;
  const file = FILES.indexOf(king.square[0]);
  const rank = Number(king.square[1]);
  let shield = 0;
  for (const step of [-1, 0, 1]) {
    for (const distance of [1, 2]) {
      const square = squareAt(file + step, rank + forward * distance);
      const piece = square ? chess.get(square) : null;
      if (piece && piece.type === "p" && piece.color === color) {
        shield += 1;
        break;
      }
    }
  }
  const rights = chess.getCastlingRights(color);
  const canCastle = rights.k || rights.q;
  let place = "king on " + king.square;
  if (rank === homeRank && (file >= 6 || file <= 2)) place += " (tucked away on the side)";
  else if (rank === homeRank && canCastle) place += " (not castled yet)";
  else if (rank === homeRank) place += " (stuck near the centre)";
  return place + ", " + shield + " pawns in front of it";
}

function undevelopedPieces(pieces, color) {
  const homes = color === "w" ? { n: ["b1", "g1"], b: ["c1", "f1"] } : { n: ["b8", "g8"], b: ["c8", "f8"] };
  const waiting = [];
  for (const piece of pieces) {
    if (piece.color !== color || !homes[piece.type]) continue;
    if (homes[piece.type].includes(piece.square)) waiting.push(describe(piece));
  }
  return waiting;
}

export function gamePhase(fen, plyIndex) {
  let heavyMaterial = 0;
  for (const piece of allPieces(looseCopy(fen))) {
    if (piece.type !== "p" && piece.type !== "k") heavyMaterial += PIECE_VALUES[piece.type];
  }
  if (heavyMaterial <= 26) return "endgame";
  if (plyIndex <= 20) return "opening";
  return "middlegame";
}

export function describePosition(fen) {
  const chess = looseCopy(fen);
  const pieces = allPieces(chess);
  const material = materialCount(fen);
  const facts = {
    side_to_move: sideName(chess.turn()),
    material: "White " + material.w + ", Black " + material.b,
  };
  if (chess.isCheckmate()) facts.status = "checkmate";
  else if (chess.isStalemate()) facts.status = "stalemate";
  else if (chess.inCheck()) facts.status = sideName(chess.turn()) + " is in check";
  for (const color of ["w", "b"]) {
    const side = sideName(color).toLowerCase();
    const inDanger = piecesInDanger(fen, color).map((entry) => {
      return PIECE_NAMES[entry.type] + " on " + entry.square + (entry.undefended ? " (undefended)" : " (not defended enough)");
    });
    const lines = linedUpPieces(chess, color);
    facts[side + "_pieces_that_can_be_won"] = inDanger;
    facts[side + "_pins_and_skewers"] = lines.pins.concat(lines.skewers);
    facts[side + "_pawns"] = pawnFacts(pieces, color);
    facts[side + "_king"] = kingFacts(chess, pieces, color);
    facts[side + "_undeveloped"] = undevelopedPieces(pieces, color);
  }
  return facts;
}

// A short list of things a move did, used both for tagging and as evidence for Claude.
export function describeMove(ply, before, after) {
  const notes = [];
  const enemy = otherColor(ply.color);
  const chessAfter = looseCopy(ply.fenAfter);
  if (chessAfter.isCheckmate()) notes.push("delivers checkmate");
  if (ply.captured) notes.push("captures a " + PIECE_NAMES[ply.captured]);

  const forked = forkTargets(ply.fenAfter, ply.to);
  if (forked.length > 0) notes.push("forks the " + forked.join(" and the "));

  const dangerBefore = new Set(piecesInDanger(ply.fenBefore, ply.color).map((entry) => entry.square));
  for (const entry of piecesInDanger(ply.fenAfter, ply.color)) {
    const isMovedPiece = entry.square === ply.to;
    if (isMovedPiece) notes.push("puts the " + PIECE_NAMES[entry.type] + " on " + entry.square + " where it can be taken");
    else if (dangerBefore.has(entry.square)) notes.push("leaves the " + PIECE_NAMES[entry.type] + " on " + entry.square + " where it can be taken");
    else notes.push("stops protecting the " + PIECE_NAMES[entry.type] + " on " + entry.square);
  }

  const best = before.lines[0];
  if (best && best.pv[0] !== ply.uci) {
    const mateBefore = best.score.mate;
    const hadMate = mateBefore !== null && mateBefore !== undefined && (mateBefore > 0) === (ply.color === "w");
    const mateAfter = after.score.mate;
    const stillMate = mateAfter !== null && mateAfter !== undefined && (mateAfter > 0) === (ply.color === "w");
    if (hadMate && !stillMate && !after.score.winner) notes.push("misses a forced checkmate in " + Math.abs(mateBefore));

    const chess = looseCopy(ply.fenBefore);
    const target = chess.get(best.pv[0].slice(2, 4));
    if (target && target.color === enemy) {
      const gain = exchangeGain(chess, best.pv[0].slice(2, 4), ply.color);
      if (gain > 0) notes.push("misses winning the " + PIECE_NAMES[target.type] + " on " + best.pv[0].slice(2, 4));
    }
    try {
      const other = new Chess(ply.fenBefore);
      const bestMove = other.move({ from: best.pv[0].slice(0, 2), to: best.pv[0].slice(2, 4), promotion: best.pv[0][4] });
      const missedFork = forkTargets(bestMove.after, bestMove.to);
      if (missedFork.length > 0) notes.push("misses " + bestMove.san + ", which forks the " + missedFork.join(" and the "));
    } catch (error) {
      // The engine's move always fits its own position, so there is nothing to add here.
    }
  }

  const mate = after.score.mate;
  if (mate !== null && mate !== undefined && mate !== 0 && (mate > 0) !== (ply.color === "w")) {
    const previous = best ? best.score.mate : null;
    const alreadyLost = previous !== null && previous !== undefined && (previous > 0) !== (ply.color === "w");
    if (!alreadyLost) notes.push("allows a forced checkmate in " + Math.abs(mate));
  }
  return notes;
}

// Did this move offer a knight or more? Used to spot brilliant moves.
export function givesUpMaterial(ply) {
  const chess = looseCopy(ply.fenAfter);
  const gained = ply.captured ? PIECE_VALUES[ply.captured] : 0;
  let risk = 0;
  for (const piece of allPieces(chess)) {
    if (piece.color !== ply.color || piece.type === "k" || piece.type === "p") continue;
    risk = Math.max(risk, exchangeGain(chess, piece.square, otherColor(ply.color)));
  }
  return risk - gained >= 2;
}

// "Nxd5" as a sentence: "take the pawn on d5 with your knight".
export function moveInWords(fen, san, owner = "your") {
  let move;
  try {
    move = new Chess(fen).move(san);
  } catch (error) {
    return san;
  }
  let text;
  if (move.san.startsWith("O-O-O")) text = "castle queenside";
  else if (move.san.startsWith("O-O")) text = "castle kingside";
  else if (move.captured) text = "take the " + PIECE_NAMES[move.captured] + " on " + move.to + " with " + owner + " " + PIECE_NAMES[move.piece];
  else text = "move " + owner + " " + PIECE_NAMES[move.piece] + " from " + move.from + " to " + move.to;
  if (move.promotion) text += " and promote to a " + PIECE_NAMES[move.promotion];
  if (move.san.endsWith("#")) text += ", which is checkmate";
  else if (move.san.endsWith("+")) text += ", with check";
  return text;
}
