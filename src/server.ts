// The local web app. Run `bun src/server.ts`, then open http://localhost:4747
// Serves app.html and the JSON routes below: game lists (chess.com, Lichess, pasted PGNs),
// one game's review, one move explained, and the settings the server needs.

import { Chess } from "chess.js";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { addMoveFacts, analysePgn, materialBalance, QUALITY, Stopped, type Quality } from "./analyse";
import { openingName } from "./book";
import { moveSeconds, pgnHeader, speedOf } from "./clock";
import { requireProgram, type Score } from "./engine";
import { evaluate, legalMoves, lineSteps, moveNumber, toStep } from "./live";
import { countLabels, expectedPoints, gameAccuracy, keyMoments, labelFromLoss, playedLike, scoreMoves, toCp, type MoveInput } from "./score";

const PORT = 4747;
// Everything the app saves lives here. The desktop app points it at its own data folder (see desktop.ts).
// games/ holds engine results and the games they belong to (the part "Clear cache" deletes).
// settings.json, pasted.json and explanations.json sit beside it.
const DATA = process.env.POSTMORTEM_CACHE ?? `${import.meta.dir}/../cache/`;
const GAMES_DIR = `${DATA}games/`;
const SETTINGS_FILE = `${DATA}settings.json`;
const PASTED_FILE = `${DATA}pasted.json`;
const EXPLANATIONS_FILE = `${DATA}explanations.json`;

// Things only the desktop app can do. desktop.ts fills this in, in the browser version it stays null.
type Desktop = {
  checkForUpdates: (() => Promise<string>) | null;
  openLink: ((url: string) => void) | null; // in the default browser
  copyText: ((text: string) => void) | null;
};
export const desktop: Desktop = { checkForUpdates: null, openLink: null, copyText: null };

// ---------- settings ----------
// Only the settings the server needs. The rest (colors, sound, size...) live in the page.

type Settings = {
  quality: Quality; // how hard the engine looks at each position
  rating: number | null; // "judge moves as a ___ player", null = use the players' own ratings
  updates: boolean; // the desktop app checks for a new release on launch
  background: boolean; // analyse the newest games without being asked
};
const DEFAULT_SETTINGS: Settings = { quality: "fast", rating: null, updates: true, background: true };

async function readSettings(): Promise<Settings> {
  try {
    return { ...DEFAULT_SETTINGS, ...(await Bun.file(SETTINGS_FILE).json()) };
  } catch {
    return { ...DEFAULT_SETTINGS }; // no file yet, or a broken one
  }
}

// Checks every field, since this comes from the page.
async function saveSettings(input: any): Promise<Settings> {
  const settings = await readSettings();
  if (input.quality !== undefined) {
    if (!(input.quality in QUALITY)) throw new Error("Quality must be fast, normal or deep");
    settings.quality = input.quality;
  }
  if (input.rating !== undefined) {
    if (input.rating !== null && !(Number.isInteger(input.rating) && input.rating >= 100 && input.rating <= 3500)) {
      throw new Error("Rating must be a whole number from 100 to 3500");
    }
    settings.rating = input.rating;
  }
  if (input.updates !== undefined) settings.updates = Boolean(input.updates);
  if (input.background !== undefined) settings.background = Boolean(input.background);
  if (!settings.background) waiting = [];
  await Bun.write(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  return settings;
}

// ---------- games, from any site ----------

type Side = { name: string; rating: number };
type Site = "chesscom" | "lichess" | "pgn";
// One game, whatever site it came from. Reviews look games up by id, so the page never sends us a file name.
type Entry = {
  pgn: string;
  site: Site;
  white: Side;
  black: Side;
  you: "w" | "b";
  outcome: string; // "Won by resignation", from your side
  timeControl: string; // "10 min", "3+2", "daily", or "" when unknown
  date: string; // "Dec 21", or "" when unknown
  ended: number; // when it ended, in milliseconds, or 0 when unknown
};
const known = new Map<string, Entry>();

// One row of the sidebar list.
function row(id: string, entry: Entry, accuracy: number | null) {
  const opponent = entry.you === "w" ? entry.black.name : entry.white.name;
  return {
    id, opponent, outcome: entry.outcome, date: entry.date, accuracy,
    color: entry.you,
    timeControl: entry.timeControl,
    speed: speedOf(pgnHeader(entry.pgn, "TimeControl")),
  };
}

// The game's own page on chess.com or Lichess, or "" when the PGN doesn't have a link to one.
function gameLink(entry: Entry): string {
  const link = pgnHeader(entry.pgn, "Link") || pgnHeader(entry.pgn, "Site");
  return /^https:\/\/(www\.)?(chess\.com|lichess\.org)\//.test(link) ? link : "";
}

const ENDINGS: Record<string, string> = {
  checkmated: "checkmate", resigned: "resignation", timeout: "timeout", abandoned: "abandonment",
  agreed: "agreement", repetition: "repetition", stalemate: "stalemate", insufficient: "insufficient material",
  "50move": "the 50-move rule", timevsinsufficient: "timeout vs insufficient material",
};

// "180" -> "3 min", "180+2" -> "3+2", "15+0" -> "15 s+0", "1/86400" -> "daily". Anything else -> "".
function timeControl(text: string): string {
  if (text.includes("/")) return "daily";
  const [base, increment] = text.split("+");
  const seconds = Number(base);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const start = seconds < 60 ? `${seconds} s` : `${seconds / 60}`; // bullet under a minute reads "15 s+0"
  if (increment) return `${start}+${increment}`;
  return seconds < 60 ? start : `${start} min`;
}

function shortDate(milliseconds: number): string {
  return new Date(milliseconds).toLocaleDateString("en", { month: "short", day: "numeric" });
}

// Thrown when a site can't be reached at all, so the game list can fall back to saved games.
class Offline extends Error {}

async function fetchSite(url: string, site: string, accept: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { "User-Agent": "postmortem (local game review)", Accept: accept } });
  } catch {
    throw new Offline(`Could not reach ${site}`);
  }
  if (response.status === 404) throw new Error(`${site} does not know that username`);
  if (!response.ok) throw new Error(`${site} answered ${response.status}`);
  return response;
}
async function fetchJson(url: string, site: string): Promise<any> {
  return (await fetchSite(url, site, "application/json")).json();
}

