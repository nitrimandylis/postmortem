// Glue: plays through a PGN, asks the engine about every position, hands the numbers to score.ts.

import { Chess, type Move } from "chess.js";
import { availableParallelism } from "node:os";
import { countBookPlies } from "./book";
import { Engine, requireProgram, type Line, type Score } from "./engine";
import type { MoveInput } from "./score";

const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Material of `color` minus material of the other side.
export function materialBalance(chess: Chess, color: "w" | "b"): number {
  let balance = 0;
  for (const row of chess.board()) {
    for (const square of row) {
      if (!square) continue;
      const value = PIECE_VALUE[square.type]!;
      balance += square.color === color ? value : -value;
    }
  }
  return balance;
}

function flip(score: Score): Score {
  return "cp" in score ? { cp: -score.cp } : { mate: -score.mate };
}

// How much material the side to move wins by capturing on this square, if both sides keep taking there,
// always with their cheapest piece, and stop when going on would lose material.
function captureGain(chess: Chess, square: string): number {
  const captures = chess.moves({ verbose: true }).filter((m) => m.to === square && m.captured);
  if (captures.length === 0) return 0;
  captures.sort((a, b) => PIECE_VALUE[a.piece]! - PIECE_VALUE[b.piece]!);
  const capture = captures[0]!;

  let won = PIECE_VALUE[capture.captured!]!;
  if (capture.promotion) won += PIECE_VALUE[capture.promotion]! - 1; // the pawn became a bigger piece
  chess.move(capture);
  won -= captureGain(chess, square); // what the other side wins back
  chess.undo();
  return Math.max(0, won); // nobody has to capture
}

// The most material the side to move can win with one round of captures. Loose pawns don't count.
function hangingMaterial(fen: string): number {
  const chess = new Chess(fen);
  const squares = new Set<string>();
  for (const m of chess.moves({ verbose: true })) {
    if (m.captured && m.captured !== "p") squares.add(m.to);
  }
  let most = 0;
  for (const square of squares) most = Math.max(most, captureGain(chess, square));
  return most;
}

// The same position with the other side to move, to see what was already hanging before a move.
function passTurn(fen: string): string {
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  parts[3] = "-"; // no en passant after a pass
  return parts.join(" ");
}

type Exchange = {
  captured: number; // value of the piece the move took, 0 if none
  hanging: number; // material the opponent can win right after the move
  sacrificed: boolean;
};

// What a move takes and what it leaves to be taken.
// A sacrifice leaves more than it took, by choice: king moves, pawn moves and getting out of check don't count,
// and neither does a quiet move that leaves a piece hanging which was hanging already.
function exchangeOf(move: Move): Exchange {
  const captured = move.captured ? PIECE_VALUE[move.captured]! : 0;
  const hanging = hangingMaterial(move.after);
  const byChoice = move.piece !== "k" && move.piece !== "p" && !new Chess(move.before).inCheck();
  let sacrificed = false;
  if (byChoice && hanging > captured) {
    sacrificed = captured > 0 || hanging > hangingMaterial(passTurn(move.before));
  }
  return { captured, hanging, sacrificed };
}

// Adds everything the scorer needs that comes from the moves alone, not from the engine.
// Kept out of the cached engine results, so changing these rules never needs a new analysis.
export async function addMoveFacts(pgn: string, inputs: MoveInput[]) {
  const game = new Chess();
  game.loadPgn(pgn);
  const history = game.history({ verbose: true });
  const bookPlies = await countBookPlies(pgn);
  const forced = forcedMoves(pgn);
  for (const m of inputs) {
    const exchange = exchangeOf(history[m.ply - 1]!);
    m.book = m.ply <= bookPlies;
    m.forced = forced[m.ply - 1];
    m.sacrificed = exchange.sacrificed;
    m.winsMaterial = exchange.captured > exchange.hanging;
  }
}

// For every move of the game: was it the only legal one?
export function forcedMoves(pgn: string): boolean[] {
  const game = new Chess();
  game.loadPgn(pgn);
  return game.history({ verbose: true }).map((move) => new Chess(move.before).moves().length === 1);
}

// Budgets in nodes (positions searched) per position. ~1M nodes is about 1 s on one core.
export const QUALITY = { fast: 300_000, normal: 1_000_000, deep: 3_000_000 } as const;
export type Quality = keyof typeof QUALITY;

// Evaluate many positions at once: one single-threaded Stockfish per CPU core, each pulling the next
// position from a shared counter. Separate processes scale better than one engine with many threads.
// (JavaScript runs one function at a time, so `next++` can't be grabbed twice.)
// `report` is told how far along we are after every position, e.g. "pass 1 12/57".
// `stop` is asked before every position; once it says true, the analysis ends with a Stopped error.
type Options = {
  report?: (progress: string) => void;
  workers?: number; // how many Stockfish at once, all cores but one if left out
  stop?: () => boolean;
};
export class Stopped extends Error {}

