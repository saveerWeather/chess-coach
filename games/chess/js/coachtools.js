import { playMoves, moveLabel, uciLineToSan, Chess } from "./game.js";
import { evaluatePosition } from "./analyze.js";
import { chanceFor } from "./classify.js";
import { describePosition } from "./facts.js";
import { searchBooks, openingPagesFor, findOpening } from "./library.js";

// The tools Claude can use while it prepares a lesson. The engine tools run on the visitor's own machine.

const MAX_ENGINE_SECONDS = 360;

export const TOOL_DEFINITIONS = [
  {
    name: "explore_lines",
    description: "Ask Stockfish what happens in one or more lines. Each line starts from the position just before a given ply of the game and plays the moves you list, for either side. You get back the evaluation, the best continuations and the board facts of the final position. Use it for every 'what if' you want to teach: why the better move works, what punishes the move that was played, whether a natural-looking alternative also fails. Then use it again on the answers to go deeper. Put several lines in one call when you can.",
    input_schema: {
      type: "object",
      properties: {
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              before_ply: { type: "integer", description: "Start from the position just before this ply was played. To try an alternative to ply 23, use 23." },
              moves: { type: "array", items: { type: "string" }, description: "Moves in SAN, in order. May be empty to look at the starting position itself." },
            },
            required: ["before_ply", "moves"],
            additionalProperties: false,
          },
        },
        seconds: { type: "number", description: "Engine time per line, 1 to 20. Use 2 for simple tactics and 8 or more for quiet positions." },
      },
      required: ["lines", "seconds"],
      additionalProperties: false,
    },
  },
  {
    name: "play_out",
    description: "Let Stockfish play both sides from a position for a number of half-moves, to see how a plan unfolds or how a winning position is converted.",
    input_schema: {
      type: "object",
      properties: {
        before_ply: { type: "integer", description: "Start from the position just before this ply was played." },
        moves: { type: "array", items: { type: "string" }, description: "Moves in SAN to play first. May be empty." },
        half_moves: { type: "integer", description: "How many half-moves to play, 2 to 24." },
      },
      required: ["before_ply", "moves", "half_moves"],
      additionalProperties: false,
    },
  },
  {
    name: "search_library",
    description: "Search two classic instructional books (Capablanca's Chess Fundamentals and Edward Lasker's Chess Strategy) for teaching material on a theme, such as 'king and pawn opposition' or 'developing pieces before attacking'.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "look_up_opening",
    description: "Look up an opening line: its name, what strong players choose there and how it scores, and an explanation of its ideas if the library has one.",
    input_schema: {
      type: "object",
      properties: { moves: { type: "array", items: { type: "string" }, description: "The moves from the start of the game, in SAN." } },
      required: ["moves"],
      additionalProperties: false,
    },
  },
];

// Scores are given from the student's side, so "+" always means good for them.
export function scoreForStudent(score, color) {
  const sign = color === "w" ? 1 : -1;
  if (score.winner) return score.winner === color ? "you have won" : "you have lost";
  if (score.mate !== null && score.mate !== undefined) {
    return score.mate * sign > 0 ? "you mate in " + Math.abs(score.mate) : "you get mated in " + Math.abs(score.mate);
  }
  const pawns = (score.cp * sign) / 100;
  return (pawns >= 0 ? "+" : "") + pawns.toFixed(2);
}

function chancePercent(score, color) {
  return Math.round(chanceFor(color, score) * 100) + "%";
}

async function getJsonOrNull(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return await response.json();
  } catch (error) {
    return null;
  }
}

function pieceCount(fen) {
  return fen.split(" ")[0].replace(/[^a-z]/gi, "").length;
}

// With seven pieces or fewer the result is known for certain.
async function tablebaseVerdict(fen) {
  if (pieceCount(fen) > 7) return null;
  const data = await getJsonOrNull("https://tablebase.lichess.ovh/standard?fen=" + encodeURIComponent(fen));
  if (!data || !data.category) return null;
  const best = data.moves && data.moves[0] ? data.moves[0].san : null;
  return { result_for_side_to_move: data.category, best_move: best };
}

export async function mastersMoves(sanMoves) {
  const { ok, played } = playMoves(new Chess().fen(), sanMoves);
  if (!ok) return null;
  const url = "https://explorer.lichess.ovh/masters?topGames=0&moves=5&play=" + played.map((move) => move.uci).join(",");
  const data = await getJsonOrNull(url);
  if (!data || !data.moves) return null;
  return data.moves.map((move) => {
    const total = move.white + move.draws + move.black;
    return { move: move.san, games: total, white_wins: Math.round((100 * move.white) / total) + "%", draws: Math.round((100 * move.draws) / total) + "%", black_wins: Math.round((100 * move.black) / total) + "%" };
  });
}

export class CoachTools {
  constructor({ engine, game, myColor, signal, onActivity }) {
    this.engine = engine;
    this.game = game;
    this.myColor = myColor;
    this.signal = signal;
    this.onActivity = onActivity;
    this.secondsUsed = 0;
    // Every position Claude has been shown, so its final text can be checked against them.
    this.seenFens = new Set(game.fens);
  }

