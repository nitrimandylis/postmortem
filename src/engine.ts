// Talks to the native Stockfish binary over UCI (plain text lines on stdin/stdout).

export type Score = { cp: number } | { mate: number };

export type Line = {
  score: Score; // from the side to move's point of view
  moves: string[]; // principal variation in UCI notation, e.g. ["e2e4", "e7e5"]
};

// How to install each program the app runs, per operating system.
const installCommands: Record<string, Record<string, string>> = {
  stockfish: {
    darwin: "brew install stockfish",
    win32: "winget install stockfish",
    linux: "sudo apt install stockfish",
  },
  claude: {
    darwin: "brew install --cask claude-code",
    win32: "irm https://claude.ai/install.ps1 | iex",
    linux: "curl -fsSL https://claude.ai/install.sh | bash",
  },
};

// Throws a readable error when a program the app runs is not installed, instead of Bun's "Executable not found".
// PATH is passed in because Bun.which, like Bun.spawn, ignores changes desktop.ts makes to process.env.PATH.
export function requireProgram(name: "stockfish" | "claude") {
  if (!Bun.which(name, { PATH: process.env.PATH })) {
    const install = installCommands[name]?.[process.platform] ?? installCommands[name]?.linux;
    throw new Error(`${name} is not installed. Install it with: ${install}`);
  }
}

export class Engine {
  private proc = Bun.spawn(["stockfish"], { stdin: "pipe", stdout: "pipe", env: process.env }); // env: so the PATH desktop.ts sets is used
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
    this.send("isready");
    await this.waitFor("readyok");
  }

  // Analyse one position with a fixed budget of positions searched ("nodes").
  // A node budget gives every position the same effort, unlike a fixed depth, which can explode
  // in winning positions. multipv = how many best lines to return (2 costs about twice as much).
  async analyse(fen: string, nodes: number, multipv: number): Promise<Line[]> {
    this.send(`setoption name MultiPV value ${multipv}`);
    this.send(`position fen ${fen}`);
    this.send(`go nodes ${nodes}`);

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
