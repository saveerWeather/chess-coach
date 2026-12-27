// Checks the chess logic behind /games/chess. Run: node tests/chess.mjs
import { readFileSync } from "node:fs";
import { parseInfoLine, centipawnsToBarFraction, scoreToBarFraction, toWhiteScore, formatScore } from "../games/chess/js/uci.js";
import { parseGame, playMoves, uciLineToSan, Chess } from "../games/chess/js/game.js";
import { gradeMove, accuracyFor, centipawnsFor } from "../games/chess/js/classify.js";
import { piecesInDanger, forkTargets, describePosition, describeMove, gamePhase, moveInWords } from "../games/chess/js/facts.js";
import { setLibraryData, findOpening, isBookPosition, openingPagesFor, openingPageUrl, searchBooks } from "../games/chess/js/library.js";
import { readMessageStream } from "../games/chess/js/claude.js";
import { checkLesson, removeUnverified } from "../games/chess/js/lesson.js";
import { themeOf, materialSwing, summarizeGame } from "../games/chess/js/scan.js";
import { gameRecord, gameVersion } from "../games/chess/js/forclaude.js";
import { Marks } from "../games/chess/js/marks.js";

let failures = 0;
let total = 0;
function check(name, condition, detail) {
  total += 1;
  if (condition) return;
  failures += 1;
  console.log("FAIL " + name + (detail === undefined ? "" : ": " + JSON.stringify(detail)));
}

const read = (name) => JSON.parse(readFileSync(new URL("../games/chess/library/" + name, import.meta.url)));
setLibraryData({ openings: read("openings.json"), openingIdeas: read("opening-ideas.json"), books: read("books.json") });

// Reading engine output
const info = parseInfoLine("info depth 18 seldepth 25 multipv 2 score cp -34 nodes 100 nps 500 hashfull 1 tbhits 0 time 20 pv e7e5 g1f3");
check("info depth", info.depth === 18 && info.multipv === 2 && info.cp === -34, info);
check("info pv", info.pv.join(" ") === "e7e5 g1f3", info.pv);
check("info mate", parseInfoLine("info depth 5 score mate -3 pv a1a2").mate === -3);
check("info bound", parseInfoLine("info depth 5 score cp 10 upperbound nodes 1 pv a1a2").bound === "upperbound");
check("info string ignored", parseInfoLine("info string NNUE evaluation using cp 5") === null);
check("info without score ignored", parseInfoLine("info depth 5 currmove e2e4 currmovenumber 1") === null);
check("black score turned round", toWhiteScore({ cp: 50, mate: null }, "b").cp === -50);
check("bar middle", centipawnsToBarFraction(0) === 0.5);
check("bar mate", scoreToBarFraction({ cp: null, mate: -2 }) === 0 && scoreToBarFraction({ cp: null, mate: 4 }) === 1);
check("format", formatScore({ cp: 130, mate: null }) === "+1.3" && formatScore({ cp: null, mate: -2 }) === "-M2");
check("mate ordering", centipawnsFor("w", { mate: 1 }) > centipawnsFor("w", { mate: 5 }) && centipawnsFor("w", { mate: -1 }) < centipawnsFor("w", { mate: -5 }));

// Reading games
const pgn = '[White "A"]\n[Black "B"]\n[Result "1-0"]\n[TimeControl "600+5"]\n\n1. e4 {[%clk 0:10:00]} 1... e5 {[%clk 0:09:55]} 2. Qh5 {[%clk 0:09:50]} 2... Nc6 {[%clk 0:09:50]} 3. Bc4 {[%clk 0:09:45]} 3... Nf6 {[%clk 0:09:40]} 4. Qxf7# {[%clk 0:09:40]} 1-0';
const game = parseGame(pgn);
check("plies", game.plies.length === 7 && game.fens.length === 8);
check("clock", game.plies[0].clock === 600 && game.plies[2].spent === 15, game.plies.map((ply) => ply.spent));
check("uci", game.plies[6].uci === "h5f7");
check("bad pgn", (() => { try { parseGame("1. e4 e4"); return false; } catch (error) { return true; } })());
check("san line", uciLineToSan(new Chess().fen(), ["e2e4", "e7e5", "a1a8"]).join(" ") === "e4 e5");
check("illegal move reported", playMoves(new Chess().fen(), ["e4", "Nf3"]).illegal === "Nf3");
check("uci accepted", playMoves(new Chess().fen(), ["e2e4"]).ok);

