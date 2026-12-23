// Glue: plays through a PGN, asks the engine about every position, hands the numbers to score.ts.

import { Chess } from "chess.js";
import { availableParallelism } from "node:os";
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

// A sacrifice: after the move and the engine's best 4 replies, the mover is down 2+ points of material
// compared with before the move. 4 plies lets normal trades finish before we count.
function isSacrifice(fenBefore: string, playedUci: string, replyLine: string[], color: "w" | "b"): boolean {
  const chess = new Chess(fenBefore);
  const balanceBefore = materialBalance(chess, color);
  chess.move(playedUci);
  for (const uci of replyLine.slice(0, 4)) {
    try {
      chess.move(uci);
    } catch {
      break;
    }
  }
  return materialBalance(chess, color) <= balanceBefore - 2;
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
type Report = (progress: string) => void;

async function evaluateAll(fens: string[], nodes: number, multipv: number, label: string, report?: Report): Promise<Line[][]> {
  requireProgram("stockfish");
  const results: Line[][] = new Array(fens.length);
  const workers = Math.max(1, availableParallelism() - 1);
  let next = 0;
  let done = 0;

  async function worker() {
    const engine = new Engine();
    await engine.start(1, 64);
    while (next < fens.length) {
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
      process.stderr.write(`\r${label} ${done}/${fens.length}`);
      report?.(`${label} ${done}/${fens.length}`);
    }
    engine.quit();
  }

  const running = [];
  for (let w = 0; w < workers; w++) running.push(worker());
  await Promise.all(running);
  process.stderr.write("\n");
  return results;
}

export async function analysePgn(pgn: string, quality: Quality, report?: Report): Promise<MoveInput[]> {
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
  const evaluations = await evaluateAll(fens, nodes, 1, "pass 1", report);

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
      sacrificed: isSacrifice(move.before, playedUci, afterLines[0]!.moves, move.color),
      bestLine: beforeLines[0]!.moves.slice(0, 10),
      replyLine: afterLines[0]!.moves.slice(0, 10),
    });
  }

  // Pass 2: the second-best line, only where Great or Brilliant are possible
  // (you played the best move, or sacrificed material). Everywhere else it isn't needed.
  const needSecond = moves.filter((m) => m.playedBest || m.sacrificed);
  const secondLines = await evaluateAll(
    needSecond.map((m) => history[m.ply - 1]!.before), nodes, 2, "pass 2", report,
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
  const inputs = await analysePgn(pgn, quality);
  await Bun.write(cachePath, JSON.stringify(inputs, null, 1));
  return { pgn, inputs };
}

if (import.meta.main) {
  // 3. Qxf7+ leaves Black one legal move: taking the queen. Every other move here had a choice.
  const forced = forcedMoves("1. e4 e5 2. Qh5 Nc6 3. Qxf7+ Kxf7");
  console.assert(forced.join() === "false,false,false,false,false,true", "only 3...Kxf7 is forced");
  console.log("analyse.ts ok");
}
