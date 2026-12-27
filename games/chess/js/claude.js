// Calls Claude straight from the browser with the visitor's own key. The key is kept in this
// browser's localStorage and is only ever sent to api.anthropic.com.

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const KEY_NAME = "anthropic-api-key";

// Dollars per million tokens.
export const MODELS = {
  "claude-opus-5-6": { label: "Opus 5.6 (recommended)", input: 4, output: 20, cacheRead: 0.2, fallbacks: true },
  "claude-fable-5-2": { label: "Fable 5.2 (most capable)", input: 8, output: 40, cacheRead: 0.2, fallbacks: true },
  "claude-sonnet-5-6": { label: "Sonnet 5.6 (cheaper)", input: 2, output: 10, cacheRead: 0.1, fallbacks: true },
  "claude-haiku-5-5": { label: "Haiku 5.5 (cheapest)", input: 0.1, output: 0.5, cacheRead: 0.01, fallbacks: false },
};
export const DEFAULT_MODEL = "claude-opus-5-6";

export function getKey() {
  return localStorage.getItem(KEY_NAME) || "";
}

export function saveKey(key) {
  localStorage.setItem(KEY_NAME, key.trim());
}

export function forgetKey() {
  localStorage.removeItem(KEY_NAME);
}

export class ClaudeError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "ClaudeError";
    this.status = status;
  }
}

function explainError(status, message) {
  if (status === 401) return "Anthropic rejected the API key. Check it and save it again. (" + message + ")";
  if (/credit balance/i.test(message)) return "This API key's account has no credit left. (" + message + ")";
  if (status === 429) return "Claude is rate limited, or a spend limit was reached. (" + message + ")";
  if (status === 529) return "Claude is overloaded right now. Try again in a minute. (" + message + ")";
  return "Claude returned an error (" + status + "): " + message;
}

function pause(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    if (signal) {
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new DOMException("Stopped.", "AbortError"));
      }, { once: true });
    }
  });
}

function applyDelta(block, delta) {
  if (delta.type === "text_delta") block.text += delta.text;
  else if (delta.type === "thinking_delta") block.thinking += delta.thinking;
  else if (delta.type === "signature_delta") block.signature = (block.signature || "") + delta.signature;
  else if (delta.type === "input_json_delta") block.partialJson = (block.partialJson || "") + delta.partial_json;
}

function finishBlock(block) {
  if (block.partialJson === undefined) return;
  const text = block.partialJson;
  delete block.partialJson;
  if (!text) return;
  try {
    block.input = JSON.parse(text);
  } catch (error) {
    block.brokenInput = true;
  }
}

// Rebuilds one full message from the stream of server-sent events.
export async function readMessageStream(body, onEvent = () => {}) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const message = { content: [], stop_reason: null, stop_details: null, usage: {}, model: "" };
  let buffer = "";
  let finished = false;

  const handle = (event) => {
    if (event.type === "message_start") {
      message.model = event.message.model;
      Object.assign(message.usage, event.message.usage);
    } else if (event.type === "content_block_start") {
      message.content[event.index] = { ...event.content_block };
      onEvent({ type: "start", block: message.content[event.index] });
    } else if (event.type === "content_block_delta") {
      applyDelta(message.content[event.index], event.delta);
    } else if (event.type === "content_block_stop") {
      finishBlock(message.content[event.index]);
      onEvent({ type: "stop", block: message.content[event.index] });
    } else if (event.type === "message_delta") {
      if (event.delta.stop_reason) message.stop_reason = event.delta.stop_reason;
      if (event.delta.stop_details) message.stop_details = event.delta.stop_details;
      Object.assign(message.usage, event.usage);
    } else if (event.type === "message_stop") {
      finished = true;
    } else if (event.type === "error") {
      const status = event.error.type === "overloaded_error" ? 529 : 500;
      throw new ClaudeError(status, explainError(status, event.error.message));
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let end = buffer.indexOf("\n");
    while (end !== -1) {
      const line = buffer.slice(0, end).trimEnd();
      buffer = buffer.slice(end + 1);
      if (line.startsWith("data:")) handle(JSON.parse(line.slice(5)));
      end = buffer.indexOf("\n");
    }
    if (done) break;
  }
  if (!finished) throw new ClaudeError(0, "The connection to Claude dropped before the answer was complete.");
  return message;
}