  startFen(beforePly) {
    if (!Number.isInteger(beforePly) || beforePly < 1 || beforePly > this.game.plies.length + 1) {
      throw new Error("before_ply must be a whole number from 1 to " + (this.game.plies.length + 1) + ".");
    }
    return this.game.fens[beforePly - 1];
  }

  spend(seconds) {
    if (this.secondsUsed + seconds > MAX_ENGINE_SECONDS) {
      throw new Error("The engine time for this lesson is used up. Finish with what you have.");
    }
    this.secondsUsed += seconds;
  }

  rememberLine(fen, uciMoves) {
    const chess = new Chess(fen);
    this.seenFens.add(fen);
    for (const uci of uciMoves) {
      try {
        chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      } catch (error) {
        return;
      }
      this.seenFens.add(chess.fen());
    }
  }

  async run(name, input) {
    if (name === "explore_lines") return this.exploreLines(input);
    if (name === "play_out") return this.playOut(input);
    if (name === "search_library") return this.searchLibrary(input);
    if (name === "look_up_opening") return this.lookUpOpening(input);
    throw new Error("There is no tool called " + name + ".");
  }

  async exploreLines({ lines, seconds }) {
    if (!Array.isArray(lines) || lines.length === 0) throw new Error("Give at least one line.");
    if (lines.length > 8) throw new Error("Give at most 8 lines per call.");
    const time = Math.max(1, Math.min(20, Number(seconds) || 2));
    return Promise.all(lines.map(async (line) => {
      const start = this.startFen(line.before_ply);
      const played = playMoves(start, line.moves || []);
      if (!played.ok) {
        const legal = new Chess(played.fen).moves();
        return { line, error: played.illegal + " is not legal there.", legal_moves: legal };
      }
      const sans = played.played.map((move) => move.san);
      const previous = this.game.plies[line.before_ply - 1];
      this.onActivity("Checking " + (sans.length > 0 ? sans.join(" ") : "the position") + (previous ? " at " + moveLabel(previous) : ""));
      this.spend(time);
      const evaluation = await evaluatePosition(this.engine, played.fen, time * 1000, { signal: this.signal });
      for (const move of played.played) this.seenFens.add(move.fen);
      for (const candidate of evaluation.lines) this.rememberLine(played.fen, candidate.pv);
      return {
        before_ply: line.before_ply,
        moves_played: sans,
        evaluation: scoreForStudent(evaluation.score, this.myColor),
        your_winning_chances: chancePercent(evaluation.score, this.myColor),
        best_continuations: evaluation.lines.map((candidate) => ({ line: candidate.san.join(" "), evaluation: scoreForStudent(candidate.score, this.myColor) })),
        depth: evaluation.depth,
        tablebase: await tablebaseVerdict(played.fen),
        board: describePosition(played.fen),
        fen: played.fen,
      };
    }));
  }

  async playOut({ before_ply: beforePly, moves, half_moves: halfMoves }) {
    const start = this.startFen(beforePly);
    const played = playMoves(start, moves || []);
    if (!played.ok) throw new Error(played.illegal + " is not legal there. Legal moves: " + new Chess(played.fen).moves().join(", "));
    const count = Math.max(2, Math.min(24, Number(halfMoves) || 8));
    this.onActivity("Playing out a plan");
    this.spend(count * 0.7);
    for (const move of played.played) this.seenFens.add(move.fen);
    let fen = played.fen;
    const steps = [];
    for (let i = 0; i < count; i += 1) {
      const evaluation = await evaluatePosition(this.engine, fen, 700, { signal: this.signal, multipv: 1 });
      if (evaluation.finished) {
        steps.push({ move: "(game over)", evaluation: scoreForStudent(evaluation.score, this.myColor) });
        break;
      }
      const uci = evaluation.lines[0].pv[0];
      steps.push({ move: uciLineToSan(fen, [uci])[0], evaluation: scoreForStudent(evaluation.score, this.myColor) });
      this.rememberLine(fen, [uci]);
      fen = playMoves(fen, [uci]).fen;
    }
    return { steps, final_board: describePosition(fen), fen };
  }

  searchLibrary({ query }) {
    this.onActivity("Reading about " + query);
    const sections = searchBooks(String(query), 3);
    if (sections.length === 0) return "Nothing found. Try simpler words.";
    return { note: "These books use old notation: P-K4 means the king's pawn to its fourth rank (e4 for White, e5 for Black).", sections };
  }

  async lookUpOpening({ moves }) {
    const played = playMoves(new Chess().fen(), moves);
    if (!played.ok) throw new Error(played.illegal + " is not legal there.");
    const sans = played.played.map((move) => move.san);
    this.onActivity("Looking up " + sans.join(" "));
    const fens = [new Chess().fen()].concat(played.played.map((move) => move.fen));
    for (const fen of fens) this.seenFens.add(fen);
    const pages = openingPagesFor(sans);
    const deepest = pages[pages.length - 1];
    return {
      name: findOpening(fens).name,
      strong_players_choose: (await mastersMoves(sans)) || "not available",
      explanation: deepest ? { after_moves: deepest.moves, text: deepest.text } : "no page for this line",
    };
  }
}