// ---------- saved games ----------
// Every analysed game is saved next to its engine results as <id>.entry.json, so it can be opened offline.

async function saveEntry(id: string, entry: Entry) {
  const file = Bun.file(`${GAMES_DIR}${id}.entry.json`);
  if (!(await file.exists())) await Bun.write(file, JSON.stringify(entry));
}

// This player's analysed games, newest first.
async function savedGames(user: string, site: Site): Promise<{ id: string; entry: Entry }[]> {
  const saved = [];
  for (const name of await readdir(GAMES_DIR)) {
    if (!name.endsWith(".entry.json")) continue;
    const entry = (await Bun.file(GAMES_DIR + name).json()) as Entry;
    const me = entry.you === "w" ? entry.white : entry.black;
    if (entry.site === site && me.name.toLowerCase() === user.toLowerCase()) {
      saved.push({ id: name.replace(".entry.json", ""), entry });
    }
  }
  return saved.sort((a, b) => b.entry.ended - a.entry.ended);
}

async function offlineGames(user: string, site: Site) {
  const rows = [];
  for (const { id, entry } of await savedGames(user, site)) {
    known.set(id, entry);
    rows.push(row(id, entry, await cachedAccuracy(id)));
  }
  return { games: rows, next: null, offline: true };
}

async function listGames(user: string, site: Site, cursor: string | null) {
  try {
    return site === "lichess" ? await lichessGames(user, cursor) : await chesscomGames(user, cursor);
  } catch (error) {
    if (error instanceof Offline && cursor === null) return offlineGames(user, site);
    throw error;
  }
}

// ---------- chess.com ----------

// The parts of chess.com's public game JSON that we use.
type ChesscomPlayer = { username: string; rating: number; result: string };
type ChesscomGame = {
  url: string; pgn: string; rules: string; time_control: string; end_time: number;
  white: ChesscomPlayer; black: ChesscomPlayer;
};

function chesscomEntry(game: ChesscomGame, user: string): Entry {
  const you = game.white.username.toLowerCase() === user.toLowerCase() ? "w" : "b";
  const mine = you === "w" ? game.white.result : game.black.result;
  const theirs = you === "w" ? game.black.result : game.white.result;
  let outcome = `Draw by ${ENDINGS[mine] ?? mine}`;
  if (mine === "win") outcome = `Won by ${ENDINGS[theirs] ?? theirs}`;
  if (theirs === "win") outcome = `Lost by ${ENDINGS[mine] ?? mine}`;
  return {
    pgn: game.pgn,
    site: "chesscom",
    white: { name: game.white.username, rating: game.white.rating },
    black: { name: game.black.username, rating: game.black.rating },
    you,
    outcome,
    timeControl: timeControl(game.time_control),
    date: shortDate(game.end_time * 1000),
    ended: game.end_time * 1000,
  };
}

// chess.com keeps one archive per month, and a month can hold no standard games at all.
// A page reads months from newest to oldest until it has 20 games or runs out:
// at least two months on the first page, at least one after that.
// `cursor` is how many months earlier pages already read.
async function chesscomGames(user: string, cursor: string | null) {
  const list = await fetchJson(`https://api.chess.com/pub/player/${user}/games/archives`, "chess.com");
  const archives: string[] = list.archives;
  let loaded = cursor ? Number(cursor) : 0;
  const atLeast = loaded === 0 ? 2 : 1;

  const games: ChesscomGame[] = [];
  let read = 0;
  while (loaded < archives.length && (read < atLeast || games.length < 20)) {
    const month = archives[archives.length - 1 - loaded]!;
    const archive = await fetchJson(month, "chess.com");
    for (const game of archive.games as ChesscomGame[]) {
      if (game.rules === "chess" && game.pgn) games.push(game);
    }
    loaded++;
    read++;
  }
  games.sort((a, b) => b.end_time - a.end_time);

  const rows = [];
  for (const game of games) {
    const id = game.url.split("/").slice(-2).join("-"); // ".../game/live/123" -> "live-123"
    const entry = chesscomEntry(game, user);
    known.set(id, entry);
    rows.push(row(id, entry, await cachedAccuracy(id)));
  }
  return { games: rows, next: loaded < archives.length ? String(loaded) : null };
}

