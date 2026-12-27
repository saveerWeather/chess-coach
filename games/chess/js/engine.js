import { parseInfoLine, parseBestMoveLine, toWhiteScore } from "./uci.js";

const ENGINE_FOLDER = "/games/chess/engine/";
const CACHE_NAME = "chess-engine-19.0.2";

// Sizes are of the unpacked files, for the download progress bar.
const FULL_SINGLE = { name: "Stockfish 19", script: "stockfish-19-single.js", wasm: "stockfish-19-single.wasm", bytes: 99169054 };
const LITE_SINGLE = { name: "Stockfish 19 lite", script: "stockfish-19-lite-single.js", wasm: "stockfish-19-lite-single.wasm", bytes: 1845971 };

export function isSmallDevice() {
  return window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 720;
}

export function chooseBuild(preference) {
  if (preference === "lite") return LITE_SINGLE;
  if (preference !== "full" && isSmallDevice()) return LITE_SINGLE;
  return FULL_SINGLE;
}

// Several one-thread engines each working on their own position get through a game far faster than
// one engine using the same number of threads. Half the cores are left alone so the fans stay quiet.
function engineCount(build) {
  const cores = navigator.hardwareConcurrency || 2;
  const most = build === LITE_SINGLE && isSmallDevice() ? 2 : 4;
  return Math.max(1, Math.min(most, Math.floor(cores / 2)));
}

const downloads = new Map();

function fetchWasm(build, onProgress) {
  if (!downloads.has(build)) {
    const download = downloadWasm(build, onProgress);
    downloads.set(build, download);
    download.catch(() => downloads.delete(build));
  }
  return downloads.get(build);
}

// Downloads the engine once and keeps it in the browser's cache, so later visits start straight away.
async function downloadWasm(build, onProgress) {
  const url = ENGINE_FOLDER + build.wasm;
  let cache = null;
  try {
    cache = await caches.open(CACHE_NAME);
    const saved = await cache.match(url);
    if (saved) return await saved.blob();
  } catch (error) {
    cache = null;
  }

  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not download the chess engine (" + response.status + ").");
  const reader = response.body.getReader();
  const parts = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    onProgress(Math.min(1, received / build.bytes));
  }
  const blob = new Blob(parts, { type: "application/wasm" });
  if (cache) {
    try {
      await cache.put(url, new Response(blob, { headers: { "Content-Type": "application/wasm" } }));
    } catch (error) {
      console.warn("The engine could not be saved for next time:", error.message);
    }
  }
  return blob;
}

export class Engine {
  constructor(preference) {
    this.build = chooseBuild(preference);
    this.worker = null;
    this.listener = null;
    this.queue = Promise.resolve();
    this.startPromise = null;
    this.failure = null;
    this.rejectCurrent = null;
    this.multipv = 1;
  }

  start(onProgress = () => {}) {
    if (!this.startPromise) {
      this.startPromise = this.boot(onProgress).catch((error) => {
        this.startPromise = null;
        throw error;
      });
    }
    return this.startPromise;
  }

  async boot(onProgress) {
    this.failure = null;
    const wasmUrl = URL.createObjectURL(await fetchWasm(this.build, onProgress));
    this.worker = new Worker(ENGINE_FOLDER + this.build.script + "#" + encodeURIComponent(wasmUrl));
    this.worker.onmessage = (event) => {
      const line = typeof event.data === "string" ? event.data : "";
      if (this.listener) this.listener(line);
    };
    this.worker.onerror = (event) => {
      this.fail(new Error("The chess engine crashed" + (event.message ? ": " + event.message : ".")));
    };
    await this.sendAndWait("uci", "uciok");
    this.send("setoption name Hash value " + (this.build === LITE_SINGLE ? 32 : 64));
    await this.sendAndWait("isready", "readyok");
    URL.revokeObjectURL(wasmUrl);
  }

