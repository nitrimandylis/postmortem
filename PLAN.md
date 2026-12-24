# Plan

Decisions from the 2026-12-21 grill. Work top to bottom. Each item is done when it works in `bun run web`, `bunx tsc --noEmit` passes, and PRODUCT.md is updated.

Design rules that still hold (from the approved app, commit bae4b82): ademark.dev look, Nippo for all text, one surface split by hairlines, 10px corners, black only for the main button, fluid motion (fades, press states). Code stays plain and readable, no frameworks.

## 1. Release: done
v0.1.1 tagged and published 2026-12-21. Auto-update gets its first real test on the next release.

## 2. Settings sheet: done
- Gear button in the titlebar next to sound and theme. Opens a native `<dialog>` card over the dimmed app. Esc closes. Changes apply live.
- Three groups split by hairlines:
  - **Review:** Label colors (Two ramps / chess.com, default Two ramps), Best-move arrow (on/off, default on), Analysis quality (Fast / Normal / Deep, default Fast), Rating override ("judge moves as a ___ player", empty by default).
  - **Explain:** on/off (off hides the button).
  - **App:** Appearance (System / Light / Dark, default System), Sound (on/off), UI size (− / + buttons, current %, Reset), Check for updates on launch (on/off), Cache (size + Clear button).
- Storage: page-only settings (colors, arrow, explain, appearance, sound, UI size) in `localStorage`, every access wrapped in try/catch. Quality, rating override, updates and cache in `settings.json` in the cache folder's parent, read by `server.ts` and `desktop.ts`.
- Cache key includes quality: `<id>.<quality>.json`, like the CLI does.
- Titlebar sound and theme toggles stay. The theme toggle cycles, and Settings is where System is picked.

## 3. Native menu and shortcuts: done
- Electrobun 2.0.8 `setApplicationMenu` (electrobun/main). Menu clicks message the page, the page applies and saves.
  - **postmortem:** About, Settings… ⌘, , Check for Updates…, Hide, Quit ⌘Q
  - **Edit:** standard roles
  - **View:** Actual Size ⌘0, Zoom In ⌘=, Zoom Out ⌘−, Toggle Dark Mode, Mute Sound
  - **Window:** Minimize ⌘M, Zoom, Bring All to Front
- Windows: the same menu to click (File, View), without accelerators so the page's Ctrl shortcuts don't fire twice. Checked on a real Windows runner (2026-12-24).
- Linux: no menu bar. Electrobun leaves application menus unwired on Linux on purpose (its proc/linux.md), so the page's Ctrl shortcuts cover it.
- Web version fallback: the page handles ⌘/Ctrl + , − = 0, plus bare − and + when no text field has focus.
- UI size steps: 80, 90, 100, 110, 125, 150%, applied with CSS `zoom` on the window.