// ---------- Lichess ----------

type LichessPlayer = { user?: { name: string }; rating?: number; aiLevel?: number };
type LichessGame = {
  id: string; variant: string; status: string; createdAt: number; lastMoveAt: number; pgn?: string;
  winner?: "white" | "black"; clock?: { initial: number; increment: number };
  players: { white: LichessPlayer; black: LichessPlayer };
};

const LICHESS_ENDINGS: Record<string, string> = {
  mate: "checkmate", resign: "resignation", outoftime: "timeout", timeout: "abandonment",
  draw: "agreement", stalemate: "stalemate",
};
// ponytail: Lichess ratings run roughly 350 above chess.com's at club level. The labels were tuned on
// chess.com ratings, so a Lichess rating is lowered by this much before scoring. A real per-rating
// conversion table would be better if Lichess reviews look off.
const LICHESS_OFFSET = 350;

function lichessSide(player: LichessPlayer): Side {
  if (player.user) return { name: player.user.name, rating: player.rating ?? 1500 };
  return { name: `Stockfish level ${player.aiLevel ?? "?"}`, rating: 1500 };
}

function lichessEntry(game: LichessGame, user: string): Entry {
  const white = lichessSide(game.players.white);
  const black = lichessSide(game.players.black);
  const you = white.name.toLowerCase() === user.toLowerCase() ? "w" : "b";
  const how = LICHESS_ENDINGS[game.status] ?? game.status;
  let outcome = `Draw by ${how}`;
  if (game.winner) outcome = (game.winner === "white") === (you === "w") ? `Won by ${how}` : `Lost by ${how}`;
  const clock = game.clock ? timeControl(`${game.clock.initial}+${game.clock.increment}`) : "daily";
  return { pgn: game.pgn!, site: "lichess", white, black, you, outcome, timeControl: clock, date: shortDate(game.lastMoveAt), ended: game.lastMoveAt };
}

// 30 games a page, newest first. `cursor` is a time: the next page holds games started before it.
async function lichessGames(user: string, cursor: string | null) {
  let url = `https://lichess.org/api/games/user/${user}?max=30&pgnInJson=true&clocks=true&evals=false`;
  if (cursor) url += `&until=${Number(cursor)}`;
  const response = await fetchSite(url, "Lichess", "application/x-ndjson");
  // One game per line.
  const lines = (await response.text()).split("\n").filter((line) => line.trim() !== "");
  const games = lines.map((line) => JSON.parse(line) as LichessGame);

  const rows = [];
  for (const game of games) {
    if (game.variant !== "standard" || !game.pgn || game.status === "aborted" || game.status === "noStart") continue;
    const id = `lichess-${game.id}`;
    const entry = lichessEntry(game, user);
    known.set(id, entry);
    rows.push(row(id, entry, await cachedAccuracy(id)));
  }
  const oldest = games[games.length - 1];
  return { games: rows, next: games.length === 30 && oldest ? String(oldest.createdAt - 1) : null };
}

// ---------- pasted PGNs ----------
// Kept in pasted.json, so they stay in the sidebar after a restart.

type Pasted = { id: string; pgn: string; you: "w" | "b"; added: number };

async function readPasted(): Promise<Pasted[]> {
  try {
    return await Bun.file(PASTED_FILE).json();
  } catch {
    return [];
  }
}

function pastedEntry(pgn: string, you: "w" | "b"): Entry {
  const chess = new Chess();
  chess.loadPgn(pgn); // throws on a PGN it can't read
  const headers = chess.getHeaders();
  const side = (name: string | undefined, elo: string | undefined, fallback: string): Side => ({
    name: name && name !== "?" ? name : fallback,
    rating: Number(elo) || 1500,
  });
  const result = headers.Result ?? "*";
  let outcome = "Unfinished";
  if (result === "1/2-1/2") outcome = "Draw";
  if (result === "1-0") outcome = you === "w" ? "Won" : "Lost";
  if (result === "0-1") outcome = you === "b" ? "Won" : "Lost";
  // PGN dates look like "2026.12.21", with ?? for unknown parts.
  const [year, month, day] = (headers.Date ?? "").split(".").map(Number);
  const ended = year && month && day ? new Date(year, month - 1, day).getTime() : 0;
  return {
    pgn,
    site: "pgn",
    white: side(headers.White, headers.WhiteElo, "White"),
    black: side(headers.Black, headers.BlackElo, "Black"),
    you,
    outcome,
    timeControl: timeControl(headers.TimeControl ?? ""),
    date: ended ? shortDate(ended) : "",
    ended,
  };
}