async function evaluateAll(fens: string[], nodes: number, multipv: number, label: string, options: Options): Promise<Line[][]> {
  requireProgram("stockfish");
  const results: Line[][] = new Array(fens.length);
  const workers = options.workers ?? Math.max(1, availableParallelism() - 1);
  let next = 0;
  let done = 0;

  async function worker() {
    const engine = new Engine();
    try {
      await engine.start(1, 64);
      while (next < fens.length) {
        if (options.stop?.()) throw new Stopped();
        const i = next++;
        const position = new Chess(fens[i]!);
        if (position.isCheckmate()) {
          results[i] = [{ score: { mate: -1 }, moves: [] }]; // side to move is mated
        } else if (position.isDraw()) {
          results[i] = [{ score: { cp: 0 }, moves: [] }];
        } else {
          results[i] = await engine.analyse(fens[i]!, nodes, multipv);
        }
        done++;
        options.report?.(`${label} ${done}/${fens.length}`);
      }
    } finally {
      engine.quit(); // also when stopped or failed, or the process would stay behind
    }
  }

  const running = [];
  for (let w = 0; w < workers; w++) running.push(worker());
  await Promise.all(running);
  return results;
}

export async function analysePgn(pgn: string, quality: Quality, options: Options = {}): Promise<MoveInput[]> {
  const game = new Chess();
  game.loadPgn(pgn);
  const headers = game.getHeaders();
  const rating = {
    w: Number(headers.WhiteElo) || 1500,
    b: Number(headers.BlackElo) || 1500,
  };
  const history = game.history({ verbose: true });
  const nodes = QUALITY[quality];

  // Pass 1: the best line for every position (before move 1, after move 1, ... after the last move).
  const fens = [history[0]!.before, ...history.map((m) => m.after)];
  const evaluations = await evaluateAll(fens, nodes, 1, "pass 1", options);

  const moves: MoveInput[] = [];
  for (let i = 0; i < history.length; i++) {
    const move = history[i]!;
    const beforeLines = evaluations[i]!;
    const afterLines = evaluations[i + 1]!;
    const playedUci = move.from + move.to + (move.promotion ?? "");

    // A checkmated side to move is "mate -1"; from the mover's side that is a won game.
    const afterPosition = new Chess(move.after);
    const after: Score = afterPosition.isCheckmate() ? { mate: 1 } : flip(afterLines[0]!.score);

    moves.push({
      ply: i + 1,
      san: move.san,
      color: move.color,
      rating: rating[move.color],
      // A forced move (the only legal one) can't be wrong, whatever the evals say.
      playedBest:
        beforeLines[0]!.moves[0] === playedUci ||
        afterPosition.isCheckmate() ||
        new Chess(move.before).moves().length === 1,
      before: beforeLines[0]!.score,
      secondBest: null,
      after,
      bestLine: beforeLines[0]!.moves.slice(0, 10),
      replyLine: afterLines[0]!.moves.slice(0, 10),
    });
  }

  // Pass 2: the second-best line, only where Great is possible (you played the best move).
  const needSecond = moves.filter((m) => m.playedBest);
  const secondLines = await evaluateAll(
    needSecond.map((m) => history[m.ply - 1]!.before), nodes, 2, "pass 2", options,
  );
  for (let j = 0; j < needSecond.length; j++) {
    needSecond[j]!.secondBest = secondLines[j]![1]?.score ?? null;
  }
  return moves;
}

// Engine results for a PGN file, cached next to it as game.<quality>.json, so re-scoring
// (e.g. while tuning thresholds) is instant. Used by the CLI and scripts/diff.ts.
export async function analyseFile(pgnPath: string, quality: Quality): Promise<{ pgn: string; inputs: MoveInput[] }> {
  const pgn = await Bun.file(pgnPath).text();
  const cachePath = pgnPath.replace(/\.pgn$/, `.${quality}.json`);
  const cacheFile = Bun.file(cachePath);
  if (await cacheFile.exists()) return { pgn, inputs: await cacheFile.json() };
  const inputs = await analysePgn(pgn, quality, { report: (text) => process.stderr.write(`\r${text}`) });
  process.stderr.write("\n");
  await Bun.write(cachePath, JSON.stringify(inputs, null, 1));
  return { pgn, inputs };
}

if (import.meta.main) {
  // 3. Qxf7+ leaves Black one legal move: taking the queen. Every other move here had a choice.
  const forced = forcedMoves("1. e4 e5 2. Qh5 Nc6 3. Qxf7+ Kxf7");
  console.assert(forced.join() === "false,false,false,false,false,true", "only 3...Kxf7 is forced");

  const lastExchange = (pgn: string) => {
    const game = new Chess();
    game.loadPgn(pgn);
    return exchangeOf(game.history({ verbose: true }).at(-1)!);
  };
  const greekGift = "1. e4 e6 2. d4 d5 3. Nc3 Nf6 4. e5 Nfd7 5. Nf3 Be7 6. Bd3 O-O 7. Bxh7+";
  console.assert(lastExchange(greekGift).sacrificed, "Bxh7+ gives a bishop for a pawn");
  console.assert(!lastExchange("1. e4 d5 2. exd5 Qxd5 3. Nc3 Nf6 4. Nxd5").sacrificed, "taking a queen is no sacrifice");
  console.assert(!lastExchange("1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Bxc6").sacrificed, "an even trade is no sacrifice");
  console.assert(!lastExchange("1. e4 e5 2. Nf3 a6 3. Bxa6 h6 4. O-O").sacrificed, "castling with the bishop already hanging is no sacrifice");
  console.log("analyse.ts ok");
}
