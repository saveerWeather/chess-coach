import { el, svg, externalLink, dateText } from "./dom.js";
import { Board } from "./board.js";
import { parseGame, moveLabel, playMoves } from "./game.js";
import { GRADES } from "./classify.js";
import { scoreToBarFraction, formatScore } from "./uci.js";
import { winChance } from "./classify.js";
import { evaluatePosition, estimateSeconds, DEPTH_LEVELS } from "./analyze.js";
import { moveInWords } from "./facts.js";
import { Marks } from "./marks.js";
import { MOTIFS, PRACTICE_THEMES } from "./lesson.js";
import { MODELS, getKey } from "./claude.js";
import { openSettings, getSetting, setSetting } from "./settings.js";
import { findGame } from "./games.js";
import { loadReview, deleteReview, loadScan } from "./store.js";
import { startJob, stopJob, currentJob, watchJobs } from "./jobs.js";

const KIND_LABELS = { mistake: "Mistake", missed_chance: "Missed chance", good_move: "Well played", turning_point: "Turning point" };
const LIVE_SEARCH_MS = 6000;

const EFFORTS = { low: "Low", medium: "Medium", high: "High", xhigh: "Very high", max: "Maximum" };

export async function showReview(view, id, getEngine, startPly) {
  const saved = await loadReview(id);
  const scan = saved || findGame(id) ? null : await loadScan(id);
  const game = saved ? saved.game : findGame(id) || (scan && scan.game);
  if (!game) {
    view.replaceChildren(el("h1", {}, "Game not loaded"), el("p", {}, "This game isn't saved in this browser yet. ", el("a", { href: "#/" }, "Find it in your games"), "."));
    return null;
  }
  const page = new ReviewPage(view, game, saved, getEngine);
  if (startPly > 0) page.goTo(startPly);
  return () => page.leave();
}

function describeLogEntry(entry) {
  const seconds = entry.seconds === undefined ? "" : " in " + Math.round(entry.seconds) + "s";
  if (entry.kind === "engine") return entry.engine + " graded " + entry.positions + " positions" + seconds + " (" + DEPTH_LEVELS[entry.level].label + ", " + entry.engines + " at once)";
  if (entry.kind === "claude") {
    const usage = entry.usage;
    const read = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cache_read_input_tokens || 0);
    return "Claude read " + read.toLocaleString() + " tokens and wrote " + (usage.output_tokens || 0).toLocaleString() + ", thinking included," + seconds;
  }
  if (entry.kind === "tool") return entry.name.replace(/_/g, " ") + seconds + (entry.engineSeconds ? ", " + Math.round(entry.engineSeconds) + "s of engine time" : "") + (entry.error ? ". " + entry.error : "");
  if (entry.kind === "check") return entry.problems.length === 0 ? "Every move in the lesson checked out" : "Checker found: " + entry.problems.join("; ");
  if (entry.kind === "done") return "Finished. " + MODELS[entry.model].label + ", " + EFFORTS[entry.effort] + " thinking, $" + entry.cost.toFixed(2) + seconds;
  return entry.text || entry.kind;
}

class ReviewPage {
  constructor(view, game, saved, getEngine) {
    this.view = view;
    this.game = game;
    this.getEngine = getEngine;
    this.parsed = parseGame(game.pgn);
    this.analysis = saved ? saved.analysis : null;
    this.lesson = saved ? saved.lesson : null;
    this.logs = saved && saved.logs ? saved.logs : [];
    this.evaluations = this.analysis ? this.analysis.evaluations.slice() : [];
    this.position = 0;
    this.variation = null;
    this.marks = null;
    this.bestArrow = [];
    this.liveResults = new Map();
    this.liveController = null;
    this.problem = "";
    this.closed = false;

    this.build();
    this.stopWatching = watchJobs((change) => this.onJobChange(change));
    this.onKey = (event) => this.handleKey(event);
    this.onKeyChanged = () => this.drawJob();
    document.addEventListener("keydown", this.onKey);
    window.addEventListener("chess-key-changed", this.onKeyChanged);
    this.drawAll();
  }

  leave() {
    this.closed = true;
    this.stopWatching();
    if (this.liveController) this.liveController.abort();
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener("chess-key-changed", this.onKeyChanged);
    this.board.destroy();
  }