// Adds a pasted game. `names` are the usernames saved in the page: if one matches a player,
// that side is you. Otherwise `fallback` (the White / Black toggle in the paste box) decides.
async function addPasted(pgn: string, names: string[], fallback: "w" | "b") {
  if (typeof pgn !== "string" || pgn.length > 200_000) throw new Error("That PGN is too long");
  let entry: Entry;
  try {
    entry = pastedEntry(pgn, fallback);
  } catch {
    throw new Error("That doesn't look like a PGN");
  }
  const chess = new Chess();
  chess.loadPgn(pgn);
  if (chess.history().length < 2) throw new Error("That game has no moves to review");
  const lower = names.filter((n) => typeof n === "string" && n !== "").map((n) => n.toLowerCase());
  let you = fallback;
  if (lower.includes(entry.white.name.toLowerCase())) you = "w";
  else if (lower.includes(entry.black.name.toLowerCase())) you = "b";
  entry = pastedEntry(pgn, you);

  const id = `pgn-${Bun.hash(pgn).toString(36)}`;
  const pasted = (await readPasted()).filter((p) => p.id !== id);
  pasted.unshift({ id, pgn, you, added: Date.now() });
  await Bun.write(PASTED_FILE, JSON.stringify(pasted));
  known.set(id, entry);
  return row(id, entry, await cachedAccuracy(id));
}

async function listPasted() {
  const rows = [];
  for (const p of await readPasted()) {
    const entry = pastedEntry(p.pgn, p.you);
    known.set(p.id, entry);
    rows.push(row(p.id, entry, await cachedAccuracy(p.id)));
  }
  return rows;
}

async function removePasted(id: string) {
  const pasted = (await readPasted()).filter((p) => p.id !== id);
  await Bun.write(PASTED_FILE, JSON.stringify(pasted));
  known.delete(id);
}

// ---------- review ----------

// Engine results, one file per game and quality, like the CLI does.
async function cacheFile(id: string) {
  const { quality } = await readSettings();
  return Bun.file(`${GAMES_DIR}${id}.${quality}.json`);
}

// The sidebar shows your accuracy only for games already analysed at the current quality.
async function cachedAccuracy(id: string): Promise<number | null> {
  const entry = known.get(id);
  if (!entry || !(await (await cacheFile(id)).exists())) return null;
  await saveEntry(id, entry);
  return (await summarise(id, entry))?.accuracy ?? null;
}

// One analysis runs at a time: each already uses every core.
let queue: Promise<unknown> = Promise.resolve();
let wanted = ""; // the game the browser asked for last
let progress = ""; // how far the running analysis is, e.g. "pass 1 12/57"
let asked = 0; // games you opened that are being analysed or waiting for it. Background work makes room for them

async function engineResults(id: string, pgn: string): Promise<MoveInput[]> {
  // A cached game answers straight away, without waiting behind a running analysis.
  const file = await cacheFile(id);
  if (await file.exists()) {
    const cached = (await file.json()) as MoveInput[];
    if (cached[0]?.bestLine) return cached; // older caches have no engine lines: analyse again
  }
  const { quality } = await readSettings();
  const run = queue.then(async () => {
    // Clicking through several games queues them all. Only the last one clicked is worth analysing.
    if (id !== wanted) throw new Error("Skipped, another game was picked");
    const inputs = await analysePgn(pgn, quality, { report: (text) => (progress = text) });
    await Bun.write(file, JSON.stringify(inputs));
    return inputs;
  });
  asked++;
  queue = run.catch(() => {}).then(() => { // a failed analysis must not block the next one
    progress = "";
    asked--;
  });
  return run;
}

// ---------- background analysis ----------
// Works through a list of games one by one with a few cores, so the fan stays quiet. It uses the same queue as
// the games you open: opening one stops the background game, which starts over once yours is done.

let waiting: string[] = []; // game ids still to do, the running one included
let workers = 2;
let working = false;
let backgroundError = ""; // e.g. Stockfish is not installed

// `all` is for the "Analyse" button in Trends: it works through every game it gets, with half the cores.
// Without it, only the newest few are done, and only if the setting is on.
async function startBackground(ids: string[], all: boolean) {
  const { background } = await readSettings();
  if (!all && !background) return;
  const todo = [];
  for (const id of ids) {
    if (known.has(id) && !(await (await cacheFile(id)).exists())) todo.push(id);
  }
  // Coming back to the window sends the newest games again. That must not cut a longer list short.
  if (!all && waiting.length > 0) waiting = [...new Set([...todo.slice(0, 10), ...waiting])];
  else waiting = all ? todo : todo.slice(0, 10);
  workers = all ? Math.max(2, Math.floor(availableParallelism() / 2)) : 2;
  backgroundError = "";
  if (!working) workThrough();
}

async function workThrough() {
  working = true;
  while (waiting.length > 0) {
    const id = waiting[0]!;
    try {
      const file = await cacheFile(id);
      const { quality } = await readSettings();
      const entry = known.get(id)!;
      const run = queue.then(async () => {
        if (await file.exists()) return; // you opened it in the meantime
        // Also stops when the list was emptied or changed (another player, the setting switched off).
        const inputs = await analysePgn(entry.pgn, quality, { workers, stop: () => asked > 0 || waiting[0] !== id });
        await Bun.write(file, JSON.stringify(inputs));
        await saveEntry(id, entry);
      });
      queue = run.catch(() => {});
      await run;
      waiting = waiting.filter((other) => other !== id);
    } catch (error) {
      if (error instanceof Stopped) continue; // try again after the game you opened
      console.error("background analysis:", error);
      waiting = waiting.filter((other) => other !== id);
      backgroundError = error instanceof Error ? error.message : String(error);
    }
  }
  working = false;
}

