import { JARVIS_URL } from "./config.js";

// Signing in to Jarvis, the owner's own data store. The passphrase is typed on Jarvis's page, never here.
// What this page gets back is a key that opens the chess data and nothing else.

const SESSION = "chess-jarvis";
const PENDING = "chess-jarvis-pending";

export class SignedOutError extends Error {}

function readSession() {
  return JSON.parse(localStorage.getItem(SESSION) || "null");
}

export function isSignedIn() {
  return readSession() !== null;
}

function randomText() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function toBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function returnAddress() {
  return window.location.origin + "/games/chess/";
}

export async function signIn() {
  const verifier = randomText();
  const state = randomText();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, hash: window.location.hash }));
  const question = new URLSearchParams({
    response_type: "code", client_id: "chess-page", redirect_uri: returnAddress(), scope: "chess", state,
    code_challenge: toBase64Url(new Uint8Array(digest)), code_challenge_method: "S256",
  });
  window.location.assign(JARVIS_URL + "/oauth/authorize?" + question);
}

async function askForTokens(fields) {
  const response = await fetch(JARVIS_URL + "/oauth/token", { method: "POST", body: new URLSearchParams(fields) });
  const answer = await response.json();
  if (!response.ok) {
    if (answer.error === "invalid_grant") throw new SignedOutError("Sign in again.");
    throw new Error("Jarvis refused the sign-in (" + (answer.error_description || response.status) + ").");
  }
  // A key that opens more than chess has no business in a web page, so never keep one.
  if (answer.scope !== "chess") throw new Error("Jarvis is not ready for the chess page yet.");
  const session = { access: answer.access_token, refresh: answer.refresh_token, expiresAt: Date.now() + answer.expires_in * 1000 };
  localStorage.setItem(SESSION, JSON.stringify(session));
  return session;
}

// Finishes a sign-in when Jarvis has just sent the owner back here. Returns whether it did.
export async function finishSignIn() {
  const answer = new URLSearchParams(window.location.search);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) || "null");
  if (!answer.has("code") || !pending) return false;
  sessionStorage.removeItem(PENDING);
  window.history.replaceState(null, "", window.location.pathname + pending.hash);
  if (answer.get("state") !== pending.state) throw new Error("That sign-in was not started here. Try again.");
  await askForTokens({ grant_type: "authorization_code", code: answer.get("code"), code_verifier: pending.verifier, redirect_uri: returnAddress() });
  return true;
}

// Each renewal key works once, so only one tab may use it.
function renew(usedAccess) {
  return navigator.locks.request("chess-jarvis-renew", async () => {
    const session = readSession();
    if (!session) throw new SignedOutError("Sign in again.");
    if (session.access !== usedAccess) return session;
    try {
      return await askForTokens({ grant_type: "refresh_token", refresh_token: session.refresh });
    } catch (error) {
      if (error instanceof SignedOutError) localStorage.removeItem(SESSION);
      throw error;
    }
  });
}

export async function askJarvis(method, path, body) {
  let session = readSession();
  if (!session) throw new SignedOutError("Sign in again.");
  if (session.expiresAt < Date.now() + 60000) session = await renew(session.access);
  const send = () => fetch(JARVIS_URL + "/chess/" + path, {
    method,
    headers: { Authorization: "Bearer " + session.access, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let response = await send();
  if (response.status === 401) {
    session = await renew(session.access);
    response = await send();
  }
  if (response.status === 404 && method === "GET") return null;
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error || "Jarvis answered with an error (" + response.status + ").");
  return answer;
}

export async function signOut() {
  const session = readSession();
  localStorage.removeItem(SESSION);
  if (!session) return;
  for (const token of [session.access, session.refresh]) {
    await fetch(JARVIS_URL + "/oauth/revoke", { method: "POST", body: new URLSearchParams({ token }) }).catch(() => {});
  }
}