## 4. Label colors: done
- Two palettes, picked in Settings.
  - **Two ramps:** errors keep the pink ramp (inaccuracy #ffc2d3, mistake #ff6d95, miss #ff3d72, blunder #ff0d50). Good moves get a green ramp, darkest to faintest: brilliant, great, best (mid tone), excellent, good. Book is light grey. Starting point: brilliant #0f6b4a, great #1f9d6b, best #5cc196, excellent #a6dcc3, good #d4eee2. Tune for contrast in light and dark mode.
  - **chess.com:** their familiar colors (brilliant teal, great blue-grey, best/excellent green, good pale green, book brown, inaccuracy yellow, mistake orange, miss salmon, blunder red). Approximate hexes: #26c2a3, #749bbf, #81b64c, #81b64c, #95b776, #a88865, #f7c631, #ffa459, #ff7769, #fa412d.
- Shown on all five surfaces:
  1. Board: from and to squares tinted in the label color. A badge on every move. Annotated labels keep their glyph (!!, !, ?!, ?, ×, ??), the rest show a filled dot in their color.
  2. Move list: badge or dot after each move.
  3. Eval graph: a tick per move in its label color.
  4. Counts table: a color swatch by each label name (it doubles as the legend).
  5. Key moments: the label name in its color.
- Restraint: book, good and excellent use the faint end so brilliant and blunder still pop.

## 5. Label walkthrough: done
- Move labels tab: clicking a count cell walks that label for that side. Clicking the label name walks it for both sides in game order. Zero cells are not clickable. Clickable cells get hover and a pointer cursor.
- A pill above the move headline in the label color: `Mistakes by you · 2 of 3`, with ‹ › and ×. Between two hits it reads `between 2 and 3`.
- ↑ ↓ jump to the previous or next move with that label (taking over from key moments while on). ← → still step move by move and keep the walkthrough on.
- Starts at the first hit, no wrap at the end.
- Esc or × ends it. Clicking another cell switches.
- Eval graph: that label's ticks full strength, the others dimmed.

## 6. Fixture diff script: done
- `bun scripts/diff.ts`: for every `fixtures/*.expected.json`, analyse (or read the cached `.normal.json`), then print our count vs chess.com per label and side, plus accuracy. End with the total error per label across all fixtures, signed, so it shows which labels run high.
- chess.com's "tricky" label: skipped until a fixture shows a nonzero count.

## 7. Calibration: done 2026-12-24
- Nick sends each new game and its Game Review screenshot by hand. Claude writes the `.pgn` and `.expected.json`.
- Once the diff shows a clear bias, propose rating-curve changes in `src/score.ts` as a diff for Nick to approve. Never change scoring silently.
- Proposal (2026-12-21, from `bun scripts/diff.ts` on 5 games): rating factor `rating / 2000` -> `rating / 1000`, good cutoff 0.05 -> 0.04, inaccuracy cutoff 0.10 -> 0.07. Total label error 137 -> 103, mistakes -25 -> 0, inaccuracy +11 -> +1. Excellent stays +14 (a best/excellent split issue, separate). All fixtures are rated 550-1100, so higher ratings are untested, and the 1.2 cap judges everyone above 1200 alike.
- Checked on a 6th game (wendy 2026-12-23), which was not used to tune it: 27 label errors before, 27 after, so that game neither confirms nor breaks it. Total 164 -> 130, mistakes -28 -> 0, but good goes +7 -> -14.
- Forced moves: chess.com leaves a move out of its counts when it was the only legal one. This accounts for every missing move on all 12 sides (14 moves). We label them best. Applied 2026-12-23 with Nick's approval: scorecard counts and the label walkthrough skip them (the move itself still shows as best). Total 164 -> 162, and the real best/excellent gap shows: best -17, excellent +21.
- Proposal applied 2026-12-23 with Nick's approval. With forced moves left out, total 162 -> 132. Now: best -21, excellent +16, good -14, great +8, miss +6. Next to look at: best vs excellent.
- **Tuning on published labels** (started 2026-12-23). `bun scripts/labels.ts` downloads the games into `calibration/` (gitignored, commit no data) and prints per-move agreement with chess.com for every label.
  - Titled: 200 (first 80) of the 1,005 games in `Dash1971/open-brilly-finder` (AGPL-3.0, mostly 2400+). Its "miss" and "blunder" names are swapped, and the script swaps them back.
  - Low-rated: 16 games from `carlopognant-spec/ChessProfessor` (no license, 390-830). It has 18, but two are master games from the 1800s without ratings, so they are left out.
  - Nothing between 830 and about 2000 yet.
  - Same label on 56% of titled moves and 61% of low-rated moves. For reference, eloholic reports 61% on its own, different test set. It is AGPL: use its findings, copy no code.
  - Analysis quality does not matter much: on 12 games "fast" and "normal" agree with chess.com equally well (within about 1 point).
  - Method: choose a rule on half the games, check it on the other half, show Nick the change before applying it.
  - No automated Game Review through Nick's account: chess.com's terms ban it.
- **Best, Excellent, Good: tested 2026-12-23, no change made.** Half A picked: excellent cutoff 0.02 -> 0.015, and best when a move scores 0.10 pawns or more above the engine's own first pick.
  - On half B it did not hold: titled 56.3% -> 56.4%, low-rated 61.7% -> 60.0%.
  - The best rule alone: titled 56.3% -> 57.1%, low-rated 61.7% -> 60.7%. Fixture total 116 -> 98, but the fixtures only have totals, and matching totals have misled us before (the 0.20 Great gap).
  - Why it is hard: among moves we call excellent that lose nothing by our engine, chess.com splits between best and excellent almost evenly. No cutoff on the loss separates them.
- **What to try, from comparing with eloholic** (2026-12-23, our 6 fixtures pasted into its live site at depth 16, two runs). Total label error: ours 132, theirs 164 and 148. Average accuracy gap: ours 8.0 points, theirs 6.6 and 7.3 (without str3psiad3s: 7.8 against 2.4 and 3.3). Five of the 6 games tuned our cutoffs, so our label lead is flattered.
  - **Accuracy: done 2026-12-23**, approved by Nick. Average gap on unseen games 7.4 -> 3.3 points. Weak spots: very bad games (about 10 points too high) and ratings under 800 (4.5 off). What was done: replace the Lichess formula with a plain average of per-move scores. Forced moves are left out, book and engine-choice moves score 100, blunders can go below zero. From eloholic PR #111 (still open), which says chess.com works this way. Write our own code and fit our own numbers.
  - **Great: done 2026-12-23**, approved by Nick. Best move by 0.10 or more, 0.40 or better afterwards, not a recapture (chess.com gave Great to 0 of 155 recaptures that otherwise qualified). On 80 titled games it finds 60% of chess.com's Greats (was 38%) and 52% of ours are right (was 29%). It holds on the 16 low-rated games too: finds 24 of 39 with 43 given (the old rule: 21 with 61 given). Fixtures: great error 14 -> 5, best 29 -> 22, total 132 -> 116. Next idea: other captures, since only 13% of all qualifying captures were Great, against 69% of quiet moves.
  - **Inaccuracy:** keep 0.07 for now. Theirs gave 26 to 31 too many inaccuracies and 17 to 21 too few mistakes, ours +2 and 0.
  - **Best vs excellent** is unsolved in both: ours gives 12 too few best (21 before the Great change), theirs 19 to 25 too many.

- **Final tuning: done 2026-12-24.** Older numbers above describe earlier rules.
  - Rating curve: 0.95 x rating/1000, from 0.4 up to 2.5. The old cap of 1.2 was the biggest error: titled games want a curve of 2.5 or steeper, low-rated ones about 0.65.
  - Cutoffs: excellent 0.015, good 0.045, inaccuracy 0.08, mistake 0.25. Inaccuracy 0.10 agrees slightly more often move by move, but makes 18 too many inaccuracies on Nick's own fixtures.
  - Brilliant: the move leaves more material to be taken than it took, by choice (not a king or pawn move, not out of check, not a piece that was hanging already), costs at most 0.02 and leaves 0.45 or better. There is no "already winning" exception: chess.com gives Brilliant in won positions too. The titled games were picked because they contain a Brilliant, so ordinary games may show more false ones than measured here.
  - Great: the gap is 0.12, and from 1500 up a capture that wins material doesn't count.
  - Miss: not when the move leaves you below 0.20, that is a mistake or blunder.
  - Checked once on 120 titled games that were not used for tuning: 57.1% -> 60.6%. Low-rated 61.4% -> 64.6% and fixtures 116 -> 112, but both of those helped choose the settings.
  - Accuracy: refitting it, or giving it a rating curve, made held-out games slightly worse (3.02 -> 3.10 and 3.16 points), so it stays.
  - Left alone: calling a move best when it beats the engine's first pick helps titled games and hurts low-rated ones.

## 8. More game sources: done
- **Lichess username:** a site picker next to the username field. Lichess public API. Lichess ratings minus 350 before scoring (`ponytail:` comment, rough club-level gap). The Settings rating override wins over both.
- **PGN paste:** a paste box plus drag-and-drop of a `.pgn` onto the window. "You" is the side whose header matches a saved username, otherwise a White / Black toggle in the paste box (default White).
- A board flip button swaps "you" and "them" for any game.
- Pasted games go in a "Pasted" group in the sidebar, are cached, and have a hover × to remove.

## 9. Game list: done
- "Load older" at the bottom fetches the previous monthly archive and appends it. No 30-game cap.
- Opponent search box filtering the loaded list.
- Skipped: time control and result filters.

## 10. Second round: done 2026-12-24
- v0.1.5 offline assets, refresh, custom start positions, saved explanations (its Windows build failed, so it shipped inside v0.1.6).
- v0.1.6 board and piece themes.
- v0.1.7 opening names, move times, captured pieces, list filters, copy and open, autoplay, shortcuts.
- v0.2.0 playable board and engine lines, retry your mistakes.
- v0.3.0 background analysis, trends.

## Not doing
- Notarizing.
- Explain without `claude` (the setting hides it, the status line names the install).
- Port and core settings.
- Browser version (Stockfish WASM): later.