  build() {
    const game = this.game;
    const mine = game.myName + (game.myRating ? " (" + game.myRating + ")" : "");
    const theirs = game.opponentName + (game.opponentRating ? " (" + game.opponentRating + ")" : "");
    this.whiteName = game.myColor === "w" ? mine : theirs;
    this.blackName = game.myColor === "w" ? theirs : mine;

    this.barFill = el("div", { class: "bar-fill" });
    this.barText = el("span", { class: "bar-text" });
    this.bar = el("div", { class: "eval-bar", role: "img" }, this.barFill, this.barText);
    this.boardBox = el("div", { class: "board-box" });
    this.topName = el("p", { class: "player" });
    this.bottomName = el("p", { class: "player" });
    this.graph = el("div", { class: "graph" });
    this.engineLines = el("div", { class: "engine-lines" });
    this.job = el("section", { class: "job", "aria-live": "polite" });
    this.coach = el("section", { class: "coach", "aria-live": "polite" });
    this.moveList = el("ol", { class: "moves" });
    this.summary = el("section", { class: "summary" });

    const button = (label, title, action) => el("button", { type: "button", class: "step", title, "aria-label": title, onclick: action }, label);
    const controls = el("div", { class: "controls" },
      button("⏮", "Start", () => this.goTo(0)),
      button("◀", "Back one move (left arrow)", () => this.step(-1)),
      button("▶", "Forward one move (right arrow)", () => this.step(1)),
      button("⏭", "End", () => this.goTo(this.parsed.plies.length)),
      button("⇅", "Flip the board (F)", () => this.flip()),
      this.nextMoment = el("button", { type: "button", class: "btn next-moment", onclick: () => this.goToNextMoment() }, "Next key moment"));

    this.view.replaceChildren(
      el("div", { class: "game-title" },
        el("h1", {}, "vs " + game.opponentName),
        el("p", { class: "muted" }, [game.result === "win" ? "Won" : game.result === "loss" ? "Lost" : game.result === "draw" ? "Drawn" : "", dateText(game.playedAt), game.timeClass, this.analysis ? this.analysis.opening.name : game.opening].filter(Boolean).join(" · "),
          /^https:/.test(game.url) ? [" · ", externalLink(game.url, "original game")] : null)),
      el("div", { class: "review" },
        el("div", { class: "left" },
          this.topName,
          el("div", { class: "board-row" }, this.bar, this.boardBox),
          this.bottomName, controls, this.graph, this.engineLines),
        el("div", { class: "right" }, this.job, this.coach, this.moveList)),
      this.summary);

    this.board = new Board(this.boardBox, { orientation: game.myColor, onMove: (uci) => this.tryMove(uci) });
    this.addWheelStepping();
  }

