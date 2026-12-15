# postmortem

A free, local replacement for chess.com's Game Review. Named after the chess habit of going over a game together once it ends.

## What it is
- Native Stockfish on the Mac scores every move of a game.
- Labels follow chess.com's published expected-points rules (Book, Brilliant, Great, Best, Excellent, Good, Inaccuracy, Mistake, Miss, Blunder), adjusted for rating.
- Accuracy uses Lichess's open formula, since chess.com's CAPS2 is secret.
- The main screen shows the 5 biggest swings in the game (both sides) plus a scorecard. A full walkthrough sits below.
- An Explain button asks Claude (`claude -p`, Opus) about one moment, given only the engine lines and checked facts.

## Status
- Done: scoring engine + CLI (`bun src/cli.ts game.pgn --quality fast|normal|deep`, node budgets, one Stockfish per core), compared against chess.com on fixtures/.
- Done: book moves from Lichess's open opening list (`data/openings.tsv`), matched by position.
- Next: more fixtures to calibrate the rating curve, then a main-screen design from a reference you pick (all mockups so far rejected), then the local web app, chess.com recent games, Explain, history page.

## Where it is headed
Local Bun app first. `src/score.ts` has no engine or file access, so it can move into a browser version (Stockfish WASM) later.