// What the page needs to fill in its list: how many are left, and the accuracy of those in `ids` that are done.
async function backgroundStatus(ids: string[]) {
  const accuracies: Record<string, number> = {};
  for (const id of ids) {
    const accuracy = await cachedAccuracy(id);
    if (accuracy !== null) accuracies[id] = accuracy;
  }
  return { left: waiting.length, accuracies, error: backgroundError };
}

// ---------- trends ----------
// One line per analysed game, for the charts over many games.

type Summary = {
  id: string; opponent: string; color: "w" | "b"; outcome: string; date: string; ended: number; speed: string;
  opening: string; accuracy: number; mistakes: number; misses: number; blunders: number;
};
const summaries = new Map<string, Summary>(); // scoring a game takes a moment, so each is done once

// null when the game was never analysed. Prefers the chosen quality, but any other will do.
async function summarise(id: string, entry: Entry): Promise<Summary | null> {
  const { quality, rating } = await readSettings();
  for (const q of [quality, ...(Object.keys(QUALITY) as Quality[])]) {
    const key = `${id}:${q}:${rating}`;
    const done = summaries.get(key);
    if (done) return done;
    const file = Bun.file(`${GAMES_DIR}${id}.${q}.json`);
    if (!(await file.exists())) continue;

    const results = await scoreGame(entry, await file.json(), rating);
    const counts = countLabels(results, entry.you);
    const summary = {
      id,
      opponent: entry.you === "w" ? entry.black.name : entry.white.name,
      color: entry.you,
      outcome: entry.outcome,
      date: entry.date,
      ended: entry.ended,
      speed: speedOf(pgnHeader(entry.pgn, "TimeControl")),
      opening: await openingName(entry.pgn),
      accuracy: gameAccuracy(results, entry.you),
      mistakes: counts.mistake,
      misses: counts.miss,
      blunders: counts.blunder,
    };
    summaries.set(key, summary);
    return summary;
  }
  return null;
}

// Oldest first, the way the charts read.
async function trends(user: string, site: Site): Promise<Summary[]> {
  const list: Summary[] = [];
  for (const { id, entry } of await savedGames(user, site)) {
    known.set(id, entry);
    const summary = await summarise(id, entry);
    if (summary) list.push(summary);
  }
  return list.reverse();
}

// The rating a move is judged at: the override from Settings, or the player's own rating
// (lowered for Lichess, see LICHESS_OFFSET).
function judgeRating(entry: Entry, color: "w" | "b", override: number | null): number {
  if (override !== null) return override;
  const rating = color === "w" ? entry.white.rating : entry.black.rating;
  return entry.site === "lichess" ? rating - LICHESS_OFFSET : rating;
}

// The rating a side's play looked like, on the site's own scale. null when we don't know the player's rating
// (some pasted PGNs, and Lichess's Stockfish levels), because the estimate starts from it.
function gameRating(entry: Entry, color: "w" | "b", accuracy: number): number | null {
  const header = color === "w" ? "WhiteElo" : "BlackElo";
  if (!new RegExp(`\\[${header} "\\d+`).test(entry.pgn)) return null;
  const estimate = playedLike(accuracy, judgeRating(entry, color, null));
  return entry.site === "lichess" ? estimate + LICHESS_OFFSET : estimate;
}

// Labels and accuracy for every move, from the engine results.
async function scoreGame(entry: Entry, inputs: MoveInput[], rating: number | null) {
  await addMoveFacts(entry.pgn, inputs);
  for (const m of inputs) {
    m.rating = judgeRating(entry, m.color, rating);
  }
  return scoreMoves(inputs);
}

