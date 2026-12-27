// Serves the chess coach on this computer only:  npm install && npm start
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("./games/", import.meta.url));
const engine = fileURLToPath(new URL("./node_modules/stockfish/", import.meta.url));
const port = Number(process.env.PORT) || 8080;
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8" };

// The page runs only its own scripts, and talks only to Anthropic and Lichess.
const rules = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: https://api.anthropic.com https://explorer.lichess.ovh https://tablebase.lichess.ovh; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// chess.com refuses requests from browsers, so this program asks for the games instead.
async function passToChesscom(path, response) {
  const answer = await fetch("https://api.chess.com/pub/player/" + path, { headers: { "User-Agent": "chess-review/1.0" } });
  response.writeHead(answer.status, { "Content-Type": "application/json" });
  response.end(Buffer.from(await answer.arrayBuffer()));
}

function fileFor(path) {
  if (path === "/games/chess/engine/Copying.txt") return join(engine, "Copying.txt");
  if (path.startsWith("/games/chess/engine/")) return join(engine, "bin", path.slice("/games/chess/engine/".length));
  if (path.startsWith("/games/")) return join(root, path.slice("/games/".length));
  return null;
}

createServer((request, response) => {
  let path;
  try {
    path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname)).split(sep).join("/");
  } catch (error) {
    response.writeHead(400).end();
    return;
  }
  if (path === "/" || path === "/games/chess") {
    response.writeHead(302, { Location: "/games/chess/" }).end();
    return;
  }
  const lookup = /^\/games\/chess\/api\/chesscom\/([\w-]+\/games\/(?:archives|\d{4}\/\d{2}))$/.exec(path);
  if (lookup) {
    passToChesscom(lookup[1], response).catch((error) => response.writeHead(502).end(error.message));
    return;
  }
  try {
    let file = fileFor(path);
    if (statSync(file).isDirectory()) file = join(file, "index.html");
    response.writeHead(200, { "Content-Type": types[extname(file)] || "application/octet-stream", "Content-Length": statSync(file).size, "Cache-Control": "no-cache", "Content-Security-Policy": rules });
    createReadStream(file).pipe(response);
  } catch (error) {
    response.writeHead(404).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log("Open http://localhost:" + port));
