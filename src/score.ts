// Pure scoring: turns engine evaluations into labels, accuracy and key moments.
// No engine, no files, no server here, so this file can run in a browser later.

import type { Score } from "./engine";

export type Label =
  | "book" | "brilliant" | "great" | "best" | "excellent" | "good"
  | "inaccuracy" | "mistake" | "miss" | "blunder";

// Everything the scorer needs to know about one move.
export type MoveInput = {
  ply: number; // 1 = White's first move
  san: string; // e.g. "Nf3"
  color: "w" | "b";
  rating: number; // the mover's rating
  playedBest: boolean; // played the engine's top move
  before: Score; // best eval before the move, mover's point of view
  secondBest: Score | null; // eval of the engine's second choice, mover's point of view
  after: Score; // eval after the move, mover's point of view
  sacrificed?: boolean; // offered a piece by choice (see addMoveFacts in analyse.ts)
  winsMaterial?: boolean; // took more than the opponent can take back
  book?: boolean; // still opening theory (see book.ts)
  forced?: boolean; // the only legal move (see forcedMoves in analyse.ts)
  bestLine?: string[]; // engine's best line from the position before the move, UCI
  replyLine?: string[]; // engine's best line from the position after the move, UCI
};

export type MoveResult = MoveInput & {
  label: Label;
  epLoss: number; // expected points lost, 0..1
  accuracy: number; // 100 = perfect, below 0 for big blunders
};

// ---------- conversions ----------

// Mate scores become a huge centipawn value so the formulas below treat them as winning or lost.
export function toCp(score: Score): number {
  if ("cp" in score) return score.cp;
  return score.mate > 0 ? 10000 : -10000;
}

// Chess.com's "expected points": 1 = winning, 0.5 = equal, 0 = losing.
// The curve is flatter for lower ratings: being a pawn up matters less at 500 than at 1000.
// ponytail: chess.com's real rating curve is secret. This line fits its labels at 390-830 and at 2200-3400
// (scripts/labels.ts); the ratings in between are only assumed to lie on it. Retune if games turn up there.
export function expectedPoints(cp: number, rating: number): number {
  const lichessK = 0.00368208; // Lichess's constant, which fits roughly 2000-level play
  const ratingFactor = Math.min(2.5, Math.max(0.4, (0.95 * rating) / 1000));
  const k = lichessK * ratingFactor;
  return 1 / (1 + Math.exp(-k * cp));
}

// Accuracy of one move: 100 for losing nothing, falling fast as the move costs more.
// Big blunders go below zero (losing the whole game at once is about -92), like chess.com's own move scores.
// The three numbers are fitted to chess.com's accuracy on 152 of its reviewed games (scripts/fetch-games.ts), from beginners to masters.
export function moveAccuracy(cpBefore: number, cpAfter: number): number {
  const k = 0.00368208 * 0.83; // a slightly flatter curve than Lichess's, the same for every rating
  const winBefore = 1 / (1 + Math.exp(-k * cpBefore));
  const winAfter = 1 / (1 + Math.exp(-k * cpAfter));
  const loss = Math.max(0, winBefore - winAfter);
  return 100 - 193 * (1 - Math.exp(-5.6 * loss));
}

// ---------- labels ----------

// Close to chess.com's published expected-points thresholds (0.02, 0.05, 0.10, 0.20),
// moved slightly to agree with more of its real labels (scripts/labels.ts).
export function labelFromLoss(loss: number): Label {
  if (loss <= 0.015) return "excellent";
  if (loss <= 0.045) return "good";
  if (loss <= 0.08) return "inaccuracy";
  if (loss <= 0.25) return "mistake";
  return "blunder";
}

// The square a move lands on, read from its notation: "Nxf3+" -> "f3", "exd8=Q#" -> "d8".
function landingSquare(san: string): string {
  const squares = san.match(/[a-h][1-8]/g);
  return squares ? squares[squares.length - 1]! : ""; // castling names no square
}

// Did this move take back on the square where the opponent just captured?
export function isRecapture(previous: MoveInput | undefined, move: MoveInput): boolean {
  if (!previous) return false;
  if (!previous.san.includes("x") || !move.san.includes("x")) return false;
  return landingSquare(previous.san) === landingSquare(move.san);
}