function canRetry(error) {
  if (error.name === "AbortError") return false;
  if (!(error instanceof ClaudeError)) return true;
  if (error.outOfCredit) return false;
  return error.status === 0 || error.status === 408 || error.status === 429 || error.status >= 500;
}

async function requestOnce(request, signal, onEvent) {
  const headers = {
    "x-api-key": getKey(),
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
    "anthropic-dangerous-direct-browser-access": "true",
  };
  const body = { ...request, stream: true };
  if (MODELS[request.model].fallbacks) {
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  const response = await fetch(ENDPOINT, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!response.ok) {
    let message = response.statusText;
    try {
      const data = await response.json();
      message = data.error.message;
    } catch (error) {
      message = message || "no details given";
    }
    const failure = new ClaudeError(response.status, explainError(response.status, message));
    failure.outOfCredit = /credit balance|spend limit|usage limit/i.test(message);
    failure.retryAfter = Number(response.headers.get("retry-after")) || 0;
    throw failure;
  }
  return readMessageStream(response.body, onEvent);
}

export async function sendMessage(request, { signal, onEvent, onRetry = () => {} } = {}) {
  const waits = [2, 8, 20];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await requestOnce(request, signal, onEvent);
    } catch (error) {
      if (attempt >= waits.length || !canRetry(error)) {
        if (error instanceof TypeError) throw new ClaudeError(0, "Claude could not be reached. Check your connection.");
        throw error;
      }
      const seconds = Math.min(60, Math.max(waits[attempt], error.retryAfter || 0));
      onRetry(seconds, error);
      await pause(seconds * 1000, signal);
    }
  }
}

export function costOf(model, usage) {
  const price = MODELS[model];
  const input = (usage.input_tokens || 0) * price.input;
  const written = (usage.cache_creation_input_tokens || 0) * price.input * 1.25;
  const read = (usage.cache_read_input_tokens || 0) * price.cacheRead;
  const output = (usage.output_tokens || 0) * price.output;
  return (input + written + read + output) / 1000000;
}

// Sends the conversation, runs any tools Claude asks for, and repeats until Claude gives its answer.
// "messages" is added to in place and never rewritten, which keeps Claude's reasoning valid between turns.
export async function runConversation({ request, messages, runTool, maxTurns, signal, onEvent, onRetry, onUsage }) {
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const turnRequest = { ...request, messages };
    if (turn === maxTurns - 1) turnRequest.tool_choice = { type: "none" };
    const startedAt = Date.now();
    const message = await sendMessage(turnRequest, { signal, onEvent, onRetry });
    onUsage(message.usage, { seconds: (Date.now() - startedAt) / 1000, stopReason: message.stop_reason, answeredBy: message.model });

    if (message.stop_reason === "refusal") throw new ClaudeError(200, "Claude declined to answer this request.");
    if (message.stop_reason === "schema_enforcement_failed") {
      if (turn === maxTurns - 1) throw new ClaudeError(200, "Claude's answer did not come back in the right format. Try again.");
      continue;
    }
    if (message.stop_reason === "max_tokens") throw new ClaudeError(200, "Claude's answer was too long and got cut off. Try a lower thinking level.");

    messages.push({ role: "assistant", content: message.content });
    if (message.stop_reason !== "tool_use") return message;

    const results = [];
    for (const block of message.content) {
      if (block.type !== "tool_use") continue;
      let output;
      let failed = false;
      try {
        output = await runTool(block.name, block.input);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        output = "Error: " + error.message;
        failed = true;
      }
      results.push({ type: "tool_result", tool_use_id: block.id, content: typeof output === "string" ? output : JSON.stringify(output), is_error: failed });
    }
    if (turn === maxTurns - 2) {
      results.push({ type: "text", text: "That was the last tool call available. Write the final lesson now from what you know." });
    }
    messages.push({ role: "user", content: results });
  }
  throw new ClaudeError(200, "Claude kept exploring and never finished the lesson. Try again.");
}
