import { el, svg, dateText } from "./dom.js";
import { loadAllReviews, loadAllScans } from "./store.js";
import { getSetting } from "./settings.js";
import { imported, startImport, importNextMonth, hasMoreMonths } from "./games.js";
import { scanGames, scanOverview } from "./scan.js";
import { keepScreenOn } from "./jobs.js";
import { belongsTo, motifTotals, phaseTotals, gradeTotals, openingResults } from "./trends.js";

function barRow(label, value, largest, note) {
  return el("div", { class: "bar-row" },
    el("span", { class: "bar-label" }, label),
    el("span", { class: "bar-track" }, el("span", { class: "bar-value", style: "width:" + (largest > 0 ? (value / largest) * 100 : 0) + "%" })),
    el("span", { class: "bar-note" }, note));
}

function accuracyChart(reviews) {
  const values = reviews.map((review) => review.analysis.accuracy[review.game.myColor]);
  const x = (index) => (values.length === 1 ? 300 : 40 + (index / (values.length - 1)) * 540);
  const y = (value) => 170 - (value / 100) * 150;
  const picture = svg("svg", { viewBox: "0 0 600 190", class: "line-chart", role: "img", "aria-label": "Accuracy in each analyzed game, oldest to newest" });
  for (const level of [0, 50, 100]) {
    const label = svg("text", { x: 30, y: y(level) + 4, "text-anchor": "end" });
    label.textContent = level;
    picture.append(svg("line", { x1: 36, x2: 590, y1: y(level), y2: y(level), class: "grid" }), label);
  }
  picture.append(svg("polyline", { points: values.map((value, index) => x(index) + "," + y(value)).join(" "), class: "series" }));
  values.forEach((value, index) => {
    const title = svg("title");
    title.textContent = dateText(reviews[index].game.playedAt) + " vs " + reviews[index].game.opponentName + ": " + value + "%";
    const link = svg("a", { href: "#/game/" + encodeURIComponent(reviews[index].id) }, svg("circle", { cx: x(index), cy: y(value), r: 5, class: "point" }, title));
    picture.append(link);
  });
  return picture;
}

const GAMES_TO_SCAN = 50;

async function drawScan(box, username, getEngine, controller) {
  const scans = (await loadAllScans()).filter((scan) => belongsTo(scan, username));
  const status = el("p", { class: "muted", role: "status" });
  const bar = el("progress", { max: 1, value: 0, hidden: true });
  const button = el("button", { type: "button", class: "btn" }, scans.length === 0 ? "Scan my games" : "Scan new games");
  button.addEventListener("click", async () => {
    button.disabled = true;
    const letScreenSleep = await keepScreenOn();
    try {
      if (imported.games.length === 0) {
        status.textContent = "Loading games from chess.com…";
        await startImport(username);
      }
      while (hasMoreMonths() && imported.games.length < GAMES_TO_SCAN) await importNextMonth();
      const engine = getEngine();
      bar.hidden = false;
      await engine.start((fraction) => { status.textContent = "Downloading the engine, first time only (" + Math.round(fraction * 100) + "%)"; });
      const result = await scanGames({ games: imported.games.slice(0, GAMES_TO_SCAN), engine, signal: controller.signal, onProgress: (done, total) => {
        bar.value = total === 0 ? 1 : done / total;
        status.textContent = "Scanned " + done + " of " + total + " games. Keep this page open.";
      } });
      window.dispatchEvent(new Event("chess-scan-finished"));
      await drawScan(box, username, getEngine, controller);
      if (result.failed > 0) box.append(el("p", { class: "problem" }, result.failed + " games could not be scanned."));
    } catch (error) {
      if (error.name !== "AbortError") status.textContent = error.message;
      button.disabled = false;
    }
    letScreenSleep();
  });

  const parts = [el("h2", {}, "Patterns across your games")];
  if (!username) {
    box.replaceChildren(...parts, el("p", {}, "Enter your chess.com name on the ", el("a", { href: "#/" }, "games page"), " first."));
    return;
  }
  if (scans.length === 0) {
    parts.push(el("p", { class: "muted" }, "Stockfish takes a quick look at your last " + GAMES_TO_SCAN + " games and sorts your mistakes into themes. It's free and doesn't use Claude."));
  } else {
    const { total, themes, phases } = scanOverview(scans);
    const largest = themes.length > 0 ? themes[0].cost : 1;
    parts.push(el("p", { class: "lead" }, "From a quick scan of " + total.games + " games: " + (total.mistakes / total.games).toFixed(1) + " serious mistakes a game, and " + total.lostWins + (total.lostWins === 1 ? " game" : " games") + " not won from a winning position."));
    if (total.timedMistakes > 0) parts.push(el("p", {}, Math.round((100 * total.fastMistakes) / total.timedMistakes) + "% of those mistakes were played in under 5 seconds. For comparison, " + Math.round((100 * total.fastMoves) / total.timedMoves) + "% of all your moves were that fast."));
    parts.push(el("p", { class: "muted" }, "Ranked by how much winning chance they cost. Open one to see the worst examples."));
    for (const theme of themes) {
      parts.push(el("details", { class: "theme" }, el("summary", {}, barRow(theme.label, theme.cost, largest, theme.count + " in " + theme.games + " games")),
        el("ul", {}, theme.examples.slice(0, 6).map((example) => el("li", {}, el("a", { href: "#/game/" + encodeURIComponent(example.game.id) + "/" + example.ply }, Math.ceil(example.ply / 2) + (example.ply % 2 ? ". " : "... ") + example.san + " vs " + example.game.opponentName), ". Stronger was to " + example.bestInWords + ".")))));
    }
    const rates = Object.entries(phases).map(([name, phase]) => ({ name, rate: (100 * phase.loss) / phase.moves, moves: phase.moves }));
    const worst = Math.max(...rates.map((entry) => entry.rate));
    parts.push(el("h3", {}, "Winning chance lost per move"), rates.map((entry) => barRow(entry.name[0].toUpperCase() + entry.name.slice(1), entry.rate, worst, entry.rate.toFixed(1) + "% over " + entry.moves + " moves")));
  }
  box.replaceChildren(...parts.flat(), bar, status, button);
}

