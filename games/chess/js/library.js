// The chess library: opening names, opening ideas from Wikibooks, and two public-domain books.
// Everything is a static file, loaded only when it is needed.

const FOLDER = "/games/chess/library/";

let openings = null;
let openingIdeas = null;
let books = null;

async function loadJson(name) {
  const response = await fetch(FOLDER + name);
  if (!response.ok) throw new Error("Could not load the chess library (" + name + ").");
  return response.json();
}

export async function loadOpenings() {
  if (!openings) openings = await loadJson("openings.json");
}

export async function loadReadingLibrary() {
  if (!openingIdeas) openingIdeas = await loadJson("opening-ideas.json");
  if (!books) books = await loadJson("books.json");
}

// Tests hand the data in directly.
export function setLibraryData(data) {
  if (data.openings) openings = data.openings;
  if (data.openingIdeas) openingIdeas = data.openingIdeas;
  if (data.books) books = data.books;
}

// A position without its move counters, so the same position reached by another route still matches.
export function positionKey(fen) {
  return fen.split(" ").slice(0, 4).join(" ");
}

export function isBookPosition(fen) {
  return positionKey(fen) in openings;
}

export function findOpening(fens) {
  for (let i = fens.length - 1; i > 0; i -= 1) {
    const entry = openings[positionKey(fens[i])];
    if (entry) return { eco: entry[0], name: entry[1], ply: i };
  }
  return { eco: "", name: "Unusual opening", ply: 0 };
}

// Wikibooks pages are keyed by their moves, such as "e4 e5 Nf3". Returns the pages this game passed through, deepest last.
export function openingPagesFor(sanMoves) {
  const pages = [];
  for (let count = 1; count <= Math.min(sanMoves.length, 24); count += 1) {
    const key = sanMoves.slice(0, count).map((san) => san.replace(/[+#]/g, "")).join(" ");
    const text = openingIdeas.pages[key];
    if (text) pages.push({ moves: key, plies: count, text, url: openingPageUrl(key) });
  }
  return pages;
}

export function openingPageUrl(key) {
  let path = "https://en.wikibooks.org/wiki/Chess_Opening_Theory";
  const moves = key.split(" ");
  for (let i = 0; i < moves.length; i += 1) {
    const number = Math.floor(i / 2) + 1;
    path += "/" + number + (i % 2 === 0 ? "._" : "...") + moves[i];
  }
  return path;
}

const IGNORED_WORDS = new Set("a an and are as at be but by can do does for from has have how i if in into is it its my no not of on or should so than that the their them then there these this to was what when where which white black with you your".split(" "));

function wordsIn(text) {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/);
  const kept = [];
  for (const word of words) {
    if (word.length < 2 || IGNORED_WORDS.has(word)) continue;
    kept.push(word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word);
  }
  return kept;
}

// Plain keyword search over the two books: rare words count for more, and title matches count triple.
export function searchBooks(query, limit = 3) {
  const wanted = Array.from(new Set(wordsIn(query)));
  if (wanted.length === 0) return [];
  const indexed = books.sections.map((section) => {
    return { section, title: wordsIn(section.title + " " + (section.topics || []).join(" ")), body: wordsIn(section.text) };
  });
  const scored = [];
  for (const entry of indexed) {
    let score = 0;
    for (const word of wanted) {
      const containing = indexed.filter((other) => other.body.includes(word) || other.title.includes(word)).length;
      if (containing === 0) continue;
      const rarity = Math.log(1 + indexed.length / containing);
      const count = entry.body.filter((other) => other === word).length;
      const frequency = count / (count + 1.5 * (0.5 + entry.body.length / 1200));
      score += rarity * (frequency + (entry.title.includes(word) ? 3 : 0));
    }
    if (score > 0) scored.push({ score, section: entry.section });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((entry) => entry.section);
}
