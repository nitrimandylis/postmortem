// Usage: bun scripts/diff.ts [--quality fast|normal|deep]
// Compares our labels and accuracy with chess.com's on every fixture that has a .expected.json,
// then adds up the differences per label, so it shows which labels run high or low.
// Engine results are cached next to each PGN (see analyseFile), so only the first run is slow.

import { Glob } from "bun";
import { analyseFile, forcedMoves, QUALITY, type Quality } from "../src/analyse";
import { countBookPlies } from "../src/book";
import { countLabels, gameAccuracy, scoreMoves, type Label } from "../src/score";

const LABELS: Label[] = ["book", "brilliant", "great", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder"];

const args = process.argv.slice(2);
const qualityFlag = args.indexOf("--quality");
const quality = (qualityFlag >= 0 ? args[qualityFlag + 1] : "normal") as Quality;
if (!(quality in QUALITY)) {
  console.error("quality must be fast, normal or deep");
  process.exit(1);
}

const folder = new URL("../fixtures/", import.meta.url).pathname;
const expectedFiles = [...new Glob("*.expected.json").scanSync(folder)].sort();

// Running totals over every fixture and side: ours minus chess.com's (signed), and the size of each miss.
const signed: Record<string, number> = {};
const absolute: Record<string, number> = {};
let accuracySigned = 0;
let accuracyAbsolute = 0;
let sides = 0;

// "+2", "-1", "0"
function withSign(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

for (const name of expectedFiles) {
  const expected = await Bun.file(folder + name).json();
  const pgnPath = folder + expected.game;
  const { pgn, inputs } = await analyseFile(pgnPath, quality);
  const bookPlies = await countBookPlies(pgn);
  const forced = forcedMoves(pgn);
  for (const m of inputs) {
    m.book = m.ply <= bookPlies;
    m.forced = forced[m.ply - 1];
  }
  const results = scoreMoves(inputs);

  console.log(`\n${expected.game}`);
  console.log(`  ${"label".padEnd(11)}  white  ours/cc   black  ours/cc`);
  const ours = { white: countLabels(results, "w"), black: countLabels(results, "b") };
  for (const label of LABELS) {
    let line = `  ${label.padEnd(11)}`;
    for (const side of ["white", "black"] as const) {
      const mine = ours[side][label];
      const theirs = expected.chesscom[side][label];
      const difference = mine - theirs;
      signed[label] = (signed[label] ?? 0) + difference;
      absolute[label] = (absolute[label] ?? 0) + Math.abs(difference);
      const flag = difference === 0 ? "" : withSign(difference);
      line += `  ${String(mine).padStart(5)}/${String(theirs).padEnd(3)} ${flag.padEnd(4)}`;
    }
    console.log(line);
  }
  let accuracyLine = `  ${"accuracy".padEnd(11)}`;
  for (const side of ["white", "black"] as const) {
    const mine = gameAccuracy(results, side === "white" ? "w" : "b");
    const theirs = expected.chesscom[side].accuracy;
    accuracySigned += mine - theirs;
    accuracyAbsolute += Math.abs(mine - theirs);
    accuracyLine += `  ${mine.toFixed(1).padStart(5)}/${theirs.toFixed(1).padEnd(5)}`;
    sides++;
  }
  console.log(accuracyLine);
}

console.log(`\ntotal over ${expectedFiles.length} games (${sides} sides), ours minus chess.com:`);
console.log(`  ${"label".padEnd(11)}  signed  missed by`);
for (const label of LABELS) {
  console.log(`  ${label.padEnd(11)}  ${withSign(signed[label] ?? 0).padStart(6)}  ${String(absolute[label] ?? 0).padStart(9)}`);
}
console.log(`  ${"accuracy".padEnd(11)}  ${withSign(Number((accuracySigned / sides).toFixed(1))).padStart(6)}  ${(accuracyAbsolute / sides).toFixed(1).padStart(9)}   (average per side)`);
process.exit(0);
