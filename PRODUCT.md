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
- Done: main-screen design, now the app itself (`src/app.html`). Styled after ademark.dev: light greys, one pink (#ff0d50) for errors, Nippo for all text, Doto wordmark. Layout follows the window width: compact (one column) under 1000px, full (recent games, big board, side panel) above. Dark mode follows the system, with a titlebar toggle.
- Done: local web app, `bun src/server.ts` then http://localhost:4747. Type a chess.com username, it lists the newest 30 games (public API, last two months) and reviews the one you click. Engine results are cached in `cache/`, so a game is slow only the first time (about 10 s at "fast" quality, with progress in the titlebar).
- Done: per-move info. The panel shows the line that followed the move and the line the engine wanted, each with its eval, and an arrow on the board marks the engine's move. Keys: left/right step, up/down jump between key moments, Home/End; the graph scrubs on drag. A game opens on the start position, the Moves tab scrolls to follow the selection, and moves make a synthesised knock (Web Audio, no files, mute in the titlebar).
- Done: Explain. `claude -p` (Opus, no tools, no MCP) gets the position, both engine lines and the material count at the end of each, and answers in two coach-style sentences. About 6 s per move.
- Done: desktop app with Electrobun 2 (`src/desktop.ts`). `bun run desktop` opens the dev app, `bun run build` packages it into `build/`. It starts the same server and shows it in a native window with the traffic lights in the page's titlebar. Engine results live in `~/Library/Application Support/dev.nick.postmortem/`. Electrobun's toolchain (Hutch) downloads into `~/.hutch` on first run. Stockfish and `claude` still have to be installed with Homebrew; when one is missing, the status line names it and the install command.
- Done: app icon, white in light mode and black in dark mode. `bun scripts/icon.ts` writes `postmortem.icon` (Icon Composer format: the blunder glyph ?? lit pink on a grey dot grid, like the Doto wordmark). The build compiles it with Xcode's actool, so building needs Xcode.
- Done: releases for Mac, Windows and Linux. `bun pm version patch` then `git push --follow-tags`: GitHub Actions builds on all three and publishes a GitHub Release. Installed apps check the latest release on launch and offer to restart into it. Windows and Linux keep the system titlebar; install hints name winget or apt there.
- Next: more fixtures to calibrate the rating curve once there are more games (inaccuracy counts run high against chess.com), then notarizing (the Mac build is ad-hoc signed; notarizing needs a paid Apple Developer account).

## Where it is headed
Local Bun app first. `src/score.ts` has no engine or file access, so it can move into a browser version (Stockfish WASM) later.
