// Usage: bun scripts/labels.ts [--quality fast|normal|deep]
// Compares our label for every single move with the label chess.com gave it, on published games.
// "found" = how many of chess.com's labels we also gave. "right" = how many of ours chess.com agrees with.
// The first run downloads the games into calibration/ (gitignored) and analyses them, about 10 s each at "fast".
// The two sources are not ours to republish, so none of their data is committed. Commits are pinned below.

import { Chess } from "chess.js";
import { mkdir } from "node:fs/promises";
import { analyseFile, forcedMoves, QUALITY, type Quality } from "../src/analyse";
import { countBookPlies } from "../src/book";
import { scoreMoves, type Label, type MoveResult } from "../src/score";

const LABELS: Label[] = ["book", "brilliant", "great", "best", "excellent", "good", "inaccuracy", "mistake", "miss", "blunder"];
const FOLDER = new URL("../calibration/", import.meta.url).pathname;

export type LabelledMove = { game: string; ours: MoveResult; theirs: string }; // theirs: a Label, or "forced"

async function download(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return response;
}

// Saves a game as <id>.pgn and chess.com's labels, one per ply, as <id>.labels.json.
async function saveGame(folder: string, id: string, pgn: string, labels: string[]) {
  const game = new Chess();
  game.loadPgn(pgn);
  if (game.history().length !== labels.length) throw new Error(`${id}: ${game.history().length} moves but ${labels.length} labels`);
  // Keep a PGN that is already there: its engine results were made from it.
  if (!(await Bun.file(`${folder}${id}.pgn`).exists())) await Bun.write(`${folder}${id}.pgn`, pgn);
  await Bun.write(`${folder}${id}.labels.json`, JSON.stringify(labels));
}

// ---------- titled players: github.com/Dash1971/open-brilly-finder ----------

const TITLED = "https://raw.githubusercontent.com/Dash1971/open-brilly-finder/2b9ce539d27187beb23a8a7f785713da0e1e903f/studies/";
const TITLED_GAMES = 80; // of 1,005
const TITLED_SKIP = "162824227907"; // chess.com's API has no accuracy for it, so it was left out of the first run

