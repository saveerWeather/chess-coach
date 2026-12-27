import { fetchArchives, fetchMonth } from "./chesscom.js";

// Imported games for this visit, so moving between pages does not fetch them again.
export const imported = { username: "", archives: [], nextArchive: 0, games: [] };

const pasted = new Map();

export function rememberPastedGame(game) {
  pasted.set(game.id, game);
}

export function findGame(id) {
  return pasted.get(id) || imported.games.find((game) => game.id === id) || null;
}

export async function startImport(username) {
  const archives = await fetchArchives(username);
  imported.username = username;
  imported.archives = archives;
  imported.nextArchive = 0;
  imported.games = [];
}

export function hasMoreMonths() {
  return imported.nextArchive < imported.archives.length;
}

export async function importNextMonth() {
  const url = imported.archives[imported.nextArchive];
  const games = await fetchMonth(url, imported.username);
  imported.nextArchive += 1;
  imported.games = imported.games.concat(games);
}