// Facts about positions
const start = new Chess().fen();
check("nothing hanging at the start", piecesInDanger(start, "w").length === 0 && piecesInDanger(start, "b").length === 0);
const hanging = "4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1";
check("hanging knight", piecesInDanger(hanging, "b")[0].square === "d5" && piecesInDanger(hanging, "b")[0].undefended);
check("defended knight is not won by a rook", piecesInDanger("4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1", "b").length === 0);
check("pawn attack on defended knight", piecesInDanger("4k3/8/4p3/3n4/4P3/8/8/4K3 w - - 0 1", "b").length === 1);
check("fork", forkTargets("r3k3/2N5/8/8/8/8/8/4K3 b - - 0 1", "c7").length === 2, forkTargets("r3k3/2N5/8/8/8/8/8/4K3 b - - 0 1", "c7"));
check("no fork from a square that loses the piece", forkTargets("r2qk3/2N5/8/8/8/8/8/4K3 b - - 0 1", "c7").length === 0);
const pinned = describePosition("4k3/8/2n5/1B6/8/8/8/4K3 b - - 0 1");
check("pin", pinned.white_pins_and_skewers.some((text) => text.includes("pins the knight on c6 to the king on e8")), pinned.white_pins_and_skewers);
check("no pin through a pawn", describePosition("4k3/3p4/2n5/1B6/8/8/8/4K3 b - - 0 1").white_pins_and_skewers.length === 0);
check("passed pawn", describePosition("4k3/8/8/3P4/8/8/8/4K3 w - - 0 1").white_pawns.includes("passed pawn on d5"));
check("facts leave the position alone", (() => { const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"; describePosition(fen); return new Chess(fen).fen() === fen; })());
check("phase", gamePhase(start, 1) === "opening" && gamePhase("4k3/8/8/3P4/8/8/8/4K3 w - - 0 1", 80) === "endgame");

// Move grades
const evaluation = (score, lines) => ({ score, lines });
const line = (uci, cp, mate = null) => ({ pv: [uci], san: [uci], score: { cp: mate === null ? cp : null, mate } });
const ply = game.plies[2];
const grade = (before, afterScore, extra = {}) => gradeMove({ ply, before: evaluation(before[0].score, before), after: evaluation(afterScore, []), inBook: false, legalMoveCount: 30, previousLoss: 0, givesUpMaterial: false, isRecapture: false, ...extra }).grade;
check("best", grade([line("d1h5", 30), line("g1f3", 25)], { cp: 30, mate: null }) === "best");
check("blunder", grade([line("g1f3", 30), line("d2d4", 25)], { cp: -400, mate: null }) === "blunder");
check("mistake", grade([line("g1f3", 30), line("d2d4", 25)], { cp: -110, mate: null }) === "mistake");
check("inaccuracy", grade([line("g1f3", 30), line("d2d4", 25)], { cp: -50, mate: null }) === "inaccuracy");
check("excellent", grade([line("g1f3", 30), line("d2d4", 25)], { cp: 28, mate: null }) === "excellent");
check("great", grade([line("d1h5", 300), line("g1f3", 0)], { cp: 300, mate: null }) === "great");
check("recapture is not great", grade([line("d1h5", 300), line("g1f3", 0)], { cp: 300, mate: null }, { isRecapture: true }) === "best");
check("brilliant", grade([line("d1h5", 300), line("g1f3", 0)], { cp: 300, mate: null }, { givesUpMaterial: true }) === "brilliant");
check("miss", grade([line("g1f3", 300), line("d2d4", 25)], { cp: 0, mate: null }, { previousLoss: 0.2 }) === "miss");
check("book", grade([line("g1f3", 30), line("d2d4", 25)], { cp: 0, mate: null }, { inBook: true }) === "book");
check("forced", grade([line("d1h5", 30)], { cp: 30, mate: null }, { legalMoveCount: 1 }) === "forced");
check("small slip when winning hugely", ["excellent", "good"].includes(grade([line("g1f3", 1200), line("d2d4", 1190)], { cp: 950, mate: null })));
check("accuracy", accuracyFor("w", [{ color: "w", loss: 0 }, { color: "b", loss: 1 }]) === 100);

const notes = describeMove(game.plies[5], evaluation({ cp: 0 }, [line("g7g6", 0)]), evaluation({ cp: null, mate: 1 }, [line("h5f7", null, 1)]));
check("allows mate", notes.includes("allows a forced checkmate in 1"), notes);

// The library
check("book position", isBookPosition(game.fens[1]) && !isBookPosition("4k3/8/8/3P4/8/8/8/4K3 w - - 0 1"));
const sicilian = parseGame("1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 6. h4 h5");
check("opening name", findOpening(sicilian.fens).name.includes("Najdorf"), findOpening(sicilian.fens));
check("opening pages", openingPagesFor(["e4", "c5", "Nf3"]).length >= 2);
check("opening link", openingPageUrl("e4 c5 Nf3") === "https://en.wikibooks.org/wiki/Chess_Opening_Theory/1._e4/1...c5/2._Nf3");
check("book search", searchBooks("the opposition king pawn ending").some((section) => section.title.startsWith("The opposition")), searchBooks("the opposition king pawn ending").map((section) => section.title));

// Reading Claude's stream, split at awkward places
const events = [
  { type: "message_start", message: { model: "m", usage: { input_tokens: 10 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hmm é" } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "x", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"a":' } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "[1]}" } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } },
  { type: "message_stop" },
];
const bytes = new TextEncoder().encode(events.map((event) => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n").join(""));
const streamOf = (data) => new ReadableStream({ start(controller) { for (let i = 0; i < data.length; i += 7) controller.enqueue(data.slice(i, i + 7)); controller.close(); } });
const message = await readMessageStream(streamOf(bytes));
check("stream", message.content[0].thinking === "Hmm é" && message.content[0].signature === "sig" && message.content[1].input.a[0] === 1 && message.content[1].partialJson === undefined, message);
check("stream usage", message.usage.input_tokens === 10 && message.usage.output_tokens === 7);
check("dropped stream", await readMessageStream(streamOf(bytes.slice(0, 300))).then(() => false, () => true));

// Checking a lesson's claims
const fakeAnalysis = {
  evaluations: game.fens.map((fen, index) => ({ score: { cp: 0, mate: null }, lines: index < 7 ? [{ pv: [index === 5 ? "g7g6" : game.plies[index].uci], san: [index === 5 ? "g6" : game.plies[index].san], score: { cp: 0, mate: null } }] : [] })),
  moves: game.plies.map((item) => ({ ...item, chanceBefore: 0.5, chanceAfter: item.index === 6 ? 0 : 0.5, bestSan: item.index === 6 ? "g6" : item.san })),
};
const moment = (changes) => ({ ply: 6, kind: "mistake", title: "Missed the threat", what_you_may_have_thought: "Attack the queen.", explanation: "The queen on h5 and bishop on c4 both hit f7, so Qxf7 is mate.", better_move: "g6", better_idea: "", line: ["g6", "Qf3"], line_notes: ["Blocks the attack.", "She steps back."], remember: "", ...changes });
const lessonWith = (item) => ({ moments: [item], move_notes: [] });
const runCheck = (lesson) => checkLesson({ lesson, parsed: game, analysis: fakeAnalysis, engine: null, seenFens: new Set(), myColor: "b" });
check("good lesson passes", (await runCheck(lessonWith(moment({})))).length === 0, await runCheck(lessonWith(moment({}))));
check("illegal better move caught", (await runCheck(lessonWith(moment({ better_move: "Nd4e2" })))).length > 0);
check("illegal line caught", (await runCheck(lessonWith(moment({ line: ["g6", "Qxe8"] })))).length > 0);
check("piece that is not there caught", (await runCheck(lessonWith(moment({ explanation: "The rook on d4 is loose." })))).length === 1);
check("impossible move caught", (await runCheck(lessonWith(moment({ explanation: "White wants Rxa7 next." })))).length === 1);
check("impossible move in words caught", (await runCheck(lessonWith(moment({ explanation: "Bring the rook to d4." })))).length === 1);
check("possible move in words passes", (await runCheck(lessonWith(moment({ better_idea: "Push the pawn to g6 and hit the queen." })))).length === 0, await runCheck(lessonWith(moment({ better_idea: "Push the pawn to g6 and hit the queen." }))));
check("captions are checked", (await runCheck(lessonWith(moment({ line_notes: ["The bishop on a1 is safe."] })))).length === 1);
check("move in words", moveInWords(start, "Nf3") === "move your knight from g1 to f3" && moveInWords(game.fens[6], "Qxf7#", "their") === "take the pawn on f7 with their queen, which is checkmate", moveInWords(game.fens[6], "Qxf7#", "their"));
const inDanger = { facts: ["leaves the knight on d5 where it can be taken"], fenBefore: "4k3/p7/8/3n4/8/8/8/3RK3 b - - 0 1", uci: "a7a6", color: "b" };
check("theme: hung piece", themeOf(inDanger, ["d5f6"], ["d1d5", "e8e7", "e1e2"]) === "hung_piece", themeOf(inDanger, ["d5f6"], ["d1d5", "e8e7", "e1e2"]));
check("theme: allowed mate", themeOf({ ...inDanger, facts: ["allows a forced checkmate in 1"] }, [], []) === "allowed_mate");
check("theme: only a worse position", themeOf({ ...inDanger, facts: [] }, ["d5f6"], ["e1e2", "e8e7"]) === "position");
check("material swing waits for the recapture", materialSwing("4k3/8/4p3/3n4/8/8/8/3RK3 w - - 0 1", ["d1d5", "e6d5"], "w") === 0);
const ideas = new Marks([{ fen: game.fens[5], position: 5 }, { fen: game.fens[6], position: 6 }]);
ideas.addNotation("g6"); ideas.addPhrase("block with the pawn", "g6");
const pieces = ideas.split("You could block with the pawn, because 4. Qxf7# is mate and the knight to a4 is nonsense.");
check("marks", pieces.filter((piece) => piece.mark).map((piece) => piece.text + "=" + piece.mark.uci + piece.mark.color + piece.mark.position).join() === "block with the pawn=g7g605,4. Qxf7#=h5f716", pieces);
check("marks keep the text", pieces.map((piece) => piece.text).join("") === "You could block with the pawn, because 4. Qxf7# is mate and the knight to a4 is nonsense.");
check("missing ply caught", (await runCheck(lessonWith(moment({ ply: 99 })))).length === 1);
check("unverified removed", removeUnverified(lessonWith(moment({})), [{ place: "moments", index: 0 }]).moments.length === 0);

// Records for Claude
{
  const played = parseGame("1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0");
  const line = { pv: ["g7g6"], san: ["g6", "Qf3"], score: { cp: 30, mate: null } };
  const evaluations = played.fens.map((fen, index) => ({ score: index === 7 ? { cp: null, mate: 0 } : { cp: 30, mate: null }, lines: index === 7 ? [] : [line] }));
  const moves = played.plies.map((ply, index) => ({ ...ply, index: index + 1, color: index % 2 ? "b" : "w", fenBefore: played.fens[index], fenAfter: played.fens[index + 1], bestSan: index === 5 ? "g6" : ply.san, loss: index === 5 ? 0.6 : 0, chanceBefore: 0.5, chanceAfter: 0.5, grade: index === 5 ? "blunder" : "good", phase: "opening", spent: 3, facts: index === 5 ? ["allows a forced checkmate in 1"] : [] }));
  const me = { id: "chesscom:a/b", myColor: "b", myName: "me", myRating: 800, opponentName: "you", opponentRating: 790, result: "loss", playedAt: 1766000000000, timeClass: "rapid" };
  const analysis = { engine: "Stockfish", opening: { name: "Italian" }, accuracy: { w: 90, b: 60 }, moves, evaluations };
  const lesson = { headline: "Watch f7", story: "s", opening: {}, moments: [], did_well: [], work_on: [], next_game_focus: "threats", cost: 0.5, model: "m" };
  const record = gameRecord({ review: { id: me.id, game: me, analysis, lesson, savedAt: 5 } });
  check("record for Claude", record.summary.summary === "Lost as Black against you (790)" && record.summary.reviewed && record.summary.headline === "Watch f7" && record.summary.link.endsWith("chesscom%3Aa%2Fb"), record.summary);
  check("record mistake in words", JSON.stringify(record.summary.mistakes) === JSON.stringify([{ ply: 6, move: "3... Nf6", problem: "Allowed a forced checkmate", lost_percent: 60, better: "move your pawn from g7 to g6", seconds: 3 }]) && record.summary.counts.phases.opening.join() === "3,60", record.summary.mistakes);
  check("record moves", record.detail.moves.length === 7 && record.detail.moves[5].includes("his | blunder") && record.detail.moves[5].includes("better: g6 Qf3") && record.detail.moves[6].includes("checkmate"), record.detail.moves);
  check("record leaves out private costs", !JSON.stringify(record).includes("cost"));
  const scan = { ...summarizeGame(me, analysis), scannedAt: 7 };
  check("scan record", gameRecord({ scan }).detail === undefined && gameRecord({ scan }).summary.reviewed === false && gameVersion({ scan }) === "scan 7");
}

console.log(total - failures + "/" + total + " passed");
process.exit(failures ? 1 : 0);
