import { THEMES, summarizeGame } from "./scan.js";

// Turns reviews and scans into short records that the owner's Claude reads through Jarvis.

const PAGE = "https://saveerjain.com/games/chess/#/game/";
const RESULTS = { win: "Won", loss: "Lost", draw: "Drew" };

function moveNumber(ply) {
  return Math.ceil(ply / 2) + (ply % 2 ? ". " : "... ");
}

function percent(chance) {
  return Math.round(chance * 100) + "%";
}

export function describeScore(score) {
  if (score.mate === 0) return "checkmate";
  if (score.mate !== null) return "forced mate for " + (score.mate > 0 ? "White" : "Black") + " in " + Math.abs(score.mate);
  return (score.cp >= 0 ? "+" : "") + (score.cp / 100).toFixed(1);
}

function linkTo(game) {
  return PAGE + encodeURIComponent(game.id);
}

function describeMistake(mistake) {
  return { ply: mistake.ply, move: moveNumber(mistake.ply) + mistake.san, problem: THEMES[mistake.theme], lost_percent: Math.round(mistake.loss * 100), better: mistake.bestInWords, seconds: mistake.spent === null ? undefined : Math.round(mistake.spent) };
}

// Totals that Jarvis adds up over many games.
function countsFor(facts) {
  const phases = {};
  for (const [name, phase] of Object.entries(facts.phases)) phases[name] = [phase.moves, Math.round(phase.loss * 1000) / 10];
  return { phases, timed_moves: facts.timedMoves, fast_moves: facts.fastMoves };
}

function reviewDetail(game, analysis, lesson) {
  const moves = analysis.moves.map((move) => {
    const parts = ["ply " + move.index, moveNumber(move.index) + move.san, move.color === game.myColor ? "his" : "opponent", move.grade, describeScore(analysis.evaluations[move.index].score)];
    if (move.loss > 0.05) {
      const best = analysis.evaluations[move.index - 1].lines[0];
      parts.push("lost " + percent(move.loss), "better: " + (best ? best.san.slice(0, 6).join(" ") : move.bestSan));
      if (move.facts.length > 0) parts.push(move.facts.join("; "));
    }
    return parts.join(" | ");
  });
  const positions = analysis.moves.filter((move) => move.color === game.myColor && move.loss >= 0.1).map((move) => ({ ply: move.index, before: move.fenBefore }));
  const detail = { game_id: game.id, link: linkTo(game), engine: analysis.engine, moves, positions };
  if (lesson) {
    const { headline, story, opening, moments, did_well, work_on, next_game_focus } = lesson;
    detail.lesson = { headline, story, opening, moments, did_well, work_on, next_game_focus };
  }
  return detail;
}

// One game, from its full review when there is one and otherwise from the quick scan.
export function gameRecord({ scan, review }) {
  const game = (review || scan).game;
  const facts = review ? summarizeGame(game, review.analysis) : scan;
  const summary = {
    summary: RESULTS[game.result] + " as " + (game.myColor === "w" ? "White" : "Black") + " against " + game.opponentName + " (" + game.opponentRating + ")",
    game_id: game.id, reviewed: Boolean(review), time_class: game.timeClass, my_rating: game.myRating, opening: facts.opening,
    accuracy: facts.accuracy, lost_a_winning_position: facts.lostWin || undefined, mistakes: facts.mistakes.map(describeMistake), counts: countsFor(facts), link: linkTo(game),
  };
  if (review && review.lesson) summary.headline = review.lesson.headline;
  const record = { id: game.id, played_at: Math.round(game.playedAt || (review ? review.savedAt : scan.scannedAt)), summary };
  if (review) record.detail = reviewDetail(game, review.analysis, review.lesson);
  return record;
}

// Changes whenever the record would, so nothing is sent twice.
export function gameVersion({ scan, review }) {
  return review ? "review " + review.savedAt : "scan " + scan.scannedAt;
}
