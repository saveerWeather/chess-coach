import { DEFAULT_MODEL, getKey, saveKey, forgetKey } from "./claude.js";
import { isSmallDevice } from "./engine.js";

const PREFIX = "chess-";

export function getSetting(name) {
  const saved = localStorage.getItem(PREFIX + name);
  if (saved !== null) return saved;
  if (name === "model") return DEFAULT_MODEL;
  if (name === "effort") return "high";
  if (name === "level") return "deep";
  if (name === "engine") return "auto";
  return "";
}

const listeners = [];

export function onSettingChange(listener) {
  listeners.push(listener);
}

export function setSetting(name, value, { quiet = false } = {}) {
  localStorage.setItem(PREFIX + name, value);
  if (quiet) return;
  for (const listener of listeners) listener(name, value);
}

function connectSelect(id, name, onChange) {
  const select = document.getElementById(id);
  select.value = getSetting(name);
  select.addEventListener("change", () => {
    setSetting(name, select.value);
    if (onChange) onChange();
  });
}

export function openSettings() {
  document.getElementById("set-goal").value = getSetting("goal");
  document.getElementById("settings").showModal();
}

export function setUpSettings({ onEngineChange, onKeyChange }) {
  connectSelect("set-engine", "engine", onEngineChange);

  const goal = document.getElementById("set-goal");
  goal.value = getSetting("goal");
  goal.addEventListener("change", () => setSetting("goal", goal.value.trim()));

  const input = document.getElementById("anthropic-key");
  const status = document.getElementById("key-status");
  const showStatus = () => {
    status.textContent = getKey() ? "A key is saved." : "No key saved.";
  };
  input.value = getKey();
  showStatus();
  document.getElementById("key-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if (!input.value.trim()) return;
    saveKey(input.value);
    showStatus();
    onKeyChange();
  });
  document.getElementById("forget-key").addEventListener("click", () => {
    forgetKey();
    input.value = "";
    showStatus();
    onKeyChange();
  });
  document.getElementById("open-settings").addEventListener("click", openSettings);
}
