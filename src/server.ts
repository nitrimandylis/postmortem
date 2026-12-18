// The local web app. Run `bun src/server.ts`, then open http://localhost:4747
// Serves app.html and three JSON routes: recent games, one game's review, one move explained.

import { Chess } from "chess.js";
import { tmpdir } from "node:os";
import { analysePgn, materialBalance } from "./analyse";
import { countBookPlies } from "./book";
import type { Score } from "./engine";
import { countLabels, gameAccuracy, keyMoments, scoreMoves, toCp, type MoveInput } from "./score";

const PORT = 4747;
const CACHE = new URL("../cache/", import.meta.url).pathname;

// ---------- chess.com ----------

// The parts of chess.com's public game JSON that we use.
type Player = { username: string; rating: number; result: string };
type Game = {
  url: string;
  pgn: string;
  rules: string; // "chess", or a variant like "chess960"
  time_control: string; // "180", "600+5", or "1/86400" for daily games
  end_time: number; // seconds since 1970
  white: Player;
  black: Player;
};

// Every game we have listed, by id, with the username it was listed for.
// Reviews look games up here, so the browser never sends us a PGN or a file name.
const known = new Map<string, { game: Game; user: string }>();

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, { headers: { "User-Agent": "postmortem (local game review)" } });
  if (response.status === 404) throw new Error("chess.com does not know that username");
  if (!response.ok) throw new Error(`chess.com answered ${response.status}`);
  return response.json();
}

// "https://www.chess.com/game/live/123" -> "live-123"
function gameId(game: Game): string {
  return game.url.split("/").slice(-2).join("-");
}

// The newest 30 standard games, from the last two monthly archives.
async function recentGames(user: string): Promise<Game[]> {
  const list = await fetchJson(`https://api.chess.com/pub/player/${user}/games/archives`);
  const months: string[] = list.archives.slice(-2);
  const games: Game[] = [];
  for (const month of months) {
    const archive = await fetchJson(month);
    for (const game of archive.games as Game[]) {
      if (game.rules === "chess" && game.pgn) games.push(game);
    }
  }
  games.sort((a, b) => b.end_time - a.end_time);
  return games.slice(0, 30);
}

const ENDINGS: Record<string, string> = {
  checkmated: "checkmate", resigned: "resignation", timeout: "timeout", abandoned: "abandonment",
  agreed: "agreement", repetition: "repetition", stalemate: "stalemate", insufficient: "insufficient material",
  "50move": "the 50-move rule", timevsinsufficient: "timeout vs insufficient material",
};

// "Won by resignation", "Lost by checkmate", "Draw by repetition", from `you`'s side.
function outcome(game: Game, you: "w" | "b"): string {
  const mine = you === "w" ? game.white.result : game.black.result;
  const theirs = you === "w" ? game.black.result : game.white.result;
  if (mine === "win") return `Won by ${ENDINGS[theirs] ?? theirs}`;
  if (theirs === "win") return `Lost by ${ENDINGS[mine] ?? mine}`;
  return `Draw by ${ENDINGS[mine] ?? mine}`;
}

function timeControl(text: string): string {
  if (text.includes("/")) return "daily";
  const [base, increment] = text.split("+");
  const minutes = Number(base) / 60;
  return increment ? `${minutes}+${increment}` : `${minutes} min`;
}

function shortDate(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("en", { month: "short", day: "numeric" });
}

function sideOf(game: Game, user: string): "w" | "b" {
  return game.white.username.toLowerCase() === user.toLowerCase() ? "w" : "b";
}

// ---------- review ----------

function cacheFile(id: string) {
  return Bun.file(`${CACHE}${id}.json`);
}

// Engine results are cached per game, like the CLI does, so only the first open is slow.
// One analysis runs at a time: each already uses every core.
let queue: Promise<unknown> = Promise.resolve();
let wanted = ""; // the game the browser asked for last
let progress = ""; // how far the running analysis is, e.g. "pass 1 12/57"

async function engineResults(id: string, pgn: string): Promise<MoveInput[]> {
  // A cached game answers straight away, without waiting behind a running analysis.
  const file = cacheFile(id);
  if (await file.exists()) {
    const cached = (await file.json()) as MoveInput[];
    if (cached[0]?.bestLine) return cached; // older caches have no engine lines: analyse again
  }
  const run = queue.then(async () => {
    // Clicking through several games queues them all. Only the last one clicked is worth analysing.
    if (id !== wanted) throw new Error("Skipped, another game was picked");
    // "fast" (300k nodes a position) keeps a first open to a few seconds.
    const inputs = await analysePgn(pgn, "fast", (text) => (progress = text));
    progress = "";
    await Bun.write(file, JSON.stringify(inputs));
    return inputs;
  });
  queue = run.catch(() => {}); // a failed analysis must not block the next one
  return run;
}

function moveNumber(ply: number, color: "w" | "b"): string {
  return color === "w" ? `${Math.ceil(ply / 2)}.` : `${Math.ceil(ply / 2)}...`;
}

