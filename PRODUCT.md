# postmortem

A free, local replacement for chess.com's Game Review. Named after the chess habit of going over a game together once it ends.

## What it is
- Native Stockfish on the Mac scores every move of a game.
- Labels follow chess.com's published expected-points rules, with the cutoffs and the rating curve tuned on its real reviews (Book, Brilliant, Great, Best, Excellent, Good, Inaccuracy, Mistake, Miss, Blunder), adjusted for rating.
- Accuracy is the plain average of per-move scores, the way chess.com appears to do it, fitted to its accuracy on 152 reviewed games. On games not used for the fit it is about 3.3 points off on average.
- The main screen shows the 5 biggest swings in the game (both sides) plus a scorecard. A full walkthrough sits below.
- An Explain button asks Claude (`claude -p`, Opus) about one moment, given only the engine lines and checked facts.

## Status
- Done: scoring engine + CLI (`bun src/cli.ts game.pgn --quality fast|normal|deep`, node budgets, one Stockfish per core), compared against chess.com on fixtures/.
- Done: book moves from Lichess's open opening list (`data/openings.tsv`), matched by position.
- Done: main-screen design, now the app itself (`src/app.html`). Styled after ademark.dev: light greys, one pink (#ff0d50) for errors, Nippo for all text, Doto wordmark. Layout follows the window width: compact (one column) under 1000px, full (recent games, big board, side panel) above. Dark mode follows the system, with a titlebar toggle.
- Done: local web app, `bun src/server.ts` then http://localhost:4747. Type a chess.com username, it lists the newest 30 games (public API, last two months) and reviews the one you click. Engine results are cached in `cache/`, so a game is slow only the first time (about 10 s at "fast" quality, with progress in the titlebar).
- Done: per-move info. The panel shows the line that followed the move and the line the engine wanted, each with its eval, and an arrow on the board marks the engine's move. Keys: left/right step, up/down jump between key moments, Home/End; the graph scrubs on drag. A game opens on the start position, the Moves tab scrolls to follow the selection, and moves make a synthesised knock (Web Audio, no files, mute in the titlebar).
- Done: Explain. `claude -p` (Opus, no tools, no MCP) gets the position, both engine lines and the material count at the end of each, and answers in two coach-style sentences. About 6 s per move.
- Done: desktop app with Electrobun 2 (`src/desktop.ts`). `bun run desktop` opens the dev app, `bun run build` packages it into `build/`. It opens no port: the page's requests go through `src/bridge.ts` straight to the code in `server.ts`. It shows the page in a native window with the traffic lights in the page's titlebar. Engine results live in `~/Library/Application Support/dev.nick.postmortem/`. Electrobun's toolchain (Hutch) downloads into `~/.hutch` on first run. Stockfish and `claude` still have to be installed with Homebrew; when one is missing, the status line names it and the install command.
- Done: app icon, white in light mode and black in dark mode. `bun scripts/icon.ts` writes `postmortem.icon` (Icon Composer format: the blunder glyph ?? lit pink on a grey dot grid, like the Doto wordmark). The build compiles it with Xcode's actool, so building needs Xcode.
- Done: releases for Mac, Windows and Linux. `bun pm version patch` then `git push --follow-tags`: GitHub Actions builds on all three and publishes a GitHub Release. Installed apps check the latest release on launch and offer to restart into it. Windows and Linux keep the system titlebar; install hints name winget or apt there.
- Done: label colors everywhere. Every move gets a mark (glyph on annotated moves, a dot on the rest) and its color on the board squares, move list, eval graph ticks, key moments and scorecard. Two palettes in Settings: green and pink ramps (default) or chess.com's colors.
- Done: label walkthrough. Clicking a scorecard count walks that label for that side, clicking the label name walks it for both. A pill shows "Mistakes by you · 2 of 3", up/down jump between those moves, left/right still step, Esc ends it, the graph dims the other ticks.
- Done: settings sheet (gear, or ⌘,): label colors, best-move arrow, analysis quality (cache is per quality), a rating to judge moves at, Explain on/off, appearance, sound, UI size, update check, cache size and Clear. Page settings live in localStorage, server ones in settings.json in the data folder.
- Done: native Mac menu bar (Electrobun ApplicationMenu): Settings ⌘,, Check for Updates, View › Actual Size ⌘0 / Zoom In ⌘= / Zoom Out ⌘−, dark mode, mute, standard Edit and Window menus. Windows gets a File and View menu to click, without accelerators. Linux has none (Electrobun leaves menus unwired there). The web version, Windows and Linux handle the shortcuts in the page.
- Done: more game sources. Lichess usernames (site picker; ratings lowered 350 before scoring), pasted or dropped PGNs (kept in a Pasted group, your side from a matching username or a White/Black toggle), a flip button that swaps you and them, Load older (month by month, skipping empty months) and an opponent search.
- Done: `bun scripts/diff.ts` compares every fixture with chess.com and totals the error per label. On 6 games the total label error is 112: excellent +1, good +9, best -11, inaccuracy +3, great -2, mistakes +1, brilliant and blunder 0.
- Done: forced moves (only one legal move) stay out of the scorecard counts and the label walkthrough, like chess.com.
- Done: first calibration in `src/score.ts` (rating factor rating/1000, good 0.04, inaccuracy 0.07), total label error 162 -> 132.
- Done: new accuracy formula (average gap to chess.com 7.4 -> 3.3 points on unseen games, 8.0 -> 4.0 on the fixtures). Very bad games still read about 10 points too high. `bun scripts/fetch-games.ts` downloads reviewed games for this kind of tuning.
- Done: Great is the best move by 0.10 or more that leaves you at 0.40 or better, and never a recapture. Checked move by move on 80 titled games: finds 60% of chess.com's Greats (was 38%), and 52% of ours are right (was 29%). Total label error 132 -> 116.
- Done: `bun scripts/labels.ts` compares labels with chess.com move by move on 96 published games: same label on 56% of moves for titled players and 61% for players rated 390-830. The Great rule holds in both groups.
- Tried: new Best, Excellent and Good cutoffs. They did not hold up on games kept aside for checking, so nothing changed (PLAN.md item 7).
- Done: final label tuning. The rating curve now keeps getting steeper up to about 2600 (it stopped at 1200), cutoffs are 0.015 / 0.045 / 0.08 / 0.25, and Brilliant means offering a piece by choice at no cost. On 120 titled games never used for tuning: same label on 57.1% -> 60.6% of moves, Brilliants found 11% -> 72%. Low-rated games, which were used for tuning: 61.4% -> 64.6%.
- Done: evaluation bar beside the board (Settings, on by default). It shows white's share, grows from white's side and has the eval at the leader's end.
- Done: "played like" rating for both players, next to accuracy. Own rating plus 50 points for every point of accuracy above what is normal for it. Fitted to chess.com's game ratings for 10 players rated 290-610: about 115 points off on average, and a guess for stronger players. Left out when a pasted PGN has no ratings.
- Done: "Check for updates" button in Settings (desktop app). A failed check now says so, where the menu item used to claim the app was up to date.
- Done (v0.1.5): works offline. Pieces and fonts ship with the app (`assets/`, licenses in `assets/LICENSES.md`; `scripts/fonts.ts` downloads Nippo because its license keeps it out of a public repo). Without internet the game list shows the games you already analysed.
- Done (v0.1.5): new games appear without a restart (refresh button, ⌘R, or coming back to the window), pasted games can start from any position, and Claude's explanations are saved in `explanations.json`.
- Done (v0.1.6): four boards (grey, green, brown, blue) and four piece sets (Classic, Chessnut, Celtic, Warm) in Settings.
- Done (v0.1.7): the opening's name, time spent per move (from the PGN's clocks, `src/clock.ts`), captured pieces and material lead by each player.
- Done (v0.1.7): color, result and time control in the game list with filters, a menu to copy the PGN or position or open the game on its site, autoplay (Space), F to flip, a shortcut list (?), and an option to open games on your first mistake.
- Known limits, left as they are: no labelled games between 830 and 2200 to check against, titled games get too many blunders (365 against chess.com's 195 on the 120 games), chess.com's opening book is larger than ours, and very bad games read a few points too high on accuracy.

## Where it is headed
Next, in this order: playable engine lines, retry your mistakes, trying your own moves, background analysis, trends over many games. After that: `src/score.ts` has no engine or file access, so it can move into a browser version (Stockfish WASM) later.
