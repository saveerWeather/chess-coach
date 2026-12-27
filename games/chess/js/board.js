import { Chessboard, COLOR, INPUT_EVENT_TYPE } from "../vendor/cm-chessboard/src/Chessboard.js";
import { Arrows, ARROW_TYPE } from "../vendor/cm-chessboard/src/extensions/arrows/Arrows.js";
import { Markers } from "../vendor/cm-chessboard/src/extensions/markers/Markers.js";
import { Chess, uciOf } from "./game.js";
import { GRADES } from "./classify.js";
import { el } from "./dom.js";

const LAST_MOVE = { class: "marker-last-move", slice: "markerSquare" };
const LEGAL = { class: "marker-dot", slice: "markerDot", position: "above" };

export class Board {
  constructor(container, { orientation, onMove }) {
    this.container = container;
    this.onMove = onMove;
    this.fen = null;
    this.badge = el("span", { class: "grade-badge", hidden: true });
    this.holder = el("div", { class: "board-holder" });
    container.append(this.holder, this.badge);
    this.board = new Chessboard(this.holder, {
      assetsUrl: "/games/chess/vendor/cm-chessboard/assets/",
      orientation: orientation === "b" ? COLOR.black : COLOR.white,
      style: { cssClass: "default", showCoordinates: true, animationDuration: 180, pieces: { file: "pieces/staunty.svg" } },
      extensions: [{ class: Arrows }, { class: Markers, props: { autoMarkers: null } }],
    });
    this.board.enableMoveInput((event) => this.handleInput(event));
  }

  handleInput(event) {
    if (event.type === INPUT_EVENT_TYPE.moveInputStarted) {
      const moves = new Chess(this.fen).moves({ square: event.squareFrom, verbose: true });
      for (const move of moves) this.board.addMarker(LEGAL, move.to);
      return moves.length > 0;
    }
    if (event.type === INPUT_EVENT_TYPE.validateMoveInput) {
      const matching = new Chess(this.fen).moves({ square: event.squareFrom, verbose: true }).filter((move) => move.to === event.squareTo);
      if (matching.length === 0) return false;
      const chosen = matching.find((move) => move.promotion === "q") || matching[0];
      setTimeout(() => this.onMove(uciOf(chosen)), 0);
      return true;
    }
    if (event.type === INPUT_EVENT_TYPE.moveInputFinished || event.type === INPUT_EVENT_TYPE.moveInputCanceled) {
      this.board.removeMarkers(LEGAL);
    }
    return undefined;
  }

  show({ fen, lastMove, grade, animate }) {
    this.fen = fen;
    this.board.setPosition(fen, animate);
    this.board.removeMarkers();
    if (lastMove) {
      this.board.addMarker(LAST_MOVE, lastMove.slice(0, 2));
      this.board.addMarker(LAST_MOVE, lastMove.slice(2, 4));
    }
    this.placeBadge(lastMove ? lastMove.slice(2, 4) : null, grade);
  }

  placeBadge(square, grade) {
    this.badgeSquare = square;
    this.badgeGrade = grade;
    if (!square || !grade) {
      this.badge.hidden = true;
      return;
    }
    let column = "abcdefgh".indexOf(square[0]);
    let row = 8 - Number(square[1]);
    if (this.board.getOrientation() === COLOR.black) {
      column = 7 - column;
      row = 7 - row;
    }
    const info = GRADES[grade];
    this.badge.hidden = false;
    this.badge.textContent = info.symbol;
    this.badge.title = info.label;
    this.badge.style.background = info.color;
    this.badge.style.left = Math.min(97, (column + 1) * 12.5) + "%";
    this.badge.style.top = Math.max(3, row * 12.5) + "%";
  }

  // Coach ideas: the piece's square, the target square and an arrow, all in the idea's own color.
  showMarks(marks) {
    for (const marker of this.board.getMarkers()) {
      if (marker.type.class.startsWith("marker-idea")) this.board.removeMarkers(marker.type);
    }
    this.board.removeArrows();
    for (const mark of marks) {
      const type = { class: "marker-idea-" + mark.color, slice: "markerSquare" };
      const from = mark.uci.slice(0, 2);
      const to = mark.uci.slice(2, 4);
      this.board.addMarker(type, from);
      this.board.addMarker(type, to);
      this.board.addArrow({ ...ARROW_TYPE.success, class: "arrow-idea-" + mark.color }, from, to);
    }
  }

  showArrows(arrows) {
    this.board.removeArrows();
    for (const arrow of arrows) {
      const type = arrow.kind === "threat" ? ARROW_TYPE.danger : ARROW_TYPE.success;
      this.board.addArrow(type, arrow.uci.slice(0, 2), arrow.uci.slice(2, 4));
    }
  }

  async flip() {
    const next = this.board.getOrientation() === COLOR.white ? COLOR.black : COLOR.white;
    await this.board.setOrientation(next);
    this.placeBadge(this.badgeSquare, this.badgeGrade);
  }

  whiteAtBottom() {
    return this.board.getOrientation() === COLOR.white;
  }

  destroy() {
    this.board.destroy();
  }
}
