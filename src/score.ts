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
  sacrificed: boolean; // gave up material along the engine line (see analyse.ts)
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
// ponytail: chess.com's real rating curve is secret; this linear k is a guess tuned on the fixtures.
// They are all rated 550-1100, and the 1.2 cap means everyone above 1200 is judged alike. Retune with higher-rated games.
export function expectedPoints(cp: number, rating: number): number {
  const lichessK = 0.00368208; // Lichess's constant, which fits roughly 2000-level play
  const ratingFactor = Math.min(1.2, Math.max(0.4, rating / 1000));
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

// Chess.com's published expected-points thresholds, except good (0.05 there) and inaccuracy (0.10 there),
// which are lower here because that matches its real reviews in fixtures/ better.
function labelFromLoss(loss: number): Label {
  if (loss <= 0.02) return "excellent";
  if (loss <= 0.04) return "good";
  if (loss <= 0.07) return "inaccuracy";
  if (loss <= 0.20) return "mistake";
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
    // Calibrated on fixtures/: chess.com calls these misses even when you don't hand the whole gift back.
    const previous = results[i - 1];
    const isError = label === "inaccuracy" || label === "mistake" || label === "blunder";
    if (isError && previous && previous.epLoss >= 0.10) label = "miss";

    // Great: the best move when every other move was clearly worse, and it doesn't leave you losing.
    // Taking straight back is too obvious to be great: chess.com never gave it for one in 80 labelled games.
    if (m.playedBest && m.secondBest && !isRecapture(moves[i - 1], m)) {
      const epSecond = expectedPoints(toCp(m.secondBest), m.rating);
      if (epBefore - epSecond >= 0.10 && epAfter >= 0.40) label = "great";
    }

    // Brilliant: a good sacrifice. Not worse afterwards, and not already completely winning anyway.
    if (m.sacrificed && loss <= 0.02 && epAfter >= 0.5) {
      const epSecond = m.secondBest ? expectedPoints(toCp(m.secondBest), m.rating) : 1;
      if (epSecond < 0.9) label = "brilliant";
    }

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
    before: { cp: 0 }, secondBest: { cp: -200 }, after: { cp: 0 }, sacrificed: false,
  };
  const labelOf = (first: string, second: string) =>
    scoreMoves([{ ...only, san: first, color: "b" }, { ...only, san: second }])[1]!.label;
  console.assert(labelOf("Nf6", "Nd5") === "great", "an only move is great");
  console.assert(labelOf("Bxf3", "gxf3+") === "best", "a recapture is not great");
  console.assert(labelOf("Bxf3", "Qxd8+") === "great", "capturing somewhere else is not a recapture");
  console.assert(labelOf("exd8=Q+", "Rxd8") === "best", "taking back a promoted queen is a recapture");
  console.log("score.ts ok");
}
