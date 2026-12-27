import { el, dateText } from "./dom.js";
import { imported, startImport, importNextMonth, hasMoreMonths, rememberPastedGame } from "./games.js";
import { gameFromPgn } from "./game.js";
import { loadAllReviews } from "./store.js";
import { getSetting, setSetting } from "./settings.js";

const RESULT_LETTERS = { win: "W", loss: "L", draw: "D", unfinished: "–" };
const FIRST_LOAD = 20;

function gameRow(game, review) {
  let status = el("span", { class: "tag" }, "Analyze");
  if (review && review.lesson) status = el("span", { class: "tag done" }, "Lesson ready");
  else if (review) status = el("span", { class: "tag done" }, "Reviewed");
  const accuracy = review ? review.analysis.accuracy[game.myColor] + "%" : "";
  return el("a", { class: "game-row", href: "#/game/" + encodeURIComponent(game.id) },
    el("span", { class: "result " + game.result, title: game.result }, RESULT_LETTERS[game.result]),
    el("span", { class: "who" },
      el("i", { class: "side " + game.myColor, title: game.myColor === "w" ? "You were White" : "You were Black" }),
      game.opponentName, " ", el("small", {}, game.opponentRating || "")),
    el("span", { class: "opening" }, review ? review.analysis.opening.name : game.opening || ""),
    el("span", { class: "when" }, dateText(game.playedAt) + (game.timeClass ? " · " + game.timeClass : "")),
    el("span", { class: "accuracy" }, accuracy),
    status);
}

export async function showHome(view) {
  const reviews = await loadAllReviews();
  const reviewById = new Map(reviews.map((review) => [review.id, review]));
  const status = el("p", { class: "muted", role: "status" });
  const list = el("div", { class: "game-list" });
  const more = el("button", { type: "button", class: "btn plain", hidden: true }, "Load older games");

  const drawGames = () => {
    list.replaceChildren(...imported.games.map((game) => gameRow(game, reviewById.get(game.id))));
    more.hidden = !hasMoreMonths();
  };

  const loadMonths = async (enough) => {
    more.disabled = true;
    try {
      const target = imported.games.length + enough;
      while (hasMoreMonths() && imported.games.length < target) {
        status.textContent = "Loading games from chess.com…";
        await importNextMonth();
        drawGames();
      }
      status.textContent = imported.games.length === 0 ? "No standard games found for this player." : "";
    } catch (error) {
      status.textContent = error.message;
    }
    more.disabled = false;
  };
  more.addEventListener("click", () => loadMonths(1));

  const linkedName = new URLSearchParams(window.location.search).get("u");
  const nameInput = el("input", { id: "username", name: "chesscom-username", type: "text", autocapitalize: "none", autocomplete: "off", spellcheck: "false", placeholder: "chess.com username", required: true });
  nameInput.value = imported.username || linkedName || getSetting("username");
  const importGames = async () => {
    const username = nameInput.value.trim();
    if (!username) return;
    status.textContent = "Loading games from chess.com…";
    try {
      await startImport(username);
      setSetting("username", username);
      await loadMonths(FIRST_LOAD);
    } catch (error) {
      status.textContent = error.message;
    }
  };
  const nameForm = el("form", { class: "name-form", onsubmit: (event) => { event.preventDefault(); importGames(); } },
    el("label", { for: "username", class: "visually-hidden" }, "chess.com username"), nameInput, el("button", { class: "btn" }, "Get games"));

  const pgnInput = el("textarea", { rows: 6, placeholder: "Paste a PGN from Lichess or anywhere else", "aria-label": "PGN" });
  const pgnProblem = el("p", { class: "problem", role: "alert" });
  const pgnForm = el("form", { onsubmit: (event) => {
    event.preventDefault();
    try {
      const game = gameFromPgn(pgnInput.value, nameInput.value.trim());
      rememberPastedGame(game);
      window.location.hash = "/game/" + encodeURIComponent(game.id);
    } catch (error) {
      pgnProblem.textContent = error.message;
    }
  } }, pgnInput, el("button", { class: "btn" }, "Open game"), pgnProblem);

  const importedIds = new Set(imported.games.map((game) => game.id));
  const saved = reviews.filter((review) => !importedIds.has(review.id)).sort((a, b) => b.savedAt - a.savedAt);

  view.replaceChildren(
    el("h1", {}, "Chess coach"),
    el("p", { class: "lead" }, "Pick a game. Stockfish grades every move on your own computer, then Claude studies the game with it and writes you a lesson."),
    nameForm,
    el("details", { class: "paste" }, el("summary", {}, "Or paste a PGN"), pgnForm),
    status,
    list,
    more,
    saved.length > 0 ? el("section", { class: "saved" }, el("h2", {}, "Saved reviews"), el("div", { class: "game-list" }, saved.map((review) => gameRow(review.game, review)))) : "",
  );
  if (imported.games.length > 0) drawGames();
  else if (nameInput.value) importGames();
}
