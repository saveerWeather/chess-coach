import { loadOpenings } from "./library.js";
import { setUpSettings, getSetting } from "./settings.js";
import { EnginePool } from "./engine.js";
import { showHome } from "./home.js";
import { showReview } from "./review.js";
import { showTrends } from "./trendsview.js";
import { el } from "./dom.js";
import { JARVIS_URL } from "./config.js";
import { isSignedIn, startCloud, cloudStatus, ownerName, signIn, signOut } from "./cloud.js";

const view = document.getElementById("view");
let engine = null;
let leaveCurrentView = null;

function getEngine() {
  if (!engine) engine = new EnginePool(getSetting("engine"));
  return engine;
}

function refreshView() {
  window.dispatchEvent(new Event("chess-key-changed"));
}

setUpSettings({
  onEngineChange: () => {
    if (engine) engine.fail(new Error("The engine version was changed. Start the analysis again."));
    engine = null;
  },
  onKeyChange: refreshView,
});

async function showRoute() {
  if (leaveCurrentView) leaveCurrentView();
  leaveCurrentView = null;
  view.replaceChildren(el("p", { class: "muted" }, "Loading…"));
  window.scrollTo(0, 0);
  const route = window.location.hash.slice(1) || "/";
  try {
    await loadOpenings();
    if (route.startsWith("/game/")) {
      const [id, ply] = route.slice(6).split("/");
      leaveCurrentView = await showReview(view, decodeURIComponent(id), getEngine, Number(ply) || 0);
    } else if (route === "/trends") {
      leaveCurrentView = await showTrends(view, getEngine);
    } else {
      await showHome(view);
    }
  } catch (error) {
    console.error(error);
    view.replaceChildren(el("p", { class: "problem" }, "Something went wrong: " + error.message), el("p", {}, el("a", { href: "#/" }, "Back to games")));
  }
}

const account = document.getElementById("account");

function drawAccount() {
  // Someone running their own copy has no Jarvis.
  if (!JARVIS_URL) return;
  const button = (label, action) => el("button", { type: "button", class: "linklike", onclick: () => action().catch((error) => { account.textContent = error.message; }) }, label);
  const parts = isSignedIn() ? ["Signed in" + (ownerName() ? " as " + ownerName() : "") + ". ", button("Sign out", signOut)] : [button("Owner sign-in", signIn)];
  if (cloudStatus()) parts.push(" " + cloudStatus());
  account.replaceChildren(...parts);
}

window.addEventListener("chess-cloud-changed", drawAccount);
// Show reviews that arrived from another device, unless a game is open.
window.addEventListener("chess-reviews-synced", () => {
  if (!window.location.hash.startsWith("#/game/")) showRoute();
});
drawAccount();
startCloud().catch((error) => { account.textContent = error.message; });

window.addEventListener("hashchange", showRoute);
showRoute();
