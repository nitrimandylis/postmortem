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
  accuracy: number; // Lichess move accuracy, 0..100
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

// Lichess's win percentage (0..100), used only for accuracy so it matches lichess.org.
export function winPercent(cp: number): number {
  const capped = Math.max(-1000, Math.min(1000, cp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * capped)) - 1);
}

// Lichess's per-move accuracy formula (lila AccuracyPercent.scala).
export function moveAccuracy(winBefore: number, winAfter: number): number {
  if (winAfter >= winBefore) return 100;
  const drop = winBefore - winAfter;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * drop) - 3.166924740191411 + 1;
  return Math.max(0, Math.min(100, raw));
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

    // Great: the best move when the second-best move would have been a mistake (the "only move").
    if (m.playedBest && m.secondBest) {
      const epSecond = expectedPoints(toCp(m.secondBest), m.rating);
      if (epBefore - epSecond >= 0.15 && epBefore < 0.95) label = "great";
    }

    // Brilliant: a good sacrifice. Not worse afterwards, and not already completely winning anyway.
    if (m.sacrificed && loss <= 0.02 && epAfter >= 0.5) {
      const epSecond = m.secondBest ? expectedPoints(toCp(m.secondBest), m.rating) : 1;
      if (epSecond < 0.9) label = "brilliant";
    }

    // Book wins over everything: an opening move is theory, whatever the engine thinks of it.
    if (m.book) label = "book";

    const whiteCp = (s: Score) => (m.color === "w" ? toCp(s) : -toCp(s));
    const accuracy = moveAccuracy(
      m.color === "w" ? winPercent(whiteCp(m.before)) : 100 - winPercent(whiteCp(m.before)),
      m.color === "w" ? winPercent(whiteCp(m.after)) : 100 - winPercent(whiteCp(m.after)),
    );

    results.push({ ...m, label, epLoss: loss, accuracy });
  }
  return results;
}

// ---------- game accuracy (lila AccuracyPercent.gameAccuracy) ----------

function standardDeviation(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

// Average of a volatility-weighted mean and a harmonic mean of the move accuracies.
// Calm positions count less, and the harmonic mean punishes single big errors.
export function gameAccuracy(results: MoveResult[], color: "w" | "b"): number {
  // White-POV win% before every move, plus after the last one.
  const wins = results.map((r) =>
    r.color === "w" ? winPercent(toCp(r.before)) : 100 - winPercent(toCp(r.before)),
  );
  const last = results[results.length - 1]!;
  wins.push(last.color === "w" ? winPercent(toCp(last.after)) : 100 - winPercent(toCp(last.after)));

  const windowSize = Math.min(8, Math.max(2, Math.floor(results.length / 10)));
  const weights: number[] = [];
  for (let i = 0; i < results.length; i++) {
    const start = Math.max(0, Math.min(i, wins.length - windowSize));
    const window = wins.slice(start, start + windowSize);
    weights.push(Math.min(12, Math.max(0.5, standardDeviation(window))));
  }

  let weightedSum = 0;
  let weightTotal = 0;
  let inverseSum = 0;
  let count = 0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    if (r.color !== color) continue;
    weightedSum += r.accuracy * weights[i]!;
    weightTotal += weights[i]!;
    inverseSum += 1 / Math.max(1, r.accuracy);
    count++;
  }
  const weighted = weightedSum / weightTotal;
  const harmonic = count / inverseSum;
  return (weighted + harmonic) / 2;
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
