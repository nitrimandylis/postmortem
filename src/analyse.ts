// Glue: plays through a PGN, asks the engine about every position, hands the numbers to score.ts.

import { Chess } from "chess.js";
import { Engine, type Score } from "./engine";
import type { MoveInput } from "./score";

const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

// Material of `color` minus material of the other side.
function materialBalance(chess: Chess, color: "w" | "b"): number {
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

export type AnalyseOptions = { depth: number; threads: number; hashMb: number };

export async function analysePgn(pgn: string, options: AnalyseOptions): Promise<MoveInput[]> {
  const game = new Chess();
  game.loadPgn(pgn);
  const headers = game.getHeaders();
  const rating = {
    w: Number(headers.WhiteElo) || 1500,
    b: Number(headers.BlackElo) || 1500,
  };
  const history = game.history({ verbose: true });

  const engine = new Engine();
  await engine.start(options.threads, options.hashMb);
  await engine.newGame();

  // Evaluate every position once: before move 1, after move 1, ... after the last move.
  const fens = [history[0]!.before, ...history.map((m) => m.after)];
  const evaluations = [];
  for (const fen of fens) {
    const position = new Chess(fen);
    if (position.isCheckmate()) {
      evaluations.push([{ score: { mate: -1 } as Score, moves: [] }]); // side to move is mated
    } else if (position.isDraw() || position.isStalemate()) {
      evaluations.push([{ score: { cp: 0 } as Score, moves: [] }]);
    } else {
      evaluations.push(await engine.analyse(fen, options.depth));
    }
    process.stderr.write(`\ranalysed ${evaluations.length}/${fens.length}`);
  }
  process.stderr.write("\n");
  engine.quit();

  const moves: MoveInput[] = [];
  for (let i = 0; i < history.length; i++) {
    const move = history[i]!;
    const beforeLines = evaluations[i]!;
    const afterLines = evaluations[i + 1]!;
    const playedUci = move.from + move.to + (move.promotion ?? "");

    // A checkmated side to move is "mate 0"; from the mover's side that is a won game.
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
      secondBest: beforeLines[1]?.score ?? null,
      after,
      sacrificed: isSacrifice(move.before, playedUci, afterLines[0]!.moves, move.color),
    });
  }
  return moves;
}
