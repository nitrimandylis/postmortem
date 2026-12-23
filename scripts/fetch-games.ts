// Usage: bun scripts/fetch-games.ts [games per rating band]
// Downloads chess.com games that already have a Game Review accuracy, for tuning src/score.ts.
// Uses only the public API. One game per player, spread over rating bands, saved in calibration/ (gitignored).
// calibration/games.json lists them: { file, white, black } with chess.com's accuracy for each side.

import { mkdir } from "node:fs/promises";

const API = "https://api.chess.com/pub";
const BANDS = [0, 800, 1200, 1600, 2000, 4000]; // band i runs from BANDS[i] up to BANDS[i + 1]
const COUNTRIES = ["GR", "PT", "IE", "NZ", "FI", "CZ"];
const perBand = Number(process.argv[2]) || 40;
const folder = new URL("../calibration/", import.meta.url).pathname;

type Player = { username: string; rating: number };
type ApiGame = {
  url: string; pgn?: string; rules: string; rated: boolean; time_class: string;
  white: Player; black: Player; accuracies?: { white: number; black: number };
};

async function getJson(url: string): Promise<any> {
  const response = await fetch(url);
  if (!response.ok) return null;
  return response.json();
}

function shuffle(names: string[]): string[] {
  for (let i = names.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const swap = names[i]!;
    names[i] = names[j]!;
    names[j] = swap;
  }
  return names;
}

function bandOf(rating: number): number {
  let band = 0;
  while (rating >= BANDS[band + 1]!) band++;
  return band;
}

function usable(game: ApiGame): boolean {
  if (!game.accuracies || !game.pgn || !game.rated) return false;
  if (game.rules !== "chess" || game.time_class === "daily") return false;
  if (Math.abs(game.white.rating - game.black.rating) > 300) return false;
  return / 10\. /.test(game.pgn); // at least 10 moves
}

await mkdir(folder, { recursive: true });

// Players to look through: strangers from a few countries, plus titled players for the top band.
let names: string[] = [];
for (const country of COUNTRIES) {
  const list = await getJson(`${API}/country/${country}/players`);
  names.push(...shuffle(list?.players ?? []).slice(0, 1500));
}
const titled = await getJson(`${API}/titled/NM`);
names = shuffle([...names, ...shuffle(titled?.players ?? []).slice(0, 150)]);

const counts = [0, 0, 0, 0, 0];
const seen = new Set<string>();
const list: { file: string; rating: number; white: number; black: number }[] = [];
let looked = 0;

for (const name of names) {
  if (counts.every((n) => n >= perBand)) break;
  looked++;
  if (looked % 100 === 0) console.log(`${looked} players, games per band: ${counts.join(" ")}`);

  const archives: string[] = (await getJson(`${API}/player/${name}/games/archives`))?.archives ?? [];
  const newest = archives.at(-1);
  if (!newest || Number(newest.split("/").at(-2)) < 2025) continue; // not active lately
  const games: ApiGame[] = (await getJson(newest))?.games ?? [];

  const game = games.find((g) => usable(g) && !seen.has(g.url) &&
    counts[bandOf((g.white.rating + g.black.rating) / 2)]! < perBand);
  if (!game) continue;
  seen.add(game.url);
  const rating = (game.white.rating + game.black.rating) / 2;
  counts[bandOf(rating)]!++;
  const file = `${game.url.split("/").at(-1)}.pgn`;
  await Bun.write(folder + file, game.pgn!);
  list.push({ file, rating, white: game.accuracies!.white, black: game.accuracies!.black });
  await Bun.write(folder + "games.json", JSON.stringify(list, null, 1));
}
console.log(`done: ${list.length} games from ${looked} players, per band: ${counts.join(" ")}`);
