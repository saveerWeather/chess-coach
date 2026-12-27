import { moveLabel, playMoves, uciLineToSan, Chess } from "./game.js";
import { chanceFor } from "./classify.js";
import { describePosition } from "./facts.js";
import { evaluatePosition } from "./analyze.js";
import { loadReadingLibrary, openingPagesFor, searchBooks } from "./library.js";
import { CoachTools, TOOL_DEFINITIONS, mastersMoves, scoreForStudent } from "./coachtools.js";
import { runConversation, costOf } from "./claude.js";

export const MOTIFS = {
  hanging_piece: "Left a piece hanging",
  missed_capture: "Missed a free capture",
  missed_threat: "Missed the opponent's threat",
  fork: "Fork",
  pin: "Pin",
  skewer: "Skewer",
  discovered_attack: "Discovered attack",
  removing_the_defender: "Removing the defender",
  trapped_piece: "Trapped piece",
  back_rank: "Back rank",
  missed_mate: "Missed checkmate",
  mating_attack: "Mating attack",
  king_safety: "King safety",
  development: "Development",
  opening_knowledge: "Opening knowledge",
  center_control: "Control of the center",
  pawn_structure: "Pawn structure",
  bad_trade: "Bad trade",
  piece_activity: "Piece activity",
  no_plan: "Playing without a plan",
  converting_a_win: "Converting a winning position",
  defending: "Defending a worse position",
  endgame_technique: "Endgame technique",
  passed_pawn: "Passed pawns",
  time_management: "Time management",
};

// Themes that exist at lichess.org/training/<theme>.
export const PRACTICE_THEMES = {
  hangingPiece: "Hanging pieces",
  fork: "Forks",
  pin: "Pins",
  skewer: "Skewers",
  discoveredAttack: "Discovered attacks",
  capturingDefender: "Capturing the defender",
  trappedPiece: "Trapped pieces",
  backRankMate: "Back-rank mates",
  mateIn1: "Mate in 1",
  mateIn2: "Mate in 2",
  mateIn3: "Mate in 3",
  exposedKing: "Exposed king",
  kingsideAttack: "Kingside attacks",
  attackingF2F7: "Attacking f2 and f7",
  defensiveMove: "Defensive moves",
  deflection: "Deflection",
  sacrifice: "Sacrifices",
  promotion: "Promotion",
  advancedPawn: "Advanced pawns",
  pawnEndgame: "Pawn endgames",
  rookEndgame: "Rook endgames",
  queenEndgame: "Queen endgames",
  opening: "Openings",
  middlegame: "Middlegames",
};