// `you` lets the board's flip button swap sides; without it the game's own side is used.
async function review(id: string, you?: "w" | "b") {
  const entry = known.get(id);
  if (!entry) throw new Error("Unknown game, reload the list");
  const me = you ?? entry.you;

  const chess = new Chess();
  chess.loadPgn(entry.pgn);
  const history = chess.history({ verbose: true });
  if (history.length < 2) throw new Error("This game has no moves to review");

  const inputs = await engineResults(id, entry.pgn);
  await saveEntry(id, entry);
  const { rating, quality } = await readSettings();
  const results = await scoreGame(entry, inputs, rating);

  const key = keyMoments(results);
  const side = (color: "w" | "b") => {
    const accuracy = gameAccuracy(results, color);
    return {
      name: color === "w" ? entry.white.name : entry.black.name,
      elo: color === "w" ? entry.white.rating : entry.black.rating,
      accuracy,
      playedLike: gameRating(entry, color, accuracy),
      counts: countLabels(results, color),
    };
  };

  // The outcome is written from the game's own side, so it is rewritten when the board is flipped.
  let outcome = entry.outcome;
  if (me !== entry.you && outcome.startsWith("Won")) outcome = "Lost" + outcome.slice(3);
  else if (me !== entry.you && outcome.startsWith("Lost")) outcome = "Won" + outcome.slice(4);

  // Claude's saved answers for this game, by ply.
  const explanations: Record<number, string> = {};
  const saved = await readExplanations();
  for (const r of results) {
    const text = saved[explanationKey(id, quality, me, r.ply)];
    if (text) explanations[r.ply] = text;
  }

  const seconds = moveSeconds(entry.pgn);

  return {
    id,
    you: me,
    opening: await openingName(entry.pgn),
    pgn: entry.pgn,
    link: gameLink(entry),
    explanations,
    meta: [outcome, entry.timeControl, `${Math.ceil(history.length / 2)} moves`, entry.date].filter(Boolean).join(" · "),
    white: side("w"),
    black: side("b"),
    start: history[0]!.before, // not always the usual setup: a pasted PGN can begin anywhere
    moves: results.map((r, i) => {
      const step = history[i]!;
      const bestUci = r.bestLine?.[0];
      return {
        ply: r.ply,
        number: moveNumber(step.before),
        san: r.san,
        color: r.color,
        label: r.label,
        forced: r.forced,
        loss: r.epLoss,
        cpWhite: r.color === "w" ? toCp(r.after) : -toCp(r.after), // eval after the move, White's view
        seconds: seconds[i], // time spent, null when the PGN has no clocks
        fen: step.after,
        from: step.from,
        to: step.to,
        // What the engine wanted instead, for the arrow. null when the move played was its choice.
        best: r.playedBest || !bestUci ? null : { from: bestUci.slice(0, 2), to: bestUci.slice(2, 4) },
        bestLine: lineSteps(step.before, r.bestLine ?? [], 8),
        playedLine: [toStep(step), ...lineSteps(step.after, r.replyLine ?? [], 7)],
        evalBest: shortEval(r.before, r.color),
        evalPlayed: r.san.endsWith("#") ? "#" : shortEval(r.after, r.color),
      };
    }),
    key: key.map((r) => r.ply),
  };
}

// ---------- moves tried on the board ----------

// The engine's verdict on any position, for the eval bar and the line under the move. null when a newer question replaced it.
async function positionEval(fen: string) {
  const { quality } = await readSettings();
  const line = await evaluate(fen, QUALITY[quality], true);
  if (!line) return null;
  const position = new Chess(fen);
  const turn = position.turn();
  return {
    eval: position.isCheckmate() ? "#" : shortEval(line.score, turn),
    cpWhite: turn === "w" ? toCp(line.score) : -toCp(line.score),
    line: lineSteps(fen, line.moves, 8),
  };
}

// "Retry your mistakes": is this move good enough instead of the one played?
// Good enough means the engine's own choice, or one that would be labelled excellent or good.
async function checkRetry(id: string, ply: number, from: string, to: string, promotion?: string) {
  const entry = known.get(id);
  if (!entry) throw new Error("Unknown game, reload the list");
  const move = (await engineResults(id, entry.pgn))[ply - 1];
  if (!move) throw new Error("No such move");
  const chess = new Chess();
  chess.loadPgn(entry.pgn);
  const position = new Chess(chess.history({ verbose: true })[ply - 1]!.before);
  const tried = position.move({ from, to, promotion }); // throws on an illegal move

  const best = move.bestLine?.[0] === from + to + (promotion ?? "") || position.isCheckmate();
  if (best) return { good: true, best: true, loss: 0 };
  const { quality, rating } = await readSettings();
  const reply = await evaluate(tried.after, QUALITY[quality], false);
  const mover = judgeRating(entry, tried.color, rating);
  const after = -toCp(reply!.score); // the reply's score is the other side's
  const loss = Math.max(0, expectedPoints(toCp(move.before), mover) - expectedPoints(after, mover));
  const label = labelFromLoss(loss);
  return { good: label === "excellent" || label === "good", best: false, loss };
}

// ---------- cache ----------

async function cacheBytes(): Promise<number> {
  let total = 0;
  try {
    for (const name of await readdir(GAMES_DIR)) total += (await stat(GAMES_DIR + name)).size;
  } catch {
    // no games analysed yet
  }
  return total;
}

// ---------- evals as text ----------

// "+0.3", "−2.8", "#3", always from White's side. `mover` is whose point of view the score has.
function shortEval(score: Score, mover: "w" | "b"): string {
  const sign = mover === "w" ? 1 : -1;
  if ("mate" in score) return `${score.mate * sign > 0 ? "" : "−"}#${Math.abs(score.mate)}`;
  const pawns = Math.round((score.cp * sign) / 10) / 10;
  return `${pawns > 0 ? "+" : pawns < 0 ? "−" : ""}${Math.abs(pawns).toFixed(1)}`;
}

// ---------- explain ----------

// "Ke1 Qf3 Bc4 e4 a2": every piece of one colour with its square.
function pieceList(chess: Chess, color: "w" | "b"): string {
  const names: string[] = [];
  for (const row of chess.board()) {
    for (const square of row) {
      if (square && square.color === color) names.push((square.type === "p" ? "" : square.type.toUpperCase()) + square.square);
    }
  }
  return names.join(" ");
}

// How much material `color` gains (or loses, if negative) by the end of a line, in pawns.
function materialChange(fen: string, sans: string[], color: "w" | "b"): number {
  const chess = new Chess(fen);
  const start = materialBalance(chess, color);
  for (const san of sans) chess.move(san);
  return materialBalance(chess, color) - start;
}

