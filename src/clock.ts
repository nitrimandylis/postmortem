// Time per move, from the clock comments chess.com and Lichess put in a PGN: "12. Nf3 {[%clk 0:04:31.5]}".

import { Chess } from "chess.js";

export function pgnHeader(pgn: string, name: string): string {
  return pgn.match(new RegExp(`\\[${name} "([^"]*)"\\]`))?.[1] ?? "";
}

// Seconds spent on every move, or null where the PGN doesn't say (daily games, most pasted ones).
export function moveSeconds(pgn: string): (number | null)[] {
  const game = new Chess();
  game.loadPgn(pgn);
  const comments = new Map(game.getComments().map((c) => [c.fen, c.comment ?? ""])); // keyed by the position after the move
  // "180+2" is 180 seconds plus 2 per move. A plain "600" has no increment.
  const [start, increment] = pgnHeader(pgn, "TimeControl").split("+").map(Number);
  const left: Record<"w" | "b", number | undefined> = { w: start || undefined, b: start || undefined };

  return game.history({ verbose: true }).map((move) => {
    const clock = comments.get(move.after)?.match(/\[%clk (\d+):(\d+):([\d.]+)\]/);
    if (!clock) return null;
    const now = Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
    const before = left[move.color];
    left[move.color] = now;
    if (before === undefined) return null;
    return Math.max(0, Math.round((before - now + (increment || 0)) * 10) / 10);
  });
}

// Which kind of game a time control is, by how long it lasts with 40 moves each.
export type Speed = "bullet" | "blitz" | "rapid" | "daily" | "";
export function speedOf(timeControl: string): Speed {
  if (timeControl.includes("/")) return "daily"; // "1/86400" is one move a day
  const [start, increment] = timeControl.split("+").map(Number);
  if (!start) return "";
  const seconds = start + 40 * (increment || 0);
  if (seconds < 180) return "bullet";
  if (seconds < 600) return "blitz";
  return "rapid";
}

if (import.meta.main) {
  const pgn = '[TimeControl "180+2"]\n\n1. e4 {[%clk 0:03:01]} 1... e5 {[%clk 0:02:58.5]} 2. Nf3 {[%clk 0:02:53]} 2... Nc6';
  console.assert(moveSeconds(pgn).join() === "1,3.5,10,", "time spent counts the increment, a move without a clock is null");
  console.assert(speedOf("60") === "bullet" && speedOf("180+2") === "blitz" && speedOf("600") === "rapid", "speeds");
  console.assert(speedOf("1/86400") === "daily" && speedOf("?") === "", "daily and unknown");
  console.log("clock.ts ok");
}