export async function showTrends(view, getEngine) {
  const controller = new AbortController();
  const scanBox = el("section", { class: "scan-box" });
  const username = imported.username || getSetting("username");
  const reviews = (await loadAllReviews()).filter((review) => belongsTo(review, username));
  reviews.sort((a, b) => a.game.playedAt - b.game.playedAt);
  await drawScan(scanBox, username, getEngine, controller);
  const parts = [el("h1", {}, "Trends"), scanBox];

  if (reviews.length === 0) {
    parts.push(el("p", {}, "Review a few games to see how your lessons add up. ", el("a", { href: "#/" }, "Pick a game")));
  } else {
    parts.push(el("h2", {}, "Your reviewed games"), el("p", { class: "lead" }, "From " + reviews.length + (reviews.length === 1 ? " analyzed game." : " analyzed games.") + (reviews.length < 10 ? " With fewer than about 10, treat these as hints rather than habits." : "")));
    parts.push(el("section", {}, el("h2", {}, "Accuracy, game by game"), accuracyChart(reviews)));

    const motifs = motifTotals(reviews).slice(0, 10);
    if (motifs.length > 0) {
      const largest = motifs[0].cost;
      parts.push(el("section", {}, el("h2", {}, "What costs you the most"), el("p", { class: "muted" }, "Problems from your lessons, ranked by how much winning chance they threw away."),
        motifs.map((entry) => barRow(entry.label, entry.cost, largest, entry.count + (entry.count === 1 ? " time" : " times")))));
    }

    const phases = phaseTotals(reviews);
    const rates = Object.entries(phases).filter(([, phase]) => phase.moves > 0).map(([name, phase]) => ({ name, rate: (phase.loss / phase.moves) * 100, moves: phase.moves }));
    const largestRate = Math.max(...rates.map((entry) => entry.rate));
    parts.push(el("section", {}, el("h2", {}, "Which part of the game"), el("p", { class: "muted" }, "Average winning chance lost per move."),
      rates.map((entry) => barRow(entry.name[0].toUpperCase() + entry.name.slice(1), entry.rate, largestRate, entry.rate.toFixed(1) + "% over " + entry.moves + " moves"))));

    const grades = gradeTotals(reviews);
    const perGame = (name) => ((grades.counts[name] || 0) / reviews.length).toFixed(1);
    parts.push(el("section", {}, el("h2", {}, "Per game, on average"), el("p", {}, perGame("blunder") + " blunders, " + perGame("mistake") + " mistakes, " + perGame("miss") + " missed chances.")));
  }

  const openings = openingResults(imported.games).slice(0, 14);
  if (openings.length > 0) {
    parts.push(el("section", {}, el("h2", {}, "Results by opening"), el("p", { class: "muted" }, "From the " + imported.games.length + " games loaded, analyzed or not."),
      el("div", { class: "table-scroll" }, el("table", { class: "openings" }, el("thead", {}, el("tr", {}, ["Opening", "As", "Games", "Won", "Lost", "Drawn"].map((name) => el("th", {}, name)))),
        el("tbody", {}, openings.map((row) => el("tr", {}, [row.name, row.color === "w" ? "White" : "Black", row.games, row.wins, row.losses, row.draws].map((value) => el("td", {}, String(value))))))))));
  }
  view.replaceChildren(...parts);
  return () => controller.abort();
}
