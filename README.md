# Chess coach

Review your chess.com games on your own computer. Stockfish grades every move, and Claude can write a lesson in plain words that you step through on the board.

It's the same page as [saveerjain.com/games/chess](https://saveerjain.com/games/chess/). Run it yourself if you'd rather not paste an API key into someone else's website.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

    git clone https://github.com/saveerWeather/chess-coach.git
    cd chess-coach
    npm install
    npm start

Then open http://localhost:8080 and type a chess.com username. If that port is taken, use `PORT=8090 npm start`.

`npm install` downloads Stockfish, which is about 200 MB.

## Lessons from Claude (optional)

Everything except the lessons is free and works without a key. For lessons, open Settings and add a [Claude API key](https://platform.claude.com/keys/api-keys), ideally one with a spending limit. A lesson can cost around 50 cents with the default settings. A smaller model or less thinking costs less.

The key stays in your browser and is sent only to Anthropic. You can check: it's only used in [`claude.js`](games/chess/js/claude.js).

## What it does

- Loads your games from chess.com, or takes a pasted PGN
- Grades every move, with an evaluation bar and the better move in words
- Marks the coach's ideas on the board in matching colors
- Scans your last 50 games for the mistakes that keep coming back
- Checks the moves and squares Claude mentions against the engine and the board before showing a lesson

There's no build step and no framework. The code is in `games/chess/js`. Run the checks with `npm test`.

## License

The code is under the [MIT license](LICENSE). Other people's work in here keeps its own license; see [THIRD_PARTY.md](THIRD_PARTY.md). Not affiliated with chess.com, Lichess or Anthropic.
