// The engine for positions you reach yourself on the board: engine lines you step through, moves you try.
// One Stockfish stays running for this, so an answer takes a fraction of a second.

import { Chess, type Move } from "chess.js";
import { Engine, requireProgram, type Line } from "./engine";

// One move of a line, with the position after it, so the page can show it without knowing any chess rules.
export type Step = {
  san: string;
  from: string;
  to: string;
  promotion?: string; // "q", "r", "b" or "n"
  color: "w" | "b";
  number: number; // the move number, e.g. 12
  fen: string; // after the move
};

// The move number a FEN ends with: "... w KQkq - 0 12" -> 12.
export function moveNumber(fen: string): number {
  return Number(fen.split(" ")[5]);
}

export function toStep(move: Move): Step {
  return {
    san: move.san, from: move.from, to: move.to, promotion: move.promotion,
    color: move.color, number: moveNumber(move.before), fen: move.after,
  };
}

// An engine line (["g1f3", "b8c6"]) as steps. Stops at the first move that doesn't fit the position.
export function lineSteps(fen: string, uciMoves: string[], howMany: number): Step[] {
  const chess = new Chess(fen);
  const steps: Step[] = [];
  for (const uci of uciMoves.slice(0, howMany)) {
    try {
      steps.push(toStep(chess.move(uci)));
    } catch {
      break;
    }
  }
  return steps;
}

export function legalMoves(fen: string): Step[] {
  return new Chess(fen).moves({ verbose: true }).map(toStep);
}

let engine: Engine | null = null;
let queue: Promise<unknown> = Promise.resolve(); // the engine answers one question at a time
let newest = 0; // number of the last skippable question

async function ask(fen: string, nodes: number): Promise<Line> {
  try {
    if (!engine) {
      requireProgram("stockfish");
      engine = new Engine();
      await engine.start(1, 64);
    }
    return (await engine.analyse(fen, nodes, 1))[0]!;
  } catch (error) {
    engine = null; // it crashed: the next question starts a new one
    throw error;
  }
}

// The engine's verdict on a position, from the side to move's point of view.
// With `skippable`, a question that is still waiting when a newer one arrives is dropped and answers null:
// stepping quickly through a line should not leave a pile of old positions to search.
export async function evaluate(fen: string, nodes: number, skippable: boolean): Promise<Line | null> {
  const position = new Chess(fen); // throws on a FEN that makes no sense, before it reaches the engine
  if (position.isCheckmate()) return { score: { mate: -1 }, moves: [] };
  if (position.isDraw()) return { score: { cp: 0 }, moves: [] };

  const number = skippable ? ++newest : 0;
  const run = queue.then(() => (skippable && number !== newest ? null : ask(fen, nodes)));
  queue = run.catch(() => {}); // a failed question must not block the next one
  return run;
}

if (import.meta.main) {
  const start = new Chess().fen();
  console.assert(legalMoves(start).length === 20, "20 first moves");
  console.assert(lineSteps(start, ["e2e4", "e7e5", "e4e5"], 9).map((s) => s.san).join(" ") === "e4 e5", "stops at an illegal move");
  const promotions = legalMoves("8/P6k/8/8/8/8/8/K7 w - - 0 60").filter((s) => s.to === "a8");
  console.assert(promotions.map((s) => s.promotion).sort().join("") === "bnqr", "four promotions");
  const mated = await evaluate("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", 1000, false);
  console.assert(mated !== null && "mate" in mated.score && mated.score.mate === -1, "fool's mate is lost for White");
  const answers = await Promise.all([evaluate(start, 50_000, true), evaluate(legalMoves(start)[0]!.fen, 50_000, true)]);
  console.assert(answers[0] === null && answers[1] !== null, "only the newest question is answered");
  console.log("live.ts ok");
  process.exit(0);
}
