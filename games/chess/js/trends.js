import { MOTIFS } from "./lesson.js";

const PROBLEM_KINDS = ["mistake", "missed_chance"];

export function belongsTo(review, username) {
  return !username || review.game.myName.toLowerCase() === username.toLowerCase();
}

// Counts how often each problem came up in the lessons, and how much winning chance it cost.
export function motifTotals(reviews) {
  const totals = new Map();
  for (const review of reviews) {
    if (!review.lesson) continue;
    for (const moment of review.lesson.moments) {
      if (!PROBLEM_KINDS.includes(moment.kind)) continue;
      const move = review.analysis.moves[moment.ply - 1];
      const entry = totals.get(moment.motif) || { motif: moment.motif, label: MOTIFS[moment.motif], count: 0, cost: 0, games: new Set() };
      entry.count += 1;
      entry.cost += move ? move.loss : 0;
      entry.games.add(review.id);
      totals.set(moment.motif, entry);
    }
  }
  const list = Array.from(totals.values()).map((entry) => ({ ...entry, games: entry.games.size }));
  return list.sort((a, b) => b.cost - a.cost);
}

export function phaseTotals(reviews) {
  const phases = { opening: { moves: 0, loss: 0 }, middlegame: { moves: 0, loss: 0 }, endgame: { moves: 0, loss: 0 } };
  for (const review of reviews) {
    for (const move of review.analysis.moves) {
      if (move.color !== review.game.myColor) continue;
      phases[move.phase].moves += 1;
      phases[move.phase].loss += move.loss;
    }
  }
  return phases;
}

export function gradeTotals(reviews) {
  let moves = 0;
  const counts = {};
  for (const review of reviews) {
    const mine = review.analysis.counts[review.game.myColor];
    for (const [grade, count] of Object.entries(mine)) {
      counts[grade] = (counts[grade] || 0) + count;
      moves += count;
    }
  }
  return { moves, counts };
}

// Simple results by opening, over every imported game whether or not it was analyzed.
export function openingResults(games) {
  const table = new Map();
  for (const game of games) {
    if (!game.opening) continue;
    const family = game.opening.split(" ").slice(0, 3).join(" ").replace(/ (Opening|Defense|Game|Gambit|Attack|System)\b.*/, " $1");
    const key = game.myColor + family;
    const row = table.get(key) || { name: family, color: game.myColor, games: 0, wins: 0, losses: 0, draws: 0 };
    row.games += 1;
    if (game.result === "win") row.wins += 1;
    else if (game.result === "loss") row.losses += 1;
    else row.draws += 1;
    table.set(key, row);
  }
  return Array.from(table.values()).sort((a, b) => b.games - a.games);
}

// A short summary of earlier reviews, given to Claude so a lesson can point out patterns.
export function historyForCoach(reviews, currentId) {
  const earlier = reviews.filter((review) => review.id !== currentId && review.lesson);
  if (earlier.length === 0) return "";
  earlier.sort((a, b) => b.game.playedAt - a.game.playedAt);
  const lines = ["Earlier lessons: " + earlier.length + " games."];
  const motifs = motifTotals(earlier).slice(0, 8);
  if (motifs.length > 0) {
    lines.push("Problems that came up, most costly first: " + motifs.map((entry) => entry.motif + " (" + entry.count + " times in " + entry.games + " games)").join(", ") + ".");
  }
  lines.push("Most recent lessons, newest first:");
  for (const review of earlier.slice(0, 5)) {
    const color = review.game.myColor;
    lines.push("- " + new Date(review.game.playedAt).toISOString().slice(0, 10) + ", " + review.game.result + ", " + review.analysis.opening.name + ", accuracy " + review.analysis.accuracy[color] + ". " + review.lesson.headline + " Focus given: " + review.lesson.next_game_focus);
  }
  return lines.join("\n");
}
