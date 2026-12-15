// Usage: bun src/cli.ts game.pgn [--quality fast|normal|deep]
// Prints every move's label, the scorecard and key moments. If game.expected.json sits next to the PGN,
// it also prints chess.com's numbers beside ours.

import { countBookPlies } from "./book";
import { analysePgn, QUALITY, type Quality } from "./analyse";
import { countLabels, gameAccuracy, keyMoments, scoreMoves, toCp, type Label, type MoveInput } from "./score";

const args = process.argv.slice(2);
const pgnPath = args[0];
if (!pgnPath) {
  console.error("usage: bun src/cli.ts game.pgn [--quality fast|normal|deep]");
  process.exit(1);
}
const qualityFlag = args.indexOf("--quality");
const quality = (qualityFlag >= 0 ? args[qualityFlag + 1] : "normal") as Quality;
if (!(quality in QUALITY)) {
  console.error("quality must be fast, normal or deep");
  process.exit(1);
}

// Engine results are cached next to the PGN, so re-scoring (e.g. tuning thresholds) is instant.
const cachePath = pgnPath.replace(/\.pgn$/, `.${quality}.json`);
const cacheFile = Bun.file(cachePath);
const pgn = await Bun.file(pgnPath).text();
let inputs: MoveInput[];
if (await cacheFile.exists()) {
  inputs = await cacheFile.json();
} else {
  inputs = await analysePgn(pgn, quality);
  await Bun.write(cachePath, JSON.stringify(inputs, null, 1));
}
// Book is marked here, not in the engine cache, so older caches pick it up too.
const bookPlies = await countBookPlies(pgn);
for (const m of inputs) m.book = m.ply <= bookPlies;
const results = scoreMoves(inputs);

console.log("\nmove          label        ep loss  before   after");
for (const r of results) {
  const number = r.color === "w" ? `${Math.ceil(r.ply / 2)}.` : `${Math.ceil(r.ply / 2)}...`;
  console.log(
    `${(number + " " + r.san).padEnd(14)}${r.label.padEnd(13)}${r.epLoss.toFixed(3).padStart(7)}` +
      `${String(toCp(r.before)).padStart(8)}${String(toCp(r.after)).padStart(8)}`,
  );
}

const expectedPath = pgnPath.replace(/\.pgn$/, ".expected.json");
const expectedFile = Bun.file(expectedPath);
const expected = (await expectedFile.exists()) ? (await expectedFile.json()).chesscom : null;

const labels: Label[] = [
  "book", "brilliant", "great", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder",
];
for (const color of ["w", "b"] as const) {
  const side = color === "w" ? "white" : "black";
  const ours = countLabels(results, color);
  console.log(`\n${side}: accuracy ${gameAccuracy(results, color).toFixed(1)}` +
    (expected ? `   (chess.com ${expected[side].accuracy})` : ""));
  for (const label of labels) {
    const theirs = expected ? `   chess.com ${expected[side][label]}` : "";
    console.log(`  ${label.padEnd(11)} ${String(ours[label]).padStart(2)}${theirs}`);
  }
}

console.log("\nkey moments:");
for (const r of keyMoments(results)) {
  const number = r.color === "w" ? `${Math.ceil(r.ply / 2)}.` : `${Math.ceil(r.ply / 2)}...`;
  console.log(`  ${number} ${r.san}  ${r.label}, lost ${(r.epLoss * 100).toFixed(0)}% expected points`);
}
process.exit(0);
