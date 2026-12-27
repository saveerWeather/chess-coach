import { Chess } from "./game.js";
import { el } from "./dom.js";

// Links the coach's words to the board. A move mentioned in the text gets a color, and the same color
// marks the piece, its target square and an arrow. Works for notation ("Nd4"), for "knight to d4", and
// for phrases Claude picked out itself.

const NOTATION = /\b(?:\d+\.(?:\.\.)? ?)?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][18]=[QRBN])(?![a-z0-9])[+#]?/g;
const IN_WORDS = /\b(king|queen|rook|bishop|knight|pawn) to ([a-h][1-8])\b/gi;
const LETTERS = { king: "k", queen: "q", rook: "r", bishop: "b", knight: "n", pawn: "p" };
export const MARK_COLORS = 4;

function plain(san) {
  return san.replace(/[+#x]/g, "");
}

function movesIn(fen) {
  try {
    return new Chess(fen, { skipValidation: true }).moves({ verbose: true });
  } catch (error) {
    return [];
  }
}

function otherSide(fen) {
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  return parts.join(" ");
}

// places: [{ fen, position }] in the order to try them. "position" is where in the game it can be played.
function findMove(places, matches) {
  const tries = places.concat(places.map((place) => ({ fen: otherSide(place.fen), position: null })));
  for (const place of tries) {
    const found = movesIn(place.fen).filter(matches);
    if (found.length === 1) return { uci: found[0].from + found[0].to, san: found[0].san, position: place.position };
  }
  return null;
}

export class Marks {
  constructor(places) {
    this.places = places;
    this.list = [];
    this.phrases = [];
  }

  add(found) {
    if (!found) return null;
    const known = this.list.find((mark) => mark.uci === found.uci);
    if (known) return known;
    if (this.list.length >= MARK_COLORS) return null;
    const mark = { ...found, color: this.list.length };
    this.list.push(mark);
    return mark;
  }

  addNotation(san) {
    return this.add(findMove(this.places, (move) => plain(move.san) === plain(san)));
  }

  addPhrase(phrase, san) {
    const mark = phrase.length > 2 ? this.addNotation(san) : null;
    if (mark) this.phrases.push({ phrase, mark });
  }

  // Splits a text into plain pieces and marked ones: [{ text, mark }].
  split(text) {
    const spans = [];
    const claim = (start, end, mark) => {
      if (mark && !spans.some((span) => start < span.end && end > span.start)) spans.push({ start, end, mark });
    };
    for (const { phrase, mark } of this.phrases) {
      const start = text.toLowerCase().indexOf(phrase.toLowerCase());
      if (start !== -1) claim(start, start + phrase.length, mark);
    }
    for (const match of text.matchAll(NOTATION)) claim(match.index, match.index + match[0].length, this.addNotation(match[1]));
    for (const match of text.matchAll(IN_WORDS)) {
      const mark = this.add(findMove(this.places, (move) => move.piece === LETTERS[match[1].toLowerCase()] && move.to === match[2].toLowerCase()));
      claim(match.index, match.index + match[0].length, mark);
    }
    spans.sort((a, b) => a.start - b.start);
    const pieces = [];
    let at = 0;
    for (const span of spans) {
      if (span.start > at) pieces.push({ text: text.slice(at, span.start) });
      pieces.push({ text: text.slice(span.start, span.end), mark: span.mark });
      at = span.end;
    }
    if (at < text.length) pieces.push({ text: text.slice(at) });
    return pieces;
  }

  // Pointing at a marked phrase shows only that move. Clicking plays it on the board.
  render(text, { onPoint, onPlay }) {
    return this.split(text).map((piece) => {
      if (!piece.mark) return piece.text;
      const mark = piece.mark;
      return el("button", {
        type: "button", class: "mark mark-" + mark.color, title: mark.position === null ? null : "Play this on the board",
        onmouseenter: () => onPoint(mark), onmouseleave: () => onPoint(null), onfocus: () => onPoint(mark), onblur: () => onPoint(null),
        onclick: () => { if (mark.position !== null) onPlay(mark); },
      }, piece.text);
    });
  }
}
