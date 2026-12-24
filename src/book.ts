// Book moves: the opening moves that are still theory.
// data/openings.tsv is Lichess's open opening list (github.com/lichess-org/chess-openings, CC0).
// A move is book if the position after it appears in any listed line, and every move before it was book too.
// Matching positions instead of move orders means transpositions still count.

import { Chess } from "chess.js";

// Board, side to move, castling and en passant: the FEN without the move counters.
function positionKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}

type Book = {
  positions: Set<string>; // every position inside a listed line
  names: Map<string, string>; // the position a listed line ends on -> its name, e.g. "Italian Game: Two Knights Defense"
};
let book: Book | null = null;

async function loadBook(): Promise<Book> {
  if (book) return book;
  const tsv = await Bun.file(new URL("../data/openings.tsv", import.meta.url)).text();
  const positions = new Set<string>();
  const names = new Map<string, string>();
  for (const row of tsv.split("\n").slice(1)) {
    const [, name, pgn] = row.split("\t");
    if (!name || !pgn) continue;
    const line = new Chess();
    line.loadPgn(pgn);
    for (const move of line.history({ verbose: true })) positions.add(positionKey(move.after));
    names.set(positionKey(line.fen()), name);
  }
  book = { positions, names };
  return book;
}

// How many plies from the start of the game are book.
export async function countBookPlies(pgn: string): Promise<number> {
  const { positions } = await loadBook();
  const game = new Chess();
  game.loadPgn(pgn);
  let plies = 0;
  for (const move of game.history({ verbose: true })) {
    if (!positions.has(positionKey(move.after))) break;
    plies++;
  }
  return plies;
}

// The opening's name: the last position of the game that has one. "" when none does.
export async function openingName(pgn: string): Promise<string> {
  const { names } = await loadBook();
  const game = new Chess();
  game.loadPgn(pgn);
  let name = "";
  for (const move of game.history({ verbose: true })) {
    name = names.get(positionKey(move.after)) ?? name;
  }
  return name;
}

if (import.meta.main) {
  console.assert((await countBookPlies("1. e4 e5 2. Nf3 Nc6 3. Bb5")) === 5, "Ruy Lopez is book");
  console.assert((await countBookPlies("1. d4 d5 2. Bf4 Bd7")) === 3, "2...Bd7 is not book");
  console.assert((await countBookPlies("1. h4 e5 2. e4")) === 2, "1.h4 e5 is listed, 2.e4 after it isn't");
  console.assert((await openingName("1. e4 e5 2. Nf3 Nc6 3. Bb5 h5 4. a4")) === "Ruy Lopez", "keeps the last known name");
  console.assert((await openingName("1. Nf3 Nc6 2. e4 e5 3. Bb5")) === "Ruy Lopez", "finds it by position, not move order");
  console.log("book.ts ok");
}
