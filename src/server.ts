// The local web app. Run `bun src/server.ts`, then open http://localhost:4747
// Serves app.html and three JSON routes: recent games, one game's review, one move explained.

import { Chess } from "chess.js";
import { tmpdir } from "node:os";
import { analysePgn, QUALITY } from "./analyse";
import { countBookPlies } from "./book";
import { Engine, type Score } from "./engine";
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

function engineResults(id: string, pgn: string): Promise<MoveInput[]> {
  const run = queue.then(async () => {
    const file = cacheFile(id);
    if (await file.exists()) return (await file.json()) as MoveInput[];
    const inputs = await analysePgn(pgn, "normal");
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
    moves: results.map((r, i) => ({
      ply: r.ply,
      san: r.san,
      color: r.color,
      label: r.label,
      loss: r.epLoss,
      cpWhite: r.color === "w" ? toCp(r.after) : -toCp(r.after), // eval after the move, White's view
      fen: history[i]!.after,
      from: history[i]!.from,
      to: history[i]!.to,
    })),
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

// ---------- explain ----------

// An engine line in normal notation ("Nf3 Nc6 Bb5") instead of UCI ("g1f3 b8c6 f1b5").
function sanLine(fen: string, uciMoves: string[]): string {
  const chess = new Chess(fen);
  const sans: string[] = [];
  for (const uci of uciMoves.slice(0, 6)) {
    try {
      sans.push(chess.move(uci).san);
    } catch {
      break;
    }
  }
  return sans.join(" ");
}

// An engine score as text from White's side. `sideToMove` is whose point of view the score has.
function evalText(score: Score, sideToMove: "w" | "b"): string {
  const sign = sideToMove === "w" ? 1 : -1;
  if ("mate" in score) return `mate in ${Math.abs(score.mate)} for ${score.mate * sign > 0 ? "White" : "Black"}`;
  const pawns = (score.cp * sign) / 100;
  return `${pawns > 0 ? "+" : ""}${pawns.toFixed(2)} (positive is good for White)`;
}

// Asks Claude about one move. Claude gets the engine's lines and nothing else to reason from,
// so it explains the engine's verdict instead of inventing its own chess.
async function explain(id: string, ply: number): Promise<string> {
  const reviewed = await review(id);
  const move = reviewed.moves[ply - 1];
  if (!move) throw new Error("No such move");
  const { game } = known.get(id)!;
  const chess = new Chess();
  chess.loadPgn(game.pgn);
  const played = chess.history({ verbose: true })[ply - 1]!;
  const mover = played.color;
  const replier = mover === "w" ? "b" : "w";

  const engine = new Engine();
  await engine.start(1, 64);
  const before = await engine.analyse(played.before, QUALITY.normal, 2);
  const gameOver = new Chess(played.after).isGameOver();
  const after = gameOver ? [] : await engine.analyse(played.after, QUALITY.normal, 1);
  engine.quit();

  const facts = [
    `Position before the move (FEN): ${played.before}`,
    `${mover === "w" ? "White" : "Black"} to move. The mover is ${mover === reviewed.you ? "the player you are talking to" : "their opponent"}, rated ${mover === "w" ? reviewed.white.elo : reviewed.black.elo}.`,
    `Move played: ${moveNumber(ply, mover)} ${played.san}. Label: ${move.label}. Winning chances lost: ${Math.round(move.loss * 100)}%.`,
  ];
  if (before[0]) facts.push(`Engine's best line: ${sanLine(played.before, before[0].moves)}. Eval ${evalText(before[0].score, mover)}.`);
  if (before[1]) facts.push(`Engine's second line: ${sanLine(played.before, before[1].moves)}. Eval ${evalText(before[1].score, mover)}.`);
  if (after[0]) facts.push(`After ${played.san}, the engine expects: ${sanLine(played.after, after[0].moves)}. Eval ${evalText(after[0].score, replier)}.`);
  if (gameOver) facts.push(`${played.san} ended the game.`);

  const instructions =
    "You explain one chess move to the player after their game. Use only the facts in the message: " +
    "never mention a move, threat or evaluation that is not in the listed lines. " +
    "Say why the move got its label and what the better idea was, in 2 to 4 short plain sentences. " +
    "Talk to the player as 'you'. No markdown, no greeting.";

  // Runs outside the repo with no tools, so it only writes text.
  const claude = Bun.spawn(
    ["claude", "-p", facts.join("\n"), "--model", "opus", "--system-prompt", instructions, "--tools", "", "--no-session-persistence"],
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
        return Response.json(await review(url.searchParams.get("id") ?? ""));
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