function objectSchema(properties) {
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

const TEXT = { type: "string" };
const TEXT_LIST = { type: "array", items: { type: "string" } };

export const LESSON_SCHEMA = objectSchema({
  headline: TEXT,
  story: TEXT,
  opening: objectSchema({ what_happened: TEXT, plan_to_remember: TEXT }),
  moments: {
    type: "array",
    items: objectSchema({
      ply: { type: "integer" },
      kind: { type: "string", enum: ["mistake", "missed_chance", "good_move", "turning_point"] },
      title: TEXT,
      motif: { type: "string", enum: Object.keys(MOTIFS) },
      what_you_may_have_thought: TEXT,
      explanation: TEXT,
      better_move: { type: ["string", "null"] },
      better_idea: TEXT,
      line: TEXT_LIST,
      line_notes: TEXT_LIST,
      highlights: { type: "array", items: objectSchema({ phrase: TEXT, move: TEXT }) },
      remember: TEXT,
    }),
  },
  move_notes: { type: "array", items: objectSchema({ ply: { type: "integer" }, note: TEXT }) },
  did_well: TEXT_LIST,
  work_on: TEXT_LIST,
  practice: { type: "array", items: objectSchema({ theme: { type: "string", enum: Object.keys(PRACTICE_THEMES) }, why: TEXT }) },
  next_game_focus: TEXT,
});

const SYSTEM_PROMPT = `You are a chess teacher reviewing one game with the student who played it. Your student reads your lesson while stepping through the game on a board, with an evaluation bar and move grades already on screen. The numbers are covered. What they need from you is understanding: what was going on, what they were probably thinking, why it did or didn't work, and what to look for next time.

How to prepare
- You are given the whole game with Stockfish's evaluations, board facts computed by code, opening notes and book excerpts. Trust these over your own reading of the board. You are good at explaining chess ideas and less reliable at seeing a position, so check with the tools before you claim anything concrete.
- Investigate like a curious coach. For each moment you plan to teach, use explore_lines to find out what actually punishes the move played, why the better move works, and what happens after the reply the student would naturally expect. Follow up on surprising answers with further calls. Batch lines together.
- Every evaluation you see is from the student's side: plus is good for them.

How to teach
- Choose the 4 to 8 moments that teach the most. Prefer mistakes that come from a habit over one-off slips, and choose something the student could realistically have found. Include at least one thing they did well, with the reason it was good. If several mistakes share a cause, say so.
- Do not skip a costly mistake. Every blunder by the student gets a moment, unless another moment already teaches the same thing and mentions it.
- Pitch it to the student's rating. Below about 1200, games are decided by pieces left where they can be taken, missed threats and missed simple tactics, so teach a repeatable check before each move (what does their last move threaten, what is undefended, what are my checks and captures), healthy development, king safety and simple plans. Leave out engine moves whose point only shows many moves deep. Above that, bring in more strategy and calculation.
- what_you_may_have_thought: the reasonable idea behind the move, in one sentence. Be fair to them. For a good move, say what they saw.
- explanation: 2 to 5 sentences in plain words. Name the squares and pieces. Say what the opponent can do, then what to do instead and why that works. Do not quote evaluation numbers.
- Write in words, not notation. The student does not think in "Nd4" or "14...Rfe8", and telling them which move was best teaches little. Say which piece goes where and what it does there: "move the attacked knight to d4, where nothing can take it and it hits their knight". Explain the clue on the board that should have led them to the idea. In title, thought, explanation, remember, story, opening and move_notes, avoid move notation; when a sequence of moves matters, put it in line, where they can watch it. An opening may be named with its first moves.
- remember: one short rule they can carry into other games.
- better_move: the move you recommend instead, in SAN, legal in the position before that ply, or null if the move played was right. better_idea: one sentence in words saying what that move does and why it helps, or an empty string if better_move is null. line: the moves that show your point, in SAN, starting from the position before that ply (so it normally begins with better_move), or empty. line_notes: one short caption in words for each move in line, in the same order, saying what that move does or threatens. The student reads each caption as the move is played on the board, so this is where the teaching happens. highlights: up to 4 moves your text talks about, each shown on the board in its own color. phrase: 2 to 6 words copied exactly from explanation or better_idea that describe the move, such as "attacked knight to d4". move: that move in SAN, playable either before the student's move or straight after it. Include better_move, and the opponent's threat if there is one.
- move_notes: one short sentence each for 10 to 25 other moves by either side, so the student has something to read as they step through: the idea of an opening move, a threat to notice, a plan. Do not repeat the moments.
- opening: how the opening went, and the plan to remember next time this position comes up, using the opening notes. Say if the student left known theory for no reason, but at lower ratings care about ideas over memorised moves.
- story: 2 to 4 sentences on how the game was won or lost.
- If the clock mattered (rushed blunders, or long thinks on easy moves), mention it.
- did_well, work_on: 1 to 3 items each. practice: 2 or 3 themes matched to this game. next_game_focus: the single thing to concentrate on in the next game.
- If you are given the student's history, connect this game to it: name a pattern that keeps coming back, or one that is improving.

Write to the student as "you", warmly and directly. No flattery and no scolding. In the fields better_move and line, use standard notation (Nf3, exd5, O-O).

Your answer is checked by code: every move you mention must be legal in the position you are discussing, every piece you place on a square must really be there, and better_move must hold up in the engine.`;

function formatClock(seconds) {
  if (seconds === null) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return minutes + ":" + String(rest).padStart(2, "0");
}

function chanceText(value) {
  return Math.round(value * 100) + "%";
}

function describeGameMove(move, analysis, myColor) {
  const mine = move.color === myColor;
  const before = analysis.evaluations[move.index - 1];
  const after = analysis.evaluations[move.index];
  const myChanceBefore = mine ? move.chanceBefore : 1 - move.chanceBefore;
  const myChanceAfter = mine ? move.chanceAfter : 1 - move.chanceAfter;
  let text = "ply " + move.index + " | " + moveLabel(move) + " (" + (mine ? "student" : "opponent") + ") | " + move.grade;
  text += " | " + scoreForStudent(before.score, myColor) + " -> " + scoreForStudent(after.score, myColor);
  text += " | student's chances " + chanceText(myChanceBefore) + " -> " + chanceText(myChanceAfter);
  if (move.clock !== null) text += " | clock " + formatClock(move.clock) + (move.spent !== null ? ", spent " + Math.round(move.spent) + "s" : "");
  if (move.facts.length > 0) text += " | this move " + move.facts.join("; ");
  const isImportant = move.loss > 0.05 || move.grade === "great" || move.grade === "brilliant";
  if (isImportant) {
    text += "\n    engine's choices here: " + before.lines.map((line) => line.san.join(" ") + " (" + scoreForStudent(line.score, myColor) + ")").join("  /  ");
    if (after.lines.length > 0) text += "\n    best play after the move: " + after.lines[0].san.join(" ") + " (" + scoreForStudent(after.lines[0].score, myColor) + ")";
  }
  return text;
}

function keyPositions(analysis, myColor) {
  const ranked = analysis.moves.filter((move) => move.color === myColor && move.loss > 0.05);
  ranked.sort((a, b) => b.loss - a.loss);
  const chosen = ranked.slice(0, 8).sort((a, b) => a.index - b.index);
  return chosen.map((move) => ({ before_ply: move.index, move_played: moveLabel(move), board_before_the_move: describePosition(move.fenBefore) }));
}

function bookQueryFor(analysis, myColor) {
  const words = [];
  for (const move of analysis.moves) {
    if (move.color !== myColor || move.loss < 0.1) continue;
    words.push(move.facts.join(" "));
    if (move.phase === "endgame") words.push("endgame king pawn");
    if (move.phase === "opening") words.push("opening development pieces");
  }
  return words.join(" ") || "general principles development plan";
}

// "game" is the imported game, "parsed" the output of parseGame.
export async function buildGameReport({ game, parsed, analysis, history, goal }) {
  await loadReadingLibrary();
  const color = game.myColor;
  const sans = parsed.plies.map((ply) => ply.san);
  const parts = [];

  parts.push("<student>\nPlays as " + (color === "w" ? "White" : "Black") + " in this game. Rating: " + (game.myRating || "unknown") + ". Opponent's rating: " + (game.opponentRating || "unknown") + ".");
  if (goal) parts.push("Goal: " + goal);
  parts.push("</student>");

  if (history) parts.push("<history>\n" + history + "\n</history>");

  parts.push("<game>\nResult for the student: " + game.result + (game.howItEnded ? " (" + game.howItEnded + ")" : "") + ". Time control: " + (game.timeControl || "unknown") + ". Opening: " + analysis.opening.name + ". Last move found in opening databases: ply " + analysis.lastBookPly + ".");
  parts.push("Accuracy estimate: student " + analysis.accuracy[color] + ", opponent " + analysis.accuracy[color === "w" ? "b" : "w"] + ".\n");
  for (const move of analysis.moves) parts.push(describeGameMove(move, analysis, color));
  parts.push("</game>");

  parts.push("<key_positions>\n" + JSON.stringify(keyPositions(analysis, color)) + "\n</key_positions>");

  const pages = openingPagesFor(sans).slice(-3);
  const masters = await mastersMoves(sans.slice(0, Math.max(0, Math.min(analysis.lastBookPly, 20))));
  parts.push("<opening_notes>");
  for (const page of pages) parts.push("After " + page.moves + " (Wikibooks):\n" + page.text.slice(0, 2500));
  if (masters) parts.push("What strong players choose where this game left the opening databases (ply " + (Math.min(analysis.lastBookPly, 20) + 1) + "): " + JSON.stringify(masters));
  parts.push("</opening_notes>");

  parts.push("<book_excerpts>");
  for (const section of searchBooks(bookQueryFor(analysis, color), 2)) parts.push(section.book + ", " + section.title + ":\n" + section.text);
  parts.push("</book_excerpts>");

  parts.push("Investigate with the tools, then write the lesson.");
  return { text: parts.join("\n"), openingPages: pages.map((page) => ({ moves: page.moves, url: page.url })) };
}

// ---- Checking what Claude wrote ----

const MOVE_PATTERN = /\b(?:O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][18]=[QRBN])(?![a-z0-9])/g;
const PIECE_PATTERN = /\b(king|queen|rook|bishop|knight|pawn) on ([a-h][1-8])\b/gi;
const WORD_MOVE_PATTERN = /\b(king|queen|rook|bishop|knight|pawn) to ([a-h][1-8])\b/gi;
const PIECE_LETTERS = { king: "k", queen: "q", rook: "r", bishop: "b", knight: "n", pawn: "p" };