async function review(id: string) {
  const entry = known.get(id);
  if (!entry) throw new Error("Unknown game, reload the list");
  const { game, user } = entry;

  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const history = chess.history({ verbose: true });
  if (history.length < 2) throw new Error("This game has no moves to review");

  const inputs = await engineResults(id, game.pgn);
  const bookPlies = await countBookPlies(game.pgn);
  for (const m of inputs) m.book = m.ply <= bookPlies;
  const results = scoreMoves(inputs);

  const you = sideOf(game, user);
  const key = keyMoments(results);
  const errors = (color: "w" | "b") => {
    const counts = countLabels(results, color);
    return counts.inaccuracy + counts.mistake + counts.miss + counts.blunder;
  };
  const them = you === "w" ? "b" : "w";
  const opponent = you === "w" ? game.black.username : game.white.username;
  let summary = `You made ${errors(you)} errors, ${opponent} made ${errors(them)}.`;
  const biggest = [...key].sort((a, b) => b.epLoss - a.epLoss)[0];
  if (biggest) {
    const who = biggest.color === you ? "yours" : "theirs";
    summary += ` The biggest swing was ${moveNumber(biggest.ply, biggest.color)} ${biggest.san}, ${who}.`;
  }

  const side = (color: "w" | "b") => ({
    name: color === "w" ? game.white.username : game.black.username,
    elo: color === "w" ? game.white.rating : game.black.rating,
    accuracy: gameAccuracy(results, color),
    counts: countLabels(results, color),
  });

  return {
    id,
    you,
    meta: [outcome(game, you), timeControl(game.time_control), `${Math.ceil(history.length / 2)} moves`, shortDate(game.end_time)].join(" · "),
    summary,
    white: side("w"),
    black: side("b"),
    moves: results.map((r, i) => {
      const step = history[i]!;
      const bestUci = r.bestLine?.[0];
      return {
        ply: r.ply,
        san: r.san,
        color: r.color,
        label: r.label,
        loss: r.epLoss,
        cpWhite: r.color === "w" ? toCp(r.after) : -toCp(r.after), // eval after the move, White's view
        fen: step.after,
        from: step.from,
        to: step.to,
        // What the engine wanted instead, for the arrow. null when the move played was its choice.
        best: r.playedBest || !bestUci ? null : { from: bestUci.slice(0, 2), to: bestUci.slice(2, 4) },
        bestLine: sanLine(step.before, r.bestLine ?? [], 8).join(" "),
        playedLine: [r.san, ...sanLine(step.after, r.replyLine ?? [], 7)].join(" "),
        evalBest: shortEval(r.before, r.color),
        evalPlayed: r.san.endsWith("#") ? "#" : shortEval(r.after, r.color),
      };
    }),
    key: key.map((r) => r.ply),
  };
}

// The sidebar list. Accuracy is filled in only for games already analysed.
async function listGames(user: string) {
  const games = await recentGames(user);
  const rows = [];
  for (const game of games) {
    const id = gameId(game);
    known.set(id, { game, user });
    const you = sideOf(game, user);
    let accuracy: number | null = null;
    if (await cacheFile(id).exists()) {
      const reviewed = await review(id);
      accuracy = you === "w" ? reviewed.white.accuracy : reviewed.black.accuracy;
    }
    rows.push({
      id,
      opponent: you === "w" ? game.black.username : game.white.username,
      outcome: outcome(game, you),
      date: shortDate(game.end_time),
      accuracy,
    });
  }
  return rows;
}

// ---------- engine lines as text ----------

// An engine line in normal notation (["Nf3", "Nc6", "Bb5"]) instead of UCI ("g1f3 b8c6 f1b5").
function sanLine(fen: string, uciMoves: string[], howMany: number): string[] {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of uciMoves.slice(0, howMany)) {
    try {
      sans.push(chess.move(uci).san);
    } catch {
      break;
    }
  }
  return sans;
}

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

// Asks Claude about one move. Claude gets the position, the engine's two lines and the material
// count at the end of each, all checked here, so it explains the engine's verdict in words
// instead of inventing its own chess.
async function explain(id: string, ply: number): Promise<string> {
  const reviewed = await review(id);
  const move = reviewed.moves[ply - 1];
  if (!move) throw new Error("No such move");
  const { game } = known.get(id)!;
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const history = chess.history({ verbose: true });
  const played = history[ply - 1]!;
  const mover = played.color;
  const colorName = (color: "w" | "b") => (color === "w" ? "White" : "Black");

  const soFar = history.slice(0, ply - 1).map((m, i) => (i % 2 === 0 ? `${i / 2 + 1}. ` : "") + m.san).join(" ");
  const before = new Chess(played.before);
  const bestLine = move.bestLine.split(" ").filter(Boolean);
  const playedLine = move.playedLine.split(" ");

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
  const claude = Bun.spawn(
    ["claude", "-p", facts.join("\n"), "--model", "opus", "--system-prompt", instructions, "--tools", "", "--strict-mcp-config", "--no-session-persistence"],
    { cwd: tmpdir(), stdout: "pipe", stderr: "pipe" },
  );
  const text = (await new Response(claude.stdout).text()).trim();
  if ((await claude.exited) !== 0 || !text) {
    throw new Error("claude failed: " + ((await new Response(claude.stderr).text()).trim() || "no output"));
  }
  return text;
}

// ---------- server ----------

Bun.serve({
  hostname: "127.0.0.1", // this machine only
  port: PORT,
  idleTimeout: 255, // seconds; an analysis can take a minute and the default is 10
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/") {
        return new Response(Bun.file(new URL("./app.html", import.meta.url)));
      }
      if (url.pathname === "/api/games") {
        const user = url.searchParams.get("user") ?? "";
        if (!/^[\w-]+$/.test(user)) throw new Error("That is not a chess.com username");
        return Response.json(await listGames(user));
      }
      if (url.pathname === "/api/review") {
        wanted = url.searchParams.get("id") ?? "";
        return Response.json(await review(wanted));
      }
      if (url.pathname === "/api/progress") {
        return Response.json({ text: progress });
      }
      if (url.pathname === "/api/explain") {
        const text = await explain(url.searchParams.get("id") ?? "", Number(url.searchParams.get("ply")));
        return Response.json({ text });
      }
      return new Response("Not found", { status: 404 });
    } catch (error) {
      console.error(error);
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
  },
});
console.log(`postmortem: http://localhost:${PORT}`);
