<div align="center">

<img src="icon.png" width="128" alt="postmortem">

### `GAME REVIEW // ON YOUR OWN MACHINE`

*stockfish scores every move, the labels follow chess.com's published rules, nobody asks for a subscription*

![runtime](https://img.shields.io/badge/runtime-bun-ff0d50?style=flat-square&labelColor=111111) ![engine](https://img.shields.io/badge/engine-stockfish_(native)-ff0d50?style=flat-square&labelColor=111111) ![desktop](https://img.shields.io/badge/desktop-electrobun-555555?style=flat-square&labelColor=111111) ![license](https://img.shields.io/badge/license-MIT-555555?style=flat-square&labelColor=111111) ![reviews_left_today](https://img.shields.io/badge/reviews_left_today-all_of_them-ff0d50?style=flat-square&labelColor=111111)

</div>

---

## ♟️ What is this

postmortem is a local stand-in for chess.com's Game Review. Type a chess.com or Lichess username (or paste a PGN), pick a game, and Stockfish running on your computer labels every move: Book, Brilliant, Great, Best, Excellent, Good, Inaccuracy, Mistake, Miss, Blunder. The thresholds come from chess.com's published expected-points rules, adjusted for rating and tuned against its real reviews.

Accuracy averages a score for every move, fitted to chess.com's own accuracy on 152 reviewed games. The main screen shows the five biggest swings in the game and a scorecard, with the full walkthrough below. An Explain button hands one moment to Claude with the engine lines and the material count, and gets back two sentences a coach might say.

The name comes from the habit of going over a game with your opponent once it ends. The opponent is optional here.

```console
nick@postmortem:~$ bun src/cli.ts fixtures/lerapah-2026-12-15.pgn --quality normal
white: accuracy 75.2   (chess.com 74.4)
[i] that one lines up. the others are still being calibrated.
```

## 🔍 The review

| | feature | what it actually does |
|---|---|---|
| 01 | **move labels** | expected-points loss per move, mapped to chess.com's ten labels, cutoffs shift with rating |
| 02 | **book moves** | matched by position against lichess's open opening list (`data/openings.tsv`) |
| 03 | **key moments** | the five biggest swings, both sides, up/down arrows jump between them |
| 04 | **per-move lines** | the line that was played and the line the engine wanted, each with its eval, plus an arrow on the board |
| 05 | **explain** | `claude -p` (Opus, no tools) gets the position and both lines, answers in about 6 s |
| 06 | **cache** | engine results saved per game, so the second open is instant (the first is about 10 s at "fast"). analysed games also open offline |
| 07 | **label colors** | every move gets its color on the board, move list, graph and scorecard. Two palettes: green and pink ramps, or chess.com's |
| 08 | **label walkthrough** | click a count (your 3 mistakes) or a label name, then up/down steps through just those moves |
| 09 | **more sources** | chess.com, Lichess (ratings lowered 350 to match chess.com's scale), or a pasted or dropped PGN. Load older goes back month by month |
| 10 | **settings** | ⌘, opens them: colors, arrow, analysis quality, a rating to judge moves at, appearance, sound, UI size (⌘− ⌘= ⌘0), cache |
| 11 | **auto-update** | the desktop app checks the latest GitHub release on launch (can be turned off) and asks before restarting |
| 12 | **played like** | a rating for this one game, from your accuracy and your own rating |
| 13 | **evaluation bar** | beside the board, moves with every step. can be turned off |
| 14 | **themes** | four boards, four piece sets |
| 15 | **openings and clocks** | names the opening, shows how long every move took |
| 16 | **game list** | filter by color, result and time control. copy the PGN or position, or open the game on its site |
| 17 | **playable board** | drag pieces to try your own moves, or click through an engine line. every position gets an eval |
| 18 | **retry your mistakes** | the position before each one, and you find the better move |
| 19 | **background analysis** | your 10 newest games are analysed before you open them, on two cores |
| 20 | **trends** | accuracy and errors over your games, results by opening |

## 🚀 Run it

Download the app for Mac, Windows or Linux from [Releases](https://github.com/nitrimandylis/postmortem/releases). It needs Stockfish, and `claude` for the Explain button:

| | stockfish | claude |
|---|---|---|
| mac | `brew install stockfish` | `brew install --cask claude-code` |
| windows | `winget install stockfish` | `irm https://claude.ai/install.ps1 \| iex` |
| linux | `sudo apt install stockfish` | `curl -fsSL https://claude.ai/install.sh \| bash` |

The Mac build is ad-hoc signed, not notarized, so macOS blocks the first launch: open System Settings, Privacy & Security, and click Open Anyway. From source:

```bash
git clone https://github.com/nitrimandylis/postmortem.git
cd postmortem
bun install
bun run web        # http://localhost:4747
bun run desktop    # the same app in a native window
```

If a program is missing, the status line says which one and how to install it (it won't guess).

## 🔩 Under the hood

```mermaid
flowchart LR
    A[chess.com · Lichess · pasted PGN] --> B[server.ts]
    B --> C[analyse.ts: one Stockfish per core]
    C --> D[score.ts: labels + accuracy]
    D --> E[app.html]
    E -- Explain --> F[claude -p]
```

| file | job |
|---|---|
| `src/score.ts` | labels, accuracy, key moments. no engine or file access, so it can move to the browser later |
| `src/analyse.ts` | runs one single-threaded Stockfish per cpu core over every position |
| `src/engine.ts` | talks UCI to the native Stockfish binary |
| `src/live.ts` | evals and legal moves for positions you reach yourself on the board |
| `src/book.ts` | book-move matching by position |
| `src/clock.ts` | time per move, read from the PGN's clock comments |
| `src/server.ts` | fetches games (chess.com, Lichess, pasted PGNs), caches results, keeps settings. `bun run web` serves it on port 4747, the desktop app calls it directly |
| `src/app.html` | the whole interface, one file |
| `src/desktop.ts` | electrobun window that answers the page with `server.ts` directly (no port), the Mac menu bar, plus the updater |
| `src/bridge.ts` | runs in that window and passes the page's requests to `desktop.ts` |
| `assets/` | pieces and fonts, with their licenses. `scripts/fonts.ts` downloads Nippo, which may not sit in a public repo |
| `src/cli.ts` | prints every label and, if a `.expected.json` sits beside the PGN, chess.com's numbers next to ours |
| `scripts/labels.ts` | downloads 216 published games and compares every label with chess.com's, move by move |
| `scripts/diff.ts` | runs every fixture against chess.com's numbers and totals the difference per label |
| `scripts/icon.ts` | draws the app icon (light and dark) |

Releases: `bun pm version patch && git push --follow-tags`. GitHub Actions builds on all three systems and publishes the release.

**Stack:** Bun · TypeScript · Stockfish · chess.js · Electrobun · Claude Code

---

<div align="center">

**[Nick Trimandylis](https://github.com/nitrimandylis)**

`THE ENGINE SAW IT ON MOVE 12 AND SAID NOTHING`

MIT licensed. See [LICENSE](LICENSE).

</div>