  // After a crash the next search starts a fresh worker.
  fail(error) {
    this.failure = error;
    if (this.worker) this.worker.terminate();
    this.worker = null;
    this.startPromise = null;
    this.multipv = 1;
    if (this.rejectCurrent) this.rejectCurrent(error);
  }

  send(command) {
    this.worker.postMessage(command);
  }

  sendAndWait(command, reply) {
    return new Promise((resolve, reject) => {
      this.rejectCurrent = reject;
      this.listener = (line) => {
        if (line.startsWith(reply)) {
          this.listener = null;
          this.rejectCurrent = null;
          resolve();
        }
      };
      this.send(command);
    });
  }

  // Searches run strictly one at a time. A cancelled search still waits for its own "bestmove"
  // before the next one starts, so an answer can never be matched to the wrong position.
  search(options) {
    const run = this.queue.then(() => this.runSearch(options));
    this.queue = run.catch(() => {});
    return run;
  }

  async runSearch({ fen, movetime, depth, multipv = 1, searchmoves, signal, onInfo }) {
    if (signal && signal.aborted) return { aborted: true, lines: [] };
    await this.start();
    if (signal && signal.aborted) return { aborted: true, lines: [] };

    const sideToMove = fen.split(" ")[1];
    if (this.multipv !== multipv) {
      this.send("setoption name MultiPV value " + multipv);
      this.multipv = multipv;
    }
    await this.sendAndWait("isready", "readyok");
    // The visitor may have moved on while the engine was getting ready.
    if (signal && signal.aborted) return { aborted: true, lines: [] };

    return new Promise((resolve, reject) => {
      const lines = [];
      let stopped = false;
      const stop = () => {
        stopped = true;
        this.send("stop");
      };
      this.rejectCurrent = reject;
      this.listener = (text) => {
        const info = parseInfoLine(text);
        if (info && info.bound === null && info.pv.length > 0) {
          const line = { depth: info.depth, score: toWhiteScore(info, sideToMove), pv: info.pv };
          lines[info.multipv - 1] = line;
          if (onInfo && !stopped) onInfo(lines.filter(Boolean));
          return;
        }
        const best = parseBestMoveLine(text);
        if (best) {
          this.listener = null;
          this.rejectCurrent = null;
          if (signal) signal.removeEventListener("abort", stop);
          resolve({ aborted: stopped, bestMove: best.move, lines: lines.filter(Boolean) });
        }
      };
      if (signal) signal.addEventListener("abort", stop, { once: true });

      this.send("position fen " + fen);
      let command = "go";
      if (depth) command += " depth " + depth;
      if (movetime) command += " movetime " + movetime;
      if (searchmoves && searchmoves.length > 0) command += " searchmoves " + searchmoves.join(" ");
      this.send(command);
    });
  }
}

// Hands each search to whichever engine is free. Used exactly like a single Engine.
export class EnginePool {
  // The website's server brings its own engines. See server/chess-work.mjs.
  constructor(preference, engines) {
    this.build = chooseBuild(preference);
    this.engines = engines || Array.from({ length: engineCount(this.build) }, () => new Engine(preference));
    this.idle = this.engines.slice();
    this.waiting = [];
  }

  async start(onProgress) {
    await this.engines[0].start(onProgress);
    await Promise.all(this.engines.map((engine) => engine.start()));
  }

  fail(error) {
    for (const engine of this.engines) engine.fail(error);
  }

  // Urgent searches (the position on the board) go ahead of the ones already waiting.
  search(options) {
    return new Promise((resolve, reject) => {
      const job = { options, resolve, reject };
      if (options.urgent) this.waiting.unshift(job);
      else this.waiting.push(job);
      this.next();
    });
  }

  next() {
    while (this.idle.length > 0 && this.waiting.length > 0) {
      const engine = this.idle.pop();
      const job = this.waiting.shift();
      engine.search(job.options).then(job.resolve, job.reject).finally(() => {
        this.idle.push(engine);
        this.next();
      });
    }
  }
}
