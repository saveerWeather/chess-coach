import { loadAllReviews, loadAllScans, putReview, removeReview, onReviewChange } from "./store.js";
import { getSetting, setSetting, onSettingChange } from "./settings.js";
import { askJarvis, finishSignIn, isSignedIn, signIn, signOut as endSession, SignedOutError } from "./jarvis.js";
import { gameRecord, gameVersion } from "./forclaude.js";
import { belongsTo } from "./trends.js";

// Keeps the owner's reviews in step between this browser and Jarvis.
// The browser's copy is what the pages read; Jarvis is how other devices and Claude get it.

export { isSignedIn, signIn };

const SENT = "chess-jarvis-sent";
const GAMES_PER_REQUEST = 20;

let status = "";
let notes = [];
let owner = "";
let syncing = null;
let syncAgain = false;

function announce(text) {
  status = text;
  window.dispatchEvent(new Event("chess-cloud-changed"));
}

export function cloudStatus() {
  return status;
}

function reportProblem(error) {
  if (!(error instanceof SignedOutError)) console.error(error);
  announce(error instanceof SignedOutError ? "You were signed out." : "Not synced: " + error.message);
}

// What was already sent from this browser: game id -> version.
function readSent() {
  return JSON.parse(localStorage.getItem(SENT) || "{}");
}

function rememberSent(changes) {
  localStorage.setItem(SENT, JSON.stringify({ ...readSent(), ...changes }));
}

export async function signOut() {
  localStorage.removeItem(SENT);
  notes = [];
  await endSession();
  announce("");
}

function reviewPath(id) {
  return "reviews/" + encodeURIComponent(id);
}

async function upload(review) {
  const { id, game, analysis, lesson, savedAt } = review;
  await askJarvis("PUT", reviewPath(id), { saved_at: savedAt, data: JSON.stringify({ id, game, analysis, lesson, savedAt }) });
}

async function syncProfile(profile) {
  const known = profile || {};
  const missing = {};
  if (known.goal) setSetting("goal", known.goal, { quiet: true });
  else if (getSetting("goal")) missing.goal = getSetting("goal");
  if (!known.username && getSetting("username")) missing.username = getSetting("username");
  if (known.username && !getSetting("username")) setSetting("username", known.username, { quiet: true });
  if (Object.keys(missing).length > 0) await askJarvis("PUT", "profile", missing);
  owner = known.username || missing.username || "";
}

async function syncReviews(saved) {
  const remote = new Map(saved.map((entry) => [entry.id, entry]));
  const local = new Map((await loadAllReviews()).map((review) => [review.id, review]));
  let changed = 0;
  for (const review of local.values()) {
    const entry = remote.get(review.id);
    if (!entry || review.savedAt > entry.savedAt) {
      await upload(review);
    } else if (entry.deleted) {
      await removeReview(review.id);
      changed += 1;
    }
  }
  for (const entry of remote.values()) {
    const review = local.get(entry.id);
    if (entry.deleted || (review && review.savedAt >= entry.savedAt)) continue;
    const full = await askJarvis("GET", reviewPath(entry.id));
    if (!full) continue;
    // A newer analysis without a lesson, such as one Claude asked for, must not replace a lesson.
    if (review && review.lesson && !full.lesson) {
      const kept = { ...review, savedAt: Date.now() };
      await putReview(kept);
      await upload(kept);
      continue;
    }
    await putReview({ ...review, ...full });
    changed += 1;
  }
  return changed;
}

// The short records for Claude. Games of other players that were looked up here stay here.
async function sendForClaude() {
  if (!owner) return;
  const reviews = (await loadAllReviews()).filter((review) => review.analysis && belongsTo(review, owner));
  const scans = (await loadAllScans()).filter((scan) => belongsTo(scan, owner));
  const games = new Map(scans.map((scan) => [scan.id, { scan }]));
  for (const review of reviews) games.set(review.id, { ...games.get(review.id), review });

  const sent = readSent();
  const waiting = Array.from(games).filter(([id, entry]) => sent[id] !== gameVersion(entry));
  for (let i = 0; i < waiting.length; i += GAMES_PER_REQUEST) {
    const batch = waiting.slice(i, i + GAMES_PER_REQUEST);
    await askJarvis("PUT", "games", { games: batch.map(([, entry]) => gameRecord(entry)) });
    rememberSent(Object.fromEntries(batch.map(([id, entry]) => [id, gameVersion(entry)])));
  }
}

async function syncOnce() {
  const there = await askJarvis("GET", "sync");
  notes = there.notes;
  await syncProfile(there.profile);
  const changed = await syncReviews(there.reviews);
  await sendForClaude();
  announce("Saved to Jarvis.");
  if (changed > 0) window.dispatchEvent(new Event("chess-reviews-synced"));
}

export function syncNow() {
  if (!isSignedIn()) return Promise.resolve();
  if (syncing) {
    syncAgain = true;
    return syncing;
  }
  announce("Syncing…");
  syncing = (async () => {
    try {
      do {
        syncAgain = false;
        await syncOnce();
      } while (syncAgain);
    } catch (error) {
      reportProblem(error);
    }
    syncing = null;
  })();
  return syncing;
}

export function ownerName() {
  return owner;
}

// Notes agreed with Claude in a conversation, for the next lesson.
export function coachingNotes() {
  if (!isSignedIn() || notes.length === 0) return "";
  return "Coaching notes agreed with the student, newest first:\n" + notes.map((note) => "- " + note.date + ": " + note.note).join("\n");
}

async function handleReviewChange(change) {
  if (change.type === "deleted") {
    await askJarvis("DELETE", reviewPath(change.id), { saved_at: Date.now() });
    rememberSent({ [change.id]: null });
  }
  await syncNow();
}

export async function startCloud() {
  onReviewChange((change) => {
    if (isSignedIn()) handleReviewChange(change).catch(reportProblem);
  });
  onSettingChange((name, value) => {
    if (isSignedIn() && name === "goal") askJarvis("PUT", "profile", { goal: value }).catch(reportProblem);
  });
  window.addEventListener("chess-scan-finished", syncNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncNow();
  });
  await finishSignIn();
  announce("");
  await syncNow();
}