// Claude's answers are kept, so asking about the same move again is instant, also after a restart.
// The key has the quality in it, because another quality can find other engine lines.
async function readExplanations(): Promise<Record<string, string>> {
  try {
    return await Bun.file(EXPLANATIONS_FILE).json();
  } catch {
    return {}; // nothing explained yet
  }
}
function explanationKey(id: string, quality: Quality, you: "w" | "b", ply: number): string {
  return `${id}:${quality}:${you}:${ply}`;
}

// Asks Claude about one move. Claude gets the position, the engine's two lines and the material
// count at the end of each, all checked here, so it explains the engine's verdict in words
// instead of inventing its own chess.
async function explain(id: string, ply: number, you?: "w" | "b"): Promise<string> {
  const reviewed = await review(id, you);
  const move = reviewed.moves[ply - 1];
  if (!move) throw new Error("No such move");
  const { quality } = await readSettings();
  const key = explanationKey(id, quality, reviewed.you, ply);
  const saved = (await readExplanations())[key];
  if (saved) return saved;

  const chess = new Chess();
  chess.loadPgn(known.get(id)!.pgn);
  const history = chess.history({ verbose: true });
  const played = history[ply - 1]!;
  const mover = played.color;
  const colorName = (color: "w" | "b") => (color === "w" ? "White" : "Black");

  const soFar = history.slice(0, ply - 1).map((m) => (m.color === "w" ? `${moveNumber(m.before)}. ` : "") + m.san).join(" ");
  const before = new Chess(played.before);
  const bestLine = move.bestLine.map((step) => step.san);
  const playedLine = move.playedLine.map((step) => step.san);

  const facts = [
    `You are talking to the player who had ${colorName(reviewed.you)}.`,
    `Moves so far: ${soFar || "none"}`,
    `Position before the move, ${colorName(mover)} to move.`,
    `White pieces: ${pieceList(before, "w")}`,
    `Black pieces: ${pieceList(before, "b")}`,
    `Move played: ${played.san}, by ${mover === reviewed.you ? "the player" : "the player's opponent"}. Label: ${move.label}.`,
    `What follows it: ${playedLine.join(" ")}. Evaluation ${move.evalPlayed}. ` +
      `Material for ${colorName(mover)} by the end of that line: ${materialChange(played.before, playedLine, mover)}.`,
  ];
  if (move.best && bestLine.length > 0) {
    facts.push(
      `The best move was ${bestLine[0]}: ${bestLine.join(" ")}. Evaluation ${move.evalBest}. ` +
        `Material for ${colorName(mover)} by the end of that line: ${materialChange(played.before, bestLine, mover)}.`,
    );
  } else {
    facts.push(`${played.san} was the best move.`);
  }
  facts.push("Evaluations are in pawns, positive is good for White, # is a forced mate. Material is in pawns: 0 is an even trade, -3 loses a knight or bishop.");

  const instructions =
    "You are a chess coach going over one move with a beginner straight after their game. " +
    "Say what the move does on the board: which piece or square, what it allows, loses or misses, and what the better move does instead. " +
    "For a good move, say what it achieves. " +
    "Every move, capture and threat you mention must appear in the listed lines. If the lines show no concrete reason, say the move is only slightly worse and name the better one. " +
    "The lines are what would follow with best play, not what happened in the game. " +
    "At most 2 sentences and 40 words. Name at most 3 moves in total and put the rest in words. " +
    "Start with the reason, not with the move's name or its label. " +
    "No evaluation numbers, no percentages, no word 'engine', no markdown. " +
    "The player is 'you', the other side is 'they'.";

  // Runs outside the repo with no tools and no MCP servers, so it starts fast and only writes text.
  requireProgram("claude");
  const claude = Bun.spawn(
    ["claude", "-p", facts.join("\n"), "--model", "opus", "--system-prompt", instructions, "--tools", "", "--strict-mcp-config", "--no-session-persistence"],
    { cwd: tmpdir(), stdout: "pipe", stderr: "pipe", env: process.env }, // env: so the PATH desktop.ts sets is used
  );
  const text = (await new Response(claude.stdout).text()).trim();
  if ((await claude.exited) !== 0 || !text) {
    // Some reasons, like not being signed in, come on stdout instead of stderr.
    throw new Error("claude failed: " + ((await new Response(claude.stderr).text()).trim() || text || "no output"));
  }
  // Read again: another answer may have been saved while Claude was thinking.
  await Bun.write(EXPLANATIONS_FILE, JSON.stringify({ ...(await readExplanations()), [key]: text }, null, 1));
  return text;
}

// ---------- server ----------

function sideParam(url: URL): "w" | "b" | undefined {
  const you = url.searchParams.get("you");
  return you === "w" || you === "b" ? you : undefined;
}

await mkdir(GAMES_DIR, { recursive: true });
// Before v0.1.2 every analysis was "fast" and sat straight in the data folder as <id>.json.
for (const name of await readdir(DATA)) {
  if (!name.endsWith(".json") || name === "settings.json" || name === "pasted.json" || name === "explanations.json") continue;
  await rename(DATA + name, `${GAMES_DIR}${name.replace(/\.json$/, "")}.fast.json`);
}