  // Scrolling over the board steps through the game, one move per notch.
  addWheelStepping() {
    if (!window.matchMedia("(pointer: fine)").matches) return;
    let travelled = 0;
    let lastTime = 0;
    this.boardBox.addEventListener("wheel", (event) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      if (event.timeStamp - lastTime > 250) travelled = 0;
      lastTime = event.timeStamp;
      travelled += event.deltaY;
      if (Math.abs(travelled) < 40) return;
      this.step(travelled > 0 ? 1 : -1);
      travelled = 0;
    }, { passive: false });
  }

  handleKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || document.querySelector("dialog[open]")) return;
    if (event.key === "ArrowLeft") this.step(-1);
    else if (event.key === "ArrowRight") this.step(1);
    else if (event.key === "ArrowUp") this.step(-5);
    else if (event.key === "ArrowDown") this.step(5);
    else if (event.key === "f" || event.key === "F") this.flip();
    else if (event.key === "Escape" && this.variation) this.leaveVariation();
    else return;
    event.preventDefault();
  }

  async flip() {
    await this.board.flip();
    this.drawPosition(false);
  }

  // ---- Moving around ----

  goTo(position) {
    this.variation = null;
    this.position = Math.max(0, Math.min(this.parsed.plies.length, position));
    this.drawPosition(true);
  }

  step(amount) {
    if (!this.variation) {
      this.goTo(this.position + amount);
      return;
    }
    const next = this.variation.at + amount;
    if (next < 0) {
      this.leaveVariation();
      return;
    }
    this.variation.at = Math.min(this.variation.moves.length, next);
    this.drawPosition(true);
  }

  leaveVariation() {
    const back = this.variation.returnTo;
    this.goTo(back);
  }

  goToNextMoment() {
    const start = this.variation ? this.variation.returnTo : this.position;
    const plies = this.keyPlies();
    const next = plies.find((ply) => ply > start) || plies[0];
    if (next) this.goTo(next);
  }

  keyPlies() {
    if (this.lesson && this.lesson.moments.length > 0) return this.lesson.moments.map((moment) => moment.ply);
    if (!this.analysis) return [];
    return this.analysis.moves.filter((move) => move.color === this.game.myColor && move.loss > 0.1).map((move) => move.index);
  }

  currentFen() {
    if (!this.variation) return this.parsed.fens[this.position];
    if (this.variation.at === 0) return this.variation.startFen;
    return this.variation.moves[this.variation.at - 1].fen;
  }

  // Shows a line of moves on the board, starting from a position in the game.
  showLine(startPosition, moves, title, captions = []) {
    const played = playMoves(this.parsed.fens[startPosition], moves);
    this.variation = { startFen: this.parsed.fens[startPosition], startPosition, returnTo: this.position, moves: played.played, at: Math.min(1, played.played.length), title, captions };
    this.drawPosition(true);
  }

  tryMove(uci) {
    const fen = this.currentFen();
    const played = playMoves(fen, [uci]);
    if (!played.ok) {
      this.drawPosition(false);
      return;
    }
    if (!this.variation) {
      const next = this.parsed.plies[this.position];
      if (next && next.uci === uci) {
        this.goTo(this.position + 1);
        return;
      }
      this.variation = { startFen: fen, startPosition: this.position, returnTo: this.position, moves: [], at: 0, title: "Your idea", captions: [] };
    }
    // Trying something else leaves the coach's line, so its captions stop fitting from here on.
    if (this.variation.at < this.variation.moves.length || this.variation.captions.length > 0) {
      this.variation.captions = this.variation.captions.slice(0, this.variation.at);
    }
    this.variation.moves = this.variation.moves.slice(0, this.variation.at).concat(played.played);
    this.variation.at = this.variation.moves.length;
    this.drawPosition(false);
  }

  // ---- Drawing ----

  drawAll() {
    this.drawJob();
    this.drawMoveList();
    this.drawGraph();
    this.drawSummary();
    this.drawPosition(false);
  }

  drawPosition(animate) {
    const fen = this.currentFen();
    let lastMove = null;
    let grade = null;
    if (this.variation) {
      if (this.variation.at > 0) lastMove = this.variation.moves[this.variation.at - 1].uci;
    } else if (this.position > 0) {
      lastMove = this.parsed.plies[this.position - 1].uci;
      if (this.analysis) grade = this.analysis.moves[this.position - 1].grade;
    }
    this.board.show({ fen, lastMove, grade, animate });
    const whiteBelow = this.board.whiteAtBottom();
    this.topName.textContent = whiteBelow ? this.blackName : this.whiteName;
    this.bottomName.textContent = whiteBelow ? this.whiteName : this.blackName;
    this.bar.classList.toggle("flipped", !whiteBelow);
    this.nextMoment.hidden = this.keyPlies().length === 0;
    this.markCurrentMove();
    this.bestArrow = [];
    this.drawCoach();
    this.drawArrows();
    this.updateEvaluation(fen);
  }

  updateEvaluation(fen) {
    if (this.liveController) this.liveController.abort();
    this.liveController = null;
    const known = this.variation ? null : this.evaluations[this.position];
    const evaluation = known || this.liveResults.get(fen);
    if (evaluation) {
      this.showEvaluation(evaluation, fen);
      return;
    }
    this.engineLines.replaceChildren(el("p", { class: "muted" }, currentJob() ? "The engine is busy with the analysis." : "Stockfish is thinking…"));
    this.bestArrow = [];
    this.drawArrows();
    this.searchLive(fen);
  }

  async searchLive(fen) {
    const controller = new AbortController();
    this.liveController = controller;
    const isCurrent = () => !this.closed && !controller.signal.aborted;
    try {
      const engine = this.getEngine();
      await engine.start((fraction) => {
        if (isCurrent()) this.engineLines.replaceChildren(el("p", { class: "muted" }, "Downloading the engine, first time only (" + Math.round(fraction * 100) + "%)"));
      });
      if (!isCurrent()) return;
      let lastDraw = 0;
      const evaluation = await evaluatePosition(engine, fen, LIVE_SEARCH_MS, {
        urgent: true,
        signal: controller.signal,
        onInfo: (lines) => {
          if (!isCurrent() || performance.now() - lastDraw < 60) return;
          lastDraw = performance.now();
          const readable = lines.map((line) => ({ ...line, san: null }));
          this.showEvaluation({ score: lines[0].score, lines: readable, depth: lines[0].depth }, fen);
        },
      });
      this.liveResults.set(fen, evaluation);
      if (isCurrent()) this.showEvaluation(evaluation, fen);
    } catch (error) {
      if (error.name === "AbortError" || !isCurrent()) return;
      this.engineLines.replaceChildren(el("p", { class: "problem" }, error.message));
    }
  }

  showEvaluation(evaluation, fen) {
    const fraction = scoreToBarFraction(evaluation.score);
    this.bar.style.setProperty("--white", (fraction * 100).toFixed(1) + "%");
    this.barText.textContent = formatScore(evaluation.score);
    this.barText.classList.toggle("on-white", fraction >= 0.5);
    this.bar.setAttribute("aria-label", "Evaluation " + formatScore(evaluation.score));
    this.bestArrow = evaluation.lines.length > 0 ? [{ uci: evaluation.lines[0].pv[0], kind: "best" }] : [];
    this.drawArrows();
    const rows = evaluation.lines.slice(0, 3).map((line) => {
      const moves = line.san || playMoves(fen, line.pv.slice(0, 8)).played.map((move) => move.san);
      return el("p", { class: "engine-line" }, el("b", {}, formatScore(line.score)), " " + moves.slice(0, 8).join(" "));
    });
    if (evaluation.depth) rows.push(el("p", { class: "muted small" }, "Best moves from here · depth " + evaluation.depth));
    this.engineLines.replaceChildren(...rows);
  }

  // The coach's colored ideas when there are some, otherwise the engine's best move in green.
  drawArrows(only) {
    if (this.marks && this.marks.list.length > 0) {
      this.board.showMarks(only ? [only] : this.marks.list);
    } else {
      this.board.showMarks([]);
      this.board.showArrows(this.bestArrow);
    }
  }

  drawMoveList() {
    const momentPlies = new Set(this.lesson ? this.lesson.moments.map((moment) => moment.ply) : []);
    const rows = [];
    for (let i = 0; i < this.parsed.plies.length; i += 2) {
      const cells = [el("span", { class: "move-number" }, String(i / 2 + 1))];
      for (const ply of [this.parsed.plies[i], this.parsed.plies[i + 1]]) {
        if (!ply) continue;
        const grade = this.analysis ? GRADES[this.analysis.moves[ply.index - 1].grade] : null;
        cells.push(el("button", { type: "button", class: "move" + (momentPlies.has(ply.index) ? " has-lesson" : ""), "data-ply": ply.index, title: grade ? grade.label : null, onclick: () => this.goTo(ply.index) },
          ply.san, grade ? el("i", { class: "symbol", style: "color:" + grade.color }, grade.symbol) : null));
      }
      rows.push(el("li", {}, cells));
    }
    this.moveList.replaceChildren(...rows);
  }

  markCurrentMove() {
    for (const button of this.moveList.querySelectorAll(".current")) button.classList.remove("current");
    const button = this.moveList.querySelector('[data-ply="' + this.position + '"]');
    if (button) {
      button.classList.add("current");
      const top = button.offsetTop - this.moveList.offsetTop;
      if (top < this.moveList.scrollTop || top > this.moveList.scrollTop + this.moveList.clientHeight - 40) this.moveList.scrollTop = top - this.moveList.clientHeight / 2;
    }
    const cursor = this.graph.querySelector(".cursor");
    if (cursor) {
      const x = (this.position / Math.max(1, this.parsed.plies.length)) * 1000;
      cursor.setAttribute("x1", x);
      cursor.setAttribute("x2", x);
    }
  }

  drawGraph() {
    if (this.evaluations.filter(Boolean).length < 2) {
      this.graph.replaceChildren();
      return;
    }
    const last = Math.max(1, this.parsed.plies.length);
    const points = [];
    this.evaluations.forEach((evaluation, index) => {
      if (evaluation) points.push(((index / last) * 1000).toFixed(1) + "," + ((1 - winChance(evaluation.score)) * 200).toFixed(1));
    });
    const endX = points[points.length - 1].split(",")[0];
    const picture = svg("svg", { viewBox: "0 0 1000 200", preserveAspectRatio: "none", role: "img", "aria-label": "White's winning chances through the game" },
      svg("polygon", { points: "0,200 " + points.join(" ") + " " + endX + ",200", class: "area" }),
      svg("line", { x1: 0, x2: 1000, y1: 100, y2: 100, class: "middle" }),
      svg("line", { x1: 0, x2: 0, y1: 0, y2: 200, class: "cursor" }));
    picture.addEventListener("click", (event) => {
      const box = picture.getBoundingClientRect();
      this.goTo(Math.round(((event.clientX - box.left) / box.width) * last));
    });
    const dots = [];
    if (this.analysis) {
      for (const move of this.analysis.moves) {
        if (!["blunder", "mistake", "miss", "brilliant", "great"].includes(move.grade)) continue;
        const y = (1 - winChance(this.evaluations[move.index].score)) * 100;
        dots.push(el("button", { type: "button", class: "dot", title: moveLabel(move) + ": " + GRADES[move.grade].label, "aria-label": moveLabel(move) + ", " + GRADES[move.grade].label, style: "left:" + (move.index / last) * 100 + "%;top:" + y + "%;background:" + GRADES[move.grade].color, onclick: () => this.goTo(move.index) }));
      }
    }
    this.graph.replaceChildren(picture, ...dots);
  }

  // The card beside the board: what the coach says about the move on the board.
  drawCoach() {
    this.marks = null;
    if (this.variation) {
      const moves = this.variation.moves.map((move, index) => el("button", { type: "button", class: "chip" + (index + 1 === this.variation.at ? " current" : ""), onclick: () => { this.variation.at = index + 1; this.drawPosition(true); } }, move.san));
      this.coach.replaceChildren(
        el("h2", {}, this.variation.title),
        this.describeStep(),
        el("p", { class: "chips" }, moves),
        el("p", { class: "muted" }, "Step through with the arrows, or move the pieces to try your own ideas."),
        el("button", { type: "button", class: "btn", onclick: () => this.leaveVariation() }, "Back to the game"));
      return;
    }
    if (this.position === 0) {
      this.drawCoachIntro();
      return;
    }
    const ply = this.parsed.plies[this.position - 1];
    if (!this.analysis) {
      this.coach.replaceChildren(el("h2", {}, moveLabel(ply)));
      return;
    }
    const move = this.analysis.moves[this.position - 1];
    const grade = GRADES[move.grade];
    const moment = this.lesson ? this.lesson.moments.find((item) => item.ply === move.index) : null;
    const note = this.lesson ? this.lesson.move_notes.find((item) => item.ply === move.index) : null;
    const marks = new Marks([{ fen: move.fenBefore, position: move.index - 1 }, { fen: move.fenAfter, position: move.index }]);
    this.marks = marks;
    const say = (text) => marks.render(text, {
      onPoint: (mark) => { if (this.marks === marks) this.drawArrows(mark); },
      onPlay: (mark) => this.showLine(mark.position, [mark.san], moment ? moment.title : "This idea"),
    });
    const parts = [el("h2", {}, moveLabel(move), " ", el("span", { class: "grade", style: "background:" + grade.color }, grade.label))];

    if (moment) {
      // The better move comes first, so it is always the red one.
      if (moment.better_move) marks.addNotation(moment.better_move);
      for (const highlight of moment.highlights || []) marks.addPhrase(highlight.phrase, highlight.move);
      parts.push(el("p", { class: "kicker" }, KIND_LABELS[moment.kind] + " · " + MOTIFS[moment.motif]), el("h3", {}, moment.title));
      if (moment.what_you_may_have_thought) parts.push(el("p", { class: "thought" }, say(moment.what_you_may_have_thought)));
      parts.push(el("p", {}, say(moment.explanation)));
      if (moment.better_move) parts.push(el("p", {}, el("b", {}, "Instead: "), say(moment.better_idea || "You could " + moveInWords(move.fenBefore, moment.better_move) + "."), " ", say(moment.better_move)));
      parts.push(el("p", { class: "remember" }, moment.remember));
      const line = moment.line.length > 0 ? moment.line : moment.better_move ? [moment.better_move] : [];
      if (line.length > 0) parts.push(el("button", { type: "button", class: "btn", onclick: () => this.showLine(move.index - 1, line, moment.title, moment.line_notes || []) }, "Show me on the board"));
    } else {
      if (note) parts.push(el("p", {}, say(note.note)));
      const isBad = move.loss > 0.05;
      if (isBad) {
        const facts = move.facts.filter((fact) => !fact.startsWith("captures"));
        if (!note && facts.length > 0) parts.push(el("p", {}, "This move " + facts.join(", and ") + "."));
        parts.push(el("p", {}, "Stronger was to " + moveInWords(move.fenBefore, move.bestSan, move.color === this.game.myColor ? "your" : "their") + ". ", say(move.bestSan)),
          el("button", { type: "button", class: "btn plain", onclick: () => this.showLine(move.index - 1, this.analysis.evaluations[move.index - 1].lines[0].san.slice(0, 7), "Engine's choice") }, "Show the better line"));
      } else if (!note && move.bestSan !== move.san && move.grade !== "book") {
        parts.push(el("p", { class: "muted" }, "The engine slightly preferred to " + moveInWords(move.fenBefore, move.bestSan, move.color === this.game.myColor ? "your" : "their") + "."));
      }
    }
    if (move.spent !== null && move.color === this.game.myColor) parts.push(el("p", { class: "muted small" }, "You spent " + Math.round(move.spent) + " seconds on this move."));
    this.coach.replaceChildren(...parts);
  }

  // What the move on the board does, in words.
  describeStep() {
    const { moves, at, startFen, captions } = this.variation;
    if (at === 0) return el("p", {}, "The position before the move.");
    const before = at === 1 ? startFen : moves[at - 2].fen;
    const isMine = before.split(" ")[1] === this.game.myColor;
    const words = (isMine ? "You " : "They ") + moveInWords(before, moves[at - 1].san, isMine ? "your" : "their") + ".";
    return el("div", { class: "step-words" }, el("p", { class: captions[at - 1] ? "muted" : "" }, words), captions[at - 1] ? el("p", {}, captions[at - 1]) : null);
  }

  drawCoachIntro() {
    if (this.lesson) {
      this.coach.replaceChildren(el("p", { class: "kicker" }, "Your lesson"), el("h2", {}, this.lesson.headline), el("p", {}, this.lesson.story),
        el("p", { class: "muted" }, "Step through with the arrow keys or by scrolling over the board. A dot in the move list means there is a lesson on that move."));
    } else if (this.analysis) {
      this.coach.replaceChildren(el("h2", {}, "Every move is graded"), el("p", { class: "muted" }, "Step through with the arrow keys or by scrolling over the board."));
    } else if (currentJob() && currentJob().id === this.game.id) {
      this.coach.replaceChildren(el("h2", {}, "Working on it"), el("p", { class: "muted" }, "You can step through the game meanwhile, or look at your other games. Keep this tab open."));
    } else {
      this.coach.replaceChildren(el("h2", {}, "Ready when you are"), el("p", { class: "muted" }, "Step through the game with the arrow keys, or press Analyze for grades and a lesson."));
    }
  }

  drawSummary() {
    const parts = [];
    if (this.lesson) {
      const lesson = this.lesson;
      const list = (items) => el("ul", {}, items.map((item) => el("li", {}, item)));
      parts.push(el("div", { class: "columns" },
        el("div", {}, el("h2", {}, "The opening"), el("p", {}, lesson.opening.what_happened), el("p", {}, lesson.opening.plan_to_remember),
          lesson.openingPages.length > 0 ? el("p", {}, externalLink(lesson.openingPages[lesson.openingPages.length - 1].url, "Read about this opening")) : null),
        el("div", {}, el("h2", {}, "What you did well"), list(lesson.did_well), el("h2", {}, "What to work on"), list(lesson.work_on)),
        el("div", {}, el("h2", {}, "Practice"), el("ul", {}, lesson.practice.map((item) => el("li", {}, externalLink("https://lichess.org/training/" + item.theme, PRACTICE_THEMES[item.theme] + " puzzles"), ": " + item.why))),
          el("h2", {}, "Next game"), el("p", {}, lesson.next_game_focus))));
    }
    if (this.analysis) {
      const rows = Object.entries(GRADES).filter(([name]) => this.analysis.counts.w[name] + this.analysis.counts.b[name] > 0).map(([name, grade]) => el("tr", {},
        el("td", {}, String(this.analysis.counts.w[name])), el("th", { scope: "row" }, el("i", { class: "symbol", style: "color:" + grade.color }, grade.symbol), " " + grade.label), el("td", {}, String(this.analysis.counts.b[name]))));
      parts.push(el("table", { class: "grades" }, el("thead", {}, el("tr", {}, el("th", {}, this.whiteName), el("th", {}, ""), el("th", {}, this.blackName))),
        el("tbody", {}, el("tr", { class: "accuracy" }, el("td", {}, this.analysis.accuracy.w + "%"), el("th", { scope: "row" }, "Accuracy (our estimate)"), el("td", {}, this.analysis.accuracy.b + "%")), rows)));
      let details = this.analysis.engine + ", analyzed " + dateText(this.analysis.analyzedAt) + ".";
      if (this.lesson) {
        details += " Lesson by " + MODELS[this.lesson.model].label.replace(/ \(.*/, "") + ", which checked the engine " + this.lesson.toolCalls + " times. Estimated API cost: $" + this.lesson.cost.toFixed(2) + ".";
        if (this.lesson.removed) details += " " + this.lesson.removed + " comments were left out because the engine could not confirm them.";
      }
      parts.push(el("p", { class: "muted small" }, details, " ", el("button", { type: "button", class: "linklike", onclick: () => this.remove() }, "Delete this review")));
    }
    if (this.logs.length > 0) parts.push(this.drawLogs());
    this.summary.replaceChildren(...parts);
  }

  drawLogs() {
    const button = el("button", { type: "button", class: "btn plain", onclick: () => {
      const text = JSON.stringify({ game: this.game.id, url: this.game.url, logs: this.logs }, null, 1);
      navigator.clipboard.writeText(text).then(() => { button.textContent = "Copied"; }, () => { button.textContent = "Could not copy"; });
    } }, "Copy the full log");
    return el("details", { class: "run-log" }, el("summary", {}, "What happened during this review"),
      this.logs.map((log) => el("div", {}, el("h3", {}, new Date(log.startedAt).toLocaleString()),
        el("table", { class: "openings" }, el("tbody", {}, log.entries.filter((entry) => entry.kind !== "thinking").map((entry) => el("tr", {},
          el("td", {}, entry.at + "s"), el("td", {}, describeLogEntry(entry)), el("td", {}, entry.cost !== undefined && entry.kind === "claude" ? "$" + entry.cost.toFixed(3) : ""))))))),
      button);
  }

  async remove() {
    if (currentJob() && currentJob().id === this.game.id) stopJob();
    await deleteReview(this.game.id);
    window.location.hash = "/";
  }

  // ---- Analysis and lesson progress ----

  drawJob() {
    const job = currentJob();
    const parts = [];
    if (job && job.id === this.game.id) {
      const bar = el("progress", { max: 1 });
      if (job.fraction !== null) bar.value = job.fraction;
      const log = job.log.slice(-60).reverse();
      const isOpen = Boolean(this.job.querySelector("details[open]"));
      parts.push(el("p", {}, el("b", {}, job.text)), bar,
        log.length > 0 ? el("details", { open: isOpen }, el("summary", {}, "What Claude is doing"), el("ol", { class: "log" }, log.map((entry) => el("li", {}, entry.text, entry.detail ? el("p", {}, entry.detail) : null)))) : null,
        el("button", { type: "button", class: "btn plain", onclick: () => stopJob() }, "Stop"));
    } else {
      if (this.problem) parts.push(el("p", { class: "problem", role: "alert" }, this.problem));
      if (job) parts.push(el("p", { class: "muted" }, "Another game is being analyzed. ", el("a", { href: "#/game/" + encodeURIComponent(job.id) }, "See how it's going")));
      else if (!this.analysis) {
        parts.push(this.choices(true));
        parts.push(el("button", { type: "button", class: "btn big", onclick: () => this.start(true) }, getKey() ? "Analyze and write my lesson" : "Analyze this game"));
        if (!getKey()) parts.push(this.keyHint());
      } else if (!this.lesson) {
        if (getKey()) parts.push(this.choices(false), el("button", { type: "button", class: "btn big", onclick: () => this.start(false) }, "Write my lesson"));
        else parts.push(this.keyHint());
      } else {
        parts.push(el("details", { class: "again" }, el("summary", {}, "Do it again"),
          this.choices(true),
          el("button", { type: "button", class: "btn plain", onclick: () => this.start(true) }, "Analyze again"), " ",
          getKey() ? el("button", { type: "button", class: "btn plain", onclick: () => this.start(false) }, "New lesson") : null));
      }
    }
    this.job.replaceChildren(...parts.filter(Boolean));
  }

  // What to use for this run. The choices are remembered on this device.
  choices(withEngine) {
    const picker = (label, name, options, onChange) => {
      const select = el("select", { onchange: () => { setSetting(name, select.value); if (onChange) onChange(); } }, options.map(([value, text]) => el("option", { value }, text)));
      select.value = getSetting(name);
      return el("label", {}, label, select);
    };
    const hint = el("p", { class: "hint" });
    const showHint = () => {
      const seconds = estimateSeconds(getSetting("level"), this.parsed.fens.length, this.getEngine().engines.length);
      hint.textContent = "About " + (seconds < 90 ? seconds + " seconds" : Math.round(seconds / 60) + " minutes") + " for Stockfish" + (getKey() ? ", then the lesson." : ".");
    };
    const pickers = [];
    if (withEngine) {
      pickers.push(picker("Stockfish", "level", Object.entries(DEPTH_LEVELS).filter(([, level]) => !level.hidden).map(([id, level]) => [id, level.label]), showHint));
      showHint();
    }
    if (getKey()) {
      pickers.push(picker("Claude", "model", Object.entries(MODELS).map(([id, model]) => [id, model.label])));
      pickers.push(picker("Thinking", "effort", Object.entries(EFFORTS)));
    }
    return el("div", { class: "choices" }, el("div", { class: "pickers" }, pickers), withEngine ? hint : null);
  }

  keyHint() {
    return el("p", { class: "muted" }, "For a written lesson from Claude, ", el("button", { type: "button", class: "linklike", onclick: openSettings }, "add your Claude API key"), ".");
  }

  start(wantAnalysis) {
    this.problem = "";
    if (this.liveController) this.liveController.abort();
    startJob(this.game, this.getEngine(), { wantAnalysis }).catch((error) => {
      this.problem = error.message;
      this.drawJob();
    });
    if (!this.variation) this.drawCoach();
  }

  async onJobChange(change) {
    if (change.type === "progress") {
      this.drawJob();
    } else if (change.type === "position" && change.id === this.game.id) {
      this.evaluations[change.index] = change.evaluation;
      this.drawGraph();
      this.markCurrentMove();
      if (!this.variation && change.index === this.position) this.updateEvaluation(this.currentFen());
    } else if (change.type === "saved" && change.id === this.game.id) {
      const saved = await loadReview(this.game.id);
      if (this.closed || !saved) return;
      this.analysis = saved.analysis;
      this.lesson = saved.lesson;
      this.logs = saved.logs || [];
      this.evaluations = saved.analysis.evaluations.slice();
      this.drawAll();
    } else if (change.type === "finished") {
      if (change.id === this.game.id && change.error) this.problem = change.error.message;
      this.drawJob();
      if (!this.variation) this.drawCoach();
      if (!this.variation && !this.evaluations[this.position]) this.updateEvaluation(this.currentFen());
    }
  }
}