export function scoreMoves(moves: MoveInput[]): MoveResult[] {
  const results: MoveResult[] = [];

  for (let i = 0; i < moves.length; i++) {
    const m = moves[i]!;
    const epBefore = expectedPoints(toCp(m.before), m.rating);
    const epAfter = expectedPoints(toCp(m.after), m.rating);
    const loss = Math.max(0, epBefore - epAfter);

    let label: Label = m.playedBest ? "best" : labelFromLoss(loss);

    // Miss: any error straight after the opponent's mistake, i.e. failing to punish it.
    // chess.com calls these misses even when you don't hand the whole gift back. If you end up losing (below 0.20)
    // it is no longer a missed chance but a plain mistake or blunder.
    const previous = results[i - 1];
    const isError = label === "inaccuracy" || label === "mistake" || label === "blunder";
    if (isError && previous && previous.epLoss >= 0.10 && epAfter >= 0.20) label = "miss";

    // Great: the best move when every other move was clearly worse, and it doesn't leave you losing.
    // Taking straight back is too obvious to be great. For stronger players, so is taking something for free.
    // ponytail: 1500 is a guess, we only have games below 830 (where it often is great) and above 2200 (where it rarely is).
    const tooObvious = isRecapture(moves[i - 1], m) || (m.winsMaterial && m.rating >= 1500);
    if (m.playedBest && m.secondBest && !tooObvious) {
      const epSecond = expectedPoints(toCp(m.secondBest), m.rating);
      if (epBefore - epSecond >= 0.12 && epAfter >= 0.40) label = "great";
    }

    // Brilliant: a sacrifice that costs nothing and doesn't leave you worse.
    if (m.sacrificed && (m.playedBest || loss <= 0.02) && epAfter >= 0.45) label = "brilliant";

    // Book wins over everything: an opening move is theory, whatever the engine thinks of it.
    if (m.book) label = "book";

    // Book moves and the engine's own choice are perfect, even if the evals wobble between two searches.
    const accuracy = m.book || m.playedBest ? 100 : moveAccuracy(toCp(m.before), toCp(m.after));

    results.push({ ...m, label, epLoss: loss, accuracy });
  }
  return results;
}

// ---------- game accuracy ----------

// The plain average of the move accuracies, which is how chess.com does it. Forced moves are left out.
export function gameAccuracy(results: MoveResult[], color: "w" | "b"): number {
  let sum = 0;
  let count = 0;
  for (const r of results) {
    if (r.color !== color || r.forced) continue;
    sum += r.accuracy;
    count++;
  }
  if (count === 0) return 100; // no move had a choice
  return Math.max(0, sum / count);
}

// "You played like a 1350": the rating this one game looks like, in steps of 50, like chess.com's game rating.
// It starts from your own rating and moves 50 points for every point of accuracy above or below what is normal for it.
// "Normal" rises slowly with rating (from 304 reviewed players). The 57 and the 50 are fitted to chess.com's own
// game ratings in fixtures/, where this is about 115 points off on average.
// ponytail: those are 10 players rated 290-610, so for stronger players it is a guess. Refit with their game ratings.
export function playedLike(accuracy: number, rating: number): number {
  const normalAccuracy = 57 + (8 * rating) / 1000;
  const estimate = rating + 50 * (accuracy - normalAccuracy);
  return Math.min(3200, Math.max(100, Math.round(estimate / 50) * 50));
}

// ---------- key moments ----------

// The five biggest swings in the game, whoever made them, in the order they happened.
export function keyMoments(results: MoveResult[], howMany = 5): MoveResult[] {
  const biggest = [...results].sort((a, b) => b.epLoss - a.epLoss).slice(0, howMany);
  return biggest.filter((r) => r.epLoss > 0.05).sort((a, b) => a.ply - b.ply);
}

// Forced moves are left out, like chess.com does: with one legal move there was nothing to get right.
export function countLabels(results: MoveResult[], color: "w" | "b"): Record<Label, number> {
  const counts: Record<Label, number> = {
    book: 0, brilliant: 0, great: 0, best: 0, excellent: 0, good: 0,
    inaccuracy: 0, mistake: 0, miss: 0, blunder: 0,
  };
  for (const r of results) {
    if (r.color === color && !r.forced) counts[r.label]++;
  }
  return counts;
}

if (import.meta.main) {
  // An only move: the best one keeps 0.00, the second-best drops to -2.00.
  const only: MoveInput = {
    ply: 1, san: "Nd5", color: "w", rating: 1000, playedBest: true,
    before: { cp: 0 }, secondBest: { cp: -200 }, after: { cp: 0 },
  };
  const labelOf = (first: string, second: string) =>
    scoreMoves([{ ...only, san: first, color: "b" }, { ...only, san: second }])[1]!.label;
  console.assert(labelOf("Nf6", "Nd5") === "great", "an only move is great");
  console.assert(labelOf("Bxf3", "gxf3+") === "best", "a recapture is not great");
  console.assert(labelOf("Bxf3", "Qxd8+") === "great", "capturing somewhere else is not a recapture");
  console.assert(labelOf("exd8=Q+", "Rxd8") === "best", "taking back a promoted queen is a recapture");
  const sacrifice = scoreMoves([{ ...only, sacrificed: true }])[0]!;
  console.assert(sacrifice.label === "brilliant", "a sound sacrifice is brilliant");
  const freePiece = { ...only, winsMaterial: true };
  console.assert(scoreMoves([freePiece])[0]!.label === "great", "a beginner finding a free piece can be great");
  console.assert(scoreMoves([{ ...freePiece, rating: 2000 }])[0]!.label === "best", "at 2000 it is just the best move");
  console.assert(playedLike(75, 600) === 1250, "a clean game at 600 looks like 1250");
  console.assert(playedLike(20, 500) === 100, "a disaster stops at 100");
  console.log("score.ts ok");
}
