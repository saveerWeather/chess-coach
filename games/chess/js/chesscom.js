// chess.com's public API: https://www.chess.com/news/view/published-data-api
// Browsers are refused there, so our own server passes these requests on under a plain client name,
// which it accepts. See /games/chess/api/chesscom/ in the Caddyfile.
const API = "/games/chess/api/chesscom/";

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

// The API sometimes fails for valid players, so retry before giving up, and always say what went wrong.
async function getJson(url) {
  const delays = [0, 1000, 3000, 7000];
  let lastProblem = "";
  for (const delay of delays) {
    await wait(delay);
    let response;
    try {
      response = await fetch(url);
    } catch (error) {
      lastProblem = "The games could not be loaded. Check your connection.";
      continue;
    }
    if (response.status === 404) throw new Error("chess.com has no player with that username.");
    if (response.status === 410) throw new Error("chess.com says this data is no longer available.");
    if (response.status === 403) throw new Error("chess.com refused the request. Try again later, or paste the game's PGN below.");
    if (response.status === 429) {
      lastProblem = "chess.com is limiting requests right now. Wait a minute and try again.";
      continue;
    }
    if (!response.ok) {
      lastProblem = "chess.com returned an error (" + response.status + ").";
      continue;
    }
    const data = await response.json();
    if (data.code === 0 && data.message) {
      lastProblem = "chess.com said: " + data.message;
      continue;
    }
    return data;
  }
  throw new Error(lastProblem);
}

function readableOpening(ecoUrl) {
  if (!ecoUrl) return "";
  const slug = ecoUrl.split("/openings/")[1] || "";
  const nameOnly = slug.split(/-\d+\.|\.\.\./)[0];
  return decodeURIComponent(nameOnly).replace(/-/g, " ").trim();
}

function toGame(raw, username) {
  const playedWhite = raw.white.username.toLowerCase() === username.toLowerCase();
  const me = playedWhite ? raw.white : raw.black;
  const opponent = playedWhite ? raw.black : raw.white;
  let result = "draw";
  if (me.result === "win") result = "win";
  else if (opponent.result === "win") result = "loss";
  return {
    id: "chesscom:" + (raw.uuid || raw.url),
    source: "chess.com",
    url: raw.url,
    pgn: raw.pgn,
    playedAt: raw.end_time * 1000,
    timeClass: raw.time_class,
    timeControl: raw.time_control,
    rated: raw.rated,
    myColor: playedWhite ? "w" : "b",
    myName: me.username,
    myRating: me.rating,
    opponentName: opponent.username,
    opponentRating: opponent.rating,
    result,
    howItEnded: result === "win" ? opponent.result : me.result,
    opening: readableOpening(raw.eco),
  };
}

export async function fetchArchives(username) {
  const data = await getJson(API + encodeURIComponent(username.toLowerCase()) + "/games/archives");
  return data.archives.slice().reverse();
}

// archiveUrl looks like https://api.chess.com/pub/player/name/games/2026/12
export async function fetchMonth(archiveUrl, username) {
  const data = await getJson(API + archiveUrl.split("/pub/player/")[1]);
  const games = [];
  for (const raw of data.games) {
    if (raw.rules !== "chess" || !raw.pgn) continue;
    games.push(toGame(raw, username));
  }
  return games.reverse();
}
