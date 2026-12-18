// The desktop app: starts the same local server as `bun src/server.ts`, then opens it in a native window.
// Run with `bunx electrobun dev`, package with `bunx electrobun build --env=stable`.

import { BrowserWindow, Utils } from "electrobun/main";
import { join } from "node:path";

// A double-clicked Mac app gets a bare PATH, so Homebrew's stockfish and claude would not be found.
process.env.PATH = `/opt/homebrew/bin:/usr/local/bin:${process.env.HOME}/.local/bin:${process.env.PATH}`;
// Engine results go in the app's own data folder, not inside the app bundle.
process.env.POSTMORTEM_CACHE = join(Utils.paths.userData, "cache") + "/";

// Imported here, not at the top, so the two settings above are in place before the server reads them.
try {
  await import("./server");
} catch (error) {
  // `bun src/server.ts` is already running on the port: use that one.
  if ((error as { code?: string }).code !== "EADDRINUSE") throw error;
}

new BrowserWindow({
  title: "postmortem",
  url: "http://localhost:4747/?desktop=1",
  frame: { width: 1280, height: 860 },
  titleBarStyle: "hiddenInset", // no title strip: the page's own titlebar sits beside the traffic lights
});