// Answers one request. The web server below calls it for the browser, and desktop.ts calls it directly.
export async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  try {
    // Anything that changes something must send JSON. A browser only sends that cross-site after asking
    // first (a preflight we never answer), so other websites can't post to this server.
    if (request.method === "POST" && request.headers.get("content-type") !== "application/json") {
      return Response.json({ error: "Send JSON" }, { status: 415 });
    }
    const body = request.method === "POST" ? await request.json() : {};

    if (url.pathname === "/") {
      return new Response(Bun.file(new URL("./app.html", import.meta.url)));
    }
    // Pieces and fonts. The pattern only allows names inside assets/, never "..".
    if (/^\/assets\/(pieces|fonts)\/[\w-]+(\/[\w-]+)?\.(svg|ttf|woff2)$/.test(url.pathname)) {
      const file = Bun.file(new URL(`..${url.pathname}`, import.meta.url));
      if (await file.exists()) return new Response(file);
    }
    if (url.pathname === "/api/games") {
      const user = url.searchParams.get("user") ?? "";
      const site = url.searchParams.get("site") === "lichess" ? "lichess" : "chesscom";
      const cursor = url.searchParams.get("cursor");
      if (!/^[\w-]+$/.test(user)) throw new Error("That is not a username");
      if (cursor !== null && !/^\d+$/.test(cursor)) throw new Error("Bad page");
      return Response.json(await listGames(user, site, cursor));
    }
    if (url.pathname === "/api/pasted" && request.method === "GET") {
      return Response.json(await listPasted());
    }
    if (url.pathname === "/api/pasted" && request.method === "POST") {
      const fallback = body.you === "b" ? "b" : "w";
      const names = Array.isArray(body.names) ? body.names : [];
      return Response.json(await addPasted(body.pgn, names, fallback));
    }
    if (url.pathname === "/api/pasted/remove" && request.method === "POST") {
      await removePasted(String(body.id));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/review") {
      wanted = url.searchParams.get("id") ?? "";
      return Response.json(await review(wanted, sideParam(url)));
    }
    if (url.pathname === "/api/moves") {
      return Response.json(legalMoves(url.searchParams.get("fen") ?? ""));
    }
    if (url.pathname === "/api/eval") {
      return Response.json(await positionEval(url.searchParams.get("fen") ?? ""));
    }
    if (url.pathname === "/api/retry" && request.method === "POST") {
      return Response.json(await checkRetry(String(body.id), Number(body.ply), String(body.from), String(body.to), body.promotion));
    }
    if (url.pathname === "/api/background" && request.method === "POST") {
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (body.start) await startBackground(ids, Boolean(body.all));
      return Response.json(await backgroundStatus(ids));
    }
    if (url.pathname === "/api/trends") {
      const site = url.searchParams.get("site") === "lichess" ? "lichess" : "chesscom";
      return Response.json(await trends(url.searchParams.get("user") ?? "", site));
    }
    if (url.pathname === "/api/progress") {
      return Response.json({ text: progress });
    }
    if (url.pathname === "/api/copy" && request.method === "POST") {
      if (!desktop.copyText) throw new Error("Only the desktop app copies through here");
      desktop.copyText(String(body.text));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/open" && request.method === "POST") {
      // Takes a game's id, not an address, so the page can't make the app open just anything.
      const entry = known.get(String(body.id));
      if (!entry || !gameLink(entry) || !desktop.openLink) throw new Error("This game has no page to open");
      desktop.openLink(gameLink(entry));
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/explain") {
      const text = await explain(url.searchParams.get("id") ?? "", Number(url.searchParams.get("ply")), sideParam(url));
      return Response.json({ text });
    }
    if (url.pathname === "/api/settings" && request.method === "GET") {
      return Response.json(await readSettings());
    }
    if (url.pathname === "/api/settings" && request.method === "POST") {
      return Response.json(await saveSettings(body));
    }
    if (url.pathname === "/api/check-updates" && request.method === "POST") {
      if (!desktop.checkForUpdates) throw new Error("Only the desktop app can update itself");
      return Response.json({ text: await desktop.checkForUpdates() });
    }
    if (url.pathname === "/api/cache" && request.method === "GET") {
      return Response.json({ bytes: await cacheBytes() });
    }
    if (url.pathname === "/api/cache/clear" && request.method === "POST") {
      await rm(GAMES_DIR, { recursive: true, force: true });
      await mkdir(GAMES_DIR, { recursive: true });
      summaries.clear();
      return Response.json({ bytes: 0 });
    }
    return new Response("Not found", { status: 404 });
  } catch (error) {
    console.error(error);
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

// Only `bun src/server.ts` opens a port. When desktop.ts imports this file, nothing listens.
if (import.meta.main) {
  Bun.serve({
    hostname: "127.0.0.1", // this machine only
    port: PORT,
    idleTimeout: 255, // seconds; an analysis can take a minute and the default is 10
    fetch: handle,
  });
  console.log(`postmortem: http://localhost:${PORT}`);
}