function plainSan(san) {
  return san.replace(/[+#]/g, "");
}

function withOtherSideToMove(fen) {
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-";
  return parts.join(" ");
}

function legalMovesFor(fen, cache) {
  if (cache.has(fen)) return cache.get(fen);
  const names = new Set();
  for (const version of [fen, withOtherSideToMove(fen)]) {
    try {
      const moves = new Chess(version, { skipValidation: true }).moves({ verbose: true });
      for (const move of moves) {
        const plain = plainSan(move.san);
        names.add(plain);
        names.add(plain.replace("x", ""));
        if (move.piece !== "p") names.add(move.piece.toUpperCase() + move.to);
      }
    } catch (error) {
      // A flipped position can be impossible (the other king in check). The normal one still counts.
    }
  }
  cache.set(fen, names);
  return names;
}

function positionsAlong(fen, moves) {
  const fens = [fen];
  for (const move of playMoves(fen, moves).played) fens.push(move.fen);
  return fens;
}

function checkText(text, fens, playedNames, cache) {
  const problems = [];
  for (const mention of new Set(text.match(MOVE_PATTERN) || [])) {
    const name = plainSan(mention);
    if (playedNames.has(name)) continue;
    const possible = fens.some((fen) => legalMovesFor(fen, cache).has(name));
    if (!possible) problems.push(mention + " is not possible in the positions being discussed");
  }
  for (const match of text.matchAll(WORD_MOVE_PATTERN)) {
    const letter = PIECE_LETTERS[match[1].toLowerCase()];
    const square = match[2].toLowerCase();
    const name = (letter === "p" ? "" : letter.toUpperCase()) + square;
    const arrives = fens.some((fen) => {
      const piece = new Chess(fen, { skipValidation: true }).get(square);
      return (piece && piece.type === letter) || legalMovesFor(fen, cache).has(name);
    });
    if (!arrives) problems.push("no " + match[1].toLowerCase() + " can go to " + square + " in the positions being discussed");
  }
  for (const match of text.matchAll(PIECE_PATTERN)) {
    const letter = PIECE_LETTERS[match[1].toLowerCase()];
    const square = match[2].toLowerCase();
    const found = fens.some((fen) => {
      const piece = new Chess(fen, { skipValidation: true }).get(square);
      return piece && piece.type === letter;
    });
    if (!found) problems.push("there is no " + match[1].toLowerCase() + " on " + square + " in the positions being discussed");
  }
  return problems;
}

async function checkBetterMove({ moment, move, analysis, engine, signal }) {
  const played = playMoves(move.fenBefore, [moment.better_move]);
  if (!played.ok) return "better_move " + moment.better_move + " is not legal before ply " + moment.ply;
  const uci = played.played[0].uci;
  const before = analysis.evaluations[move.index - 1];
  const known = before.lines.find((line) => line.pv[0] === uci);
  let score;
  if (known) score = known.score;
  else score = (await evaluatePosition(engine, played.fen, 2500, { signal, multipv: 1 })).score;
  const chance = chanceFor(move.color, score);
  if (move.chanceBefore - chance > 0.1) {
    return "better_move " + moment.better_move + " is not good: the engine prefers " + move.bestSan;
  }
  if (uci !== move.uci && chance <= move.chanceAfter + 0.01 && moment.kind !== "good_move") {
    return "better_move " + moment.better_move + " is no better than the move played";
  }
  return null;
}

export async function checkLesson({ lesson, parsed, analysis, engine, seenFens, myColor, signal }) {
  const cache = new Map();
  const problems = [];
  const playedNames = new Set(parsed.plies.map((ply) => plainSan(ply.san)));
  const report = (place, index, text) => problems.push({ place, index, text });

  const nearby = (move) => {
    const before = analysis.evaluations[move.index - 1];
    const after = analysis.evaluations[move.index];
    let fens = parsed.fens.slice(Math.max(0, move.index - 3), move.index + 5);
    for (const line of before.lines) fens = fens.concat(positionsAlong(move.fenBefore, line.pv));
    for (const line of after.lines) fens = fens.concat(positionsAlong(move.fenAfter, line.pv));
    return fens;
  };
  const explored = Array.from(seenFens);

  for (let i = 0; i < lesson.moments.length; i += 1) {
    const moment = lesson.moments[i];
    const move = analysis.moves[moment.ply - 1];
    if (!move) {
      report("moments", i, "ply " + moment.ply + " does not exist");
      continue;
    }
    if (move.color !== myColor && moment.kind !== "turning_point") {
      report("moments", i, "ply " + moment.ply + " was played by the opponent; use the student's ply, or kind turning_point");
    }
    let fens = nearby(move).concat(explored);
    if (moment.line.length > 0) {
      const line = playMoves(move.fenBefore, moment.line);
      if (!line.ok) report("moments", i, "in line, " + line.illegal + " is not legal after " + (line.played.map((step) => step.san).join(" ") || "the position before ply " + moment.ply));
      fens = fens.concat(line.played.map((step) => step.fen));
    }
    if (moment.better_move) {
      const problem = await checkBetterMove({ moment, move, analysis, engine, signal });
      if (problem) report("moments", i, problem);
      else fens = fens.concat(positionsAlong(move.fenBefore, [moment.better_move]));
    }
    for (const text of checkText([moment.title, moment.what_you_may_have_thought, moment.explanation, moment.better_idea, ...moment.line_notes].join(". "), fens, playedNames, cache)) report("moments", i, text);
  }

  for (let i = 0; i < lesson.move_notes.length; i += 1) {
    const note = lesson.move_notes[i];
    const move = analysis.moves[note.ply - 1];
    if (!move) {
      report("move_notes", i, "ply " + note.ply + " does not exist");
      continue;
    }
    for (const text of checkText(note.note, nearby(move).concat(explored), playedNames, cache)) report("move_notes", i, text);
  }
  return problems;
}

// Anything still wrong after Claude has had its chances to fix it is removed rather than shown.
export function removeUnverified(lesson, problems) {
  const badMoments = new Set(problems.filter((problem) => problem.place === "moments").map((problem) => problem.index));
  const badNotes = new Set(problems.filter((problem) => problem.place === "move_notes").map((problem) => problem.index));
  return {
    ...lesson,
    moments: lesson.moments.filter((moment, index) => !badMoments.has(index)),
    move_notes: lesson.move_notes.filter((note, index) => !badNotes.has(index)),
    removed: badMoments.size + badNotes.size,
  };
}

function readLesson(message) {
  const texts = message.content.filter((block) => block.type === "text");
  const last = texts[texts.length - 1];
  if (!last) throw new Error("Claude sent an empty answer. Try again.");
  return JSON.parse(last.text);
}

function tidyLesson(lesson, analysis) {
  const seen = new Set();
  lesson.moments.sort((a, b) => a.ply - b.ply);
  lesson.moments = lesson.moments.filter((moment) => {
    if (seen.has(moment.ply)) return false;
    seen.add(moment.ply);
    return true;
  });
  for (const moment of lesson.moments) {
    // Lessons written before captions existed have neither field.
    moment.better_idea = moment.better_idea || "";
    moment.highlights = moment.highlights || [];
    moment.line_notes = (moment.line_notes || []).slice(0, moment.line.length);
    const move = analysis.moves[moment.ply - 1];
    if (move && moment.better_move) {
      const played = playMoves(move.fenBefore, [moment.better_move]);
      if (played.ok) moment.better_move = played.played[0].san;
      if (played.ok && played.played[0].uci === move.uci) moment.better_move = null;
    }
  }
  return lesson;
}

export async function createLesson({ engine, game, parsed, analysis, history, goal, model, effort, signal, onActivity, record = () => {} }) {
  onActivity("Gathering opening notes and book passages");
  const report = await buildGameReport({ game, parsed, analysis, history, goal });
  const tools = new CoachTools({ engine, game: parsed, myColor: game.myColor, signal, onActivity });
  const messages = [{ role: "user", content: report.text }];
  let cost = 0;
  let toolCalls = 0;

  const request = {
    model,
    max_tokens: 40000,
    system: SYSTEM_PROMPT,
    tools: TOOL_DEFINITIONS,
    cache_control: { type: "ephemeral" },
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort, format: { type: "json_schema", schema: LESSON_SCHEMA } },
  };
  const conversation = {
    request,
    messages,
    signal,
    runTool: async (name, input) => {
      toolCalls += 1;
      const startedAt = Date.now();
      const engineBefore = tools.secondsUsed;
      const entry = { kind: "tool", name, input };
      try {
        const output = await tools.run(name, input);
        entry.resultCharacters = JSON.stringify(output).length;
        return output;
      } catch (error) {
        entry.error = error.message;
        throw error;
      } finally {
        entry.seconds = (Date.now() - startedAt) / 1000;
        entry.engineSeconds = tools.secondsUsed - engineBefore;
        record(entry);
      }
    },
    onUsage: (usage, details) => {
      const turnCost = costOf(model, usage);
      cost += turnCost;
      record({ kind: "claude", cost: turnCost, usage, ...details });
    },
    onEvent: (event) => {
      if (event.type === "start" && event.block.type === "thinking") onActivity("Thinking about the game");
      if (event.type === "start" && event.block.type === "text") onActivity("Writing the lesson");
      if (event.type === "stop" && event.block.type === "thinking" && event.block.thinking) {
        onActivity("Thinking", event.block.thinking);
        record({ kind: "thinking", text: event.block.thinking });
      }
    },
    onRetry: (seconds, error) => onActivity("Waiting " + seconds + " seconds, then trying again: " + error.message),
  };

  let lesson = tidyLesson(readLesson(await runConversation({ ...conversation, maxTurns: 18 })), analysis);
  let problems = [];
  for (let round = 0; round < 3; round += 1) {
    onActivity("Checking every move in the lesson with the engine");
    problems = await checkLesson({ lesson, parsed, analysis, engine, seenFens: tools.seenFens, myColor: game.myColor, signal });
    record({ kind: "check", problems: problems.map((problem) => problem.place + "[" + problem.index + "]: " + problem.text) });
    if (problems.length === 0 || round === 2) break;
    onActivity("Asking Claude to fix " + problems.length + (problems.length === 1 ? " detail" : " details"));
    const list = problems.map((problem) => "- " + problem.place + "[" + problem.index + "]: " + problem.text).join("\n");
    messages.push({ role: "user", content: "The checker found problems in the lesson:\n" + list + "\n\nLook at the positions again with the tools where needed, then send the complete corrected lesson. Leave out anything you cannot confirm. Items are numbered in order of ply, starting at 0." });
    lesson = tidyLesson(readLesson(await runConversation({ ...conversation, maxTurns: 8 })), analysis);
  }
  if (problems.length > 0) lesson = removeUnverified(lesson, problems);

  return { ...lesson, model, effort, cost, toolCalls, engineSeconds: Math.round(tools.secondsUsed), openingPages: report.openingPages, createdAt: Date.now() };
}

