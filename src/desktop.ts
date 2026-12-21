// The desktop app: starts the same local server as `bun src/server.ts`, then opens it in a native window.
// Run with `bunx electrobun dev`, package with `bunx electrobun build --env=stable`.

import { BrowserWindow, Updater, Utils } from "electrobun/main";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

const isMac = process.platform === "darwin";

// A double-clicked app gets a bare PATH, so stockfish and claude would not be found.
// These are the folders Homebrew, apt (/usr/games) and the claude installer (~/.local/bin) put them in.
const extraFolders = [join(homedir(), ".local", "bin")];
if (isMac) extraFolders.push("/opt/homebrew/bin", "/usr/local/bin");
if (process.platform === "linux") extraFolders.push("/usr/local/bin", "/usr/games");
process.env.PATH = [...extraFolders, process.env.PATH].join(delimiter);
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
  // On the Mac the page's own titlebar sits beside the traffic lights (?desktop=1 makes room for them).
  // Windows and Linux have no inset controls, so they keep the normal system titlebar.
  url: isMac ? "http://localhost:4747/?desktop=1" : "http://localhost:4747/",
  frame: { width: 1280, height: 860 },
  titleBarStyle: isMac ? "hiddenInset" : "default",
});

// Look for a newer release on GitHub (release.baseUrl in electrobun.config.ts). Once it has
// downloaded, ask before restarting. "Later" just means it asks again on the next launch.
async function offerUpdate() {
  const info = await Updater.checkForUpdate();
  if (!info.updateAvailable) return;
  await Updater.downloadUpdate();
  if (!Updater.updateInfo().updateReady) return;
  const choice = await Utils.showMessageBox({
    title: "Update ready",
    message: `postmortem ${info.version} is ready.`,
    detail: "Restart now to use it.",
    buttons: ["Restart", "Later"],
    defaultId: 0,
    cancelId: 1,
  });
  if (choice.response === 0) await Updater.applyUpdate();
}
offerUpdate().catch((error) => console.error("update check failed:", error));
