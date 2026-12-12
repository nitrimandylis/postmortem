// Talks to the native Stockfish binary over UCI (plain text lines on stdin/stdout).

export type Score = { cp: number } | { mate: number };

export type Line = {
  score: Score; // from the side to move's point of view
  moves: string[]; // principal variation in UCI notation, e.g. ["e2e4", "e7e5"]
};

export class Engine {
  private proc = Bun.spawn(["stockfish"], { stdin: "pipe", stdout: "pipe" });
  private reader = this.proc.stdout.getReader();
  private buffer = "";
  private decoder = new TextDecoder();

  private send(command: string) {
    this.proc.stdin.write(command + "\n");
    this.proc.stdin.flush();
  }

  // Read one full line from Stockfish's output.
  private async readLine(): Promise<string> {
    while (!this.buffer.includes("\n")) {
      const chunk = await this.reader.read();
      if (chunk.done) throw new Error("Stockfish exited");
      this.buffer += this.decoder.decode(chunk.value);
    }
    const end = this.buffer.indexOf("\n");
    const line = this.buffer.slice(0, end).trim();
    this.buffer = this.buffer.slice(end + 1);
    return line;
  }

  private async waitFor(word: string) {
    while (true) {
      const line = await this.readLine();
      if (line.startsWith(word)) return line;
    }
  }

  async start(threads: number, hashMb: number) {
    this.send("uci");
    await this.waitFor("uciok");
    this.send(`setoption name Threads value ${threads}`);
    this.send(`setoption name Hash value ${hashMb}`);
    this.send("setoption name MultiPV value 2");
    this.send("isready");
    await this.waitFor("readyok");
  }

  // Analyse one position. Returns the best line and (if it exists) the second best.
  async analyse(fen: string, depth: number, maxMs = 3000): Promise<Line[]> {
    this.send(`position fen ${fen}`);
    // The time cap stops runaway searches in near-mate positions.
    this.send(`go depth ${depth} movetime ${maxMs}`);

    // Each new "info ... multipv N" line overwrites the previous one for that N,
    // so when "bestmove" arrives we hold the deepest result for each line.
    const lines: Line[] = [];
    while (true) {
      const line = await this.readLine();
      if (line.startsWith("bestmove")) break;
      if (!line.startsWith("info") || !line.includes(" pv ")) continue;

      const words = line.split(" ");
      const multipv = Number(words[words.indexOf("multipv") + 1] ?? 1);
      const scoreAt = words.indexOf("score");
      const kind = words[scoreAt + 1];
      const value = Number(words[scoreAt + 2]);
      const score: Score = kind === "mate" ? { mate: value } : { cp: value };
      const moves = words.slice(words.indexOf("pv") + 1);
      lines[multipv - 1] = { score, moves };
    }
    return lines;
  }

  async newGame() {
    this.send("ucinewgame");
    this.send("isready");
    await this.waitFor("readyok");
  }

  quit() {
    this.send("quit");
  }
}