async function downloadTitled(folder: string) {
  console.log("downloading the titled games (about 24 MB)");
  const zipped = await (await download(TITLED + "brilliant-exchange-2026-11-22/data/chesscom-review-moves.csv.gz")).arrayBuffer();
  const rows = new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(zipped))).trim().split("\n").slice(1);

  // Columns: game_id, ply, uci, chesscom_class, ...
  const labelsOf: Record<string, string[]> = {};
  for (const row of rows) {
    const [id, ply, , theirs] = row.split(",");
    let label = theirs!;
    // This set has the two names the wrong way round: its "miss" rows are the moves that throw the game away.
    if (theirs === "miss") label = "blunder";
    if (theirs === "blunder") label = "miss";
    labelsOf[id!] ??= [];
    labelsOf[id!]![Number(ply) - 1] = label;
  }

  // Sorting by hash is a shuffle that comes out the same on every run.
  const ids = Object.keys(labelsOf).filter((id) => id !== TITLED_SKIP);
  ids.sort((a, b) => (Bun.hash(a) < Bun.hash(b) ? -1 : 1));
  const chosen = new Set(ids.slice(0, TITLED_GAMES));

  const file = "brilliant-selective-2026-11-06/data/seven-accounts-last-12-months-chesscom-brilliants.pgn";
  const pgns = (await (await download(TITLED + file)).text()).split(/\n(?=\[Event )/);
  for (const pgn of pgns) {
    const id = pgn.match(/\[Link ".*\/(\d+)/)?.[1];
    if (id && chosen.has(id)) await saveGame(folder, id, pgn, labelsOf[id]!);
  }
}

// ---------- low-rated players: github.com/carlopognant-spec/ChessProfessor ----------

const LOW_COMMIT = "6004046e4d3b571790270c5dc71da340035959ff";
const LOW = "carlopognant-spec/ChessProfessor";

const ITALIAN: Record<string, string> = {
  "Libro": "book", "Geniale": "brilliant", "Grande": "great", "Migliore": "best", "Ottima": "excellent", "Buona": "good",
  "Imprecisione": "inaccuracy", "Errore": "mistake", "Mossa mancata": "miss", "Errore grave": "blunder", "Forzata": "forced",
};

async function downloadLow(folder: string) {
  console.log("downloading the low-rated games");
  const list = await (await download(`https://api.github.com/repos/${LOW}/git/trees/${LOW_COMMIT}?recursive=1`)).json() as { tree: { path: string }[] };
  for (const { path } of list.tree) {
    if (!path.endsWith("/riferimento.json")) continue;
    if (path.includes("/Storiche/")) continue; // two master games from the 1800s, no ratings
    const game = await (await download(`https://raw.githubusercontent.com/${LOW}/${LOW_COMMIT}/${encodeURI(path)}`)).json() as
      { pgn: string; annotations: { ply: number; category: string }[] };
    const labels: string[] = [];
    for (const { ply, category } of game.annotations) {
      const label = ITALIAN[category];
      if (!label) throw new Error(`${path}: unknown label "${category}"`);
      labels[ply - 1] = label;
    }
    await saveGame(folder, path.split("/").at(-2)!, game.pgn, labels);
  }
}

// ---------- comparing ----------

const SETS = {
  titled: { title: "titled players", games: TITLED_GAMES, get: downloadTitled },
  low: { title: "low-rated players (390-830)", games: 16, get: downloadLow },
};

// Every move of a set with both labels. Downloads and analyses whatever is missing.
export async function loadSet(name: keyof typeof SETS, quality: Quality): Promise<LabelledMove[]> {
  const folder = `${FOLDER}${name}/`;
  await mkdir(folder, { recursive: true });
  const listGames = () => [...new Bun.Glob("*.labels.json").scanSync(folder)].sort();
  if (listGames().length < SETS[name].games) await SETS[name].get(folder);

  const moves: LabelledMove[] = [];
  for (const file of listGames()) {
    const game = file.replace(".labels.json", "");
    const labels: string[] = await Bun.file(folder + file).json();
    const { pgn, inputs } = await analyseFile(`${folder}${game}.pgn`, quality);
    const bookPlies = await countBookPlies(pgn);
    const forced = forcedMoves(pgn);
    for (const m of inputs) {
      m.book = m.ply <= bookPlies;
      m.forced = forced[m.ply - 1];
    }
    for (const ours of scoreMoves(inputs)) moves.push({ game, ours, theirs: labels[ours.ply - 1]! });
  }
  return moves;
}

function percent(part: number, whole: number): string {
  return whole === 0 ? "-" : `${Math.round((100 * part) / whole)}%`;
}

export function printAgreement(title: string, moves: LabelledMove[]) {
  // Forced moves have no label to get right.
  const counted = moves.filter((m) => !m.ours.forced && m.theirs !== "forced");
  const games = new Set(moves.map((m) => m.game)).size;
  const agreed = counted.filter((m) => m.ours.label === m.theirs).length;
  console.log(`\n${title}: ${games} games, ${counted.length} moves, same label on ${percent(agreed, counted.length)}`);
  console.log(`  ${"label".padEnd(11)} chess.com   ours   same   found   right`);
  for (const label of LABELS) {
    const theirs = counted.filter((m) => m.theirs === label).length;
    const ours = counted.filter((m) => m.ours.label === label).length;
    const same = counted.filter((m) => m.theirs === label && m.ours.label === label).length;
    console.log(`  ${label.padEnd(11)} ${String(theirs).padStart(9)} ${String(ours).padStart(6)} ${String(same).padStart(6)}` +
      ` ${percent(same, theirs).padStart(7)} ${percent(same, ours).padStart(7)}`);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const qualityFlag = args.indexOf("--quality");
  const quality = (qualityFlag >= 0 ? args[qualityFlag + 1] : "fast") as Quality;
  if (!(quality in QUALITY)) {
    console.error("quality must be fast, normal or deep");
    process.exit(1);
  }
  for (const name of ["titled", "low"] as const) {
    printAgreement(SETS[name].title, await loadSet(name, quality));
  }
  process.exit(0);
}
