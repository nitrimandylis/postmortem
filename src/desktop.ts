// The desktop app: shows app.html in a native window and answers it with the code in server.ts, without a port.
// Run with `bunx electrobun dev`, package with `bunx electrobun build --env=stable`.

import { ApplicationMenu, BrowserView, BrowserWindow, Updater, Utils } from "electrobun/main";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { Bridge } from "./bridge";

const isMac = process.platform === "darwin";

// A double-clicked app gets a bare PATH, so stockfish and claude would not be found.
// These are the folders Homebrew, apt (/usr/games), winget (WinGet/Links) and the claude installer (~/.local/bin) put them in.
const extraFolders = [join(homedir(), ".local", "bin")];
if (isMac) extraFolders.push("/opt/homebrew/bin", "/usr/local/bin");
if (process.platform === "linux") extraFolders.push("/usr/local/bin", "/usr/games");
if (process.platform === "win32") extraFolders.push(join(homedir(), "AppData", "Local", "Microsoft", "WinGet", "Links"));
// Windows calls the variable "Path", and Bun only finds it under that exact name here.
const systemPath = process.env.PATH ?? process.env.Path ?? "";
delete process.env.Path; // two spellings at once would confuse the programs we start
process.env.PATH = [...extraFolders, systemPath].join(delimiter);
// Engine results and settings go in the app's own data folder, not inside the app bundle.
const dataFolder = join(Utils.paths.userData, "cache") + "/";
process.env.POSTMORTEM_CACHE = dataFolder;

// Imported here, not at the top, so the two settings above are in place before the server code reads them.
const server = await import("./server");
server.desktop.checkForUpdates = checkFromSettings;
server.desktop.openLink = (url) => {
  // On Linux openExternal can wait until the browser is closed, which freezes the app.
  if (process.platform === "linux") Bun.spawn(["xdg-open", url], { stdout: "ignore", stderr: "ignore" });
  else Utils.openExternal(url);
};
server.desktop.copyText = (text) => Utils.clipboardWriteText(text);

// The page asks for data through this instead of over HTTP (see bridge.ts), so no port is opened.
// The address is made up: handle() only looks at the path.
const rpc = BrowserView.defineRPC<Bridge>({
  handlers: {
    requests: {
      api: async ({ path, body }) => {
        const options = body === undefined
          ? {}
          : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
        const response = await server.handle(new Request("http://postmortem" + path, options));
        return { ok: response.ok, result: await response.json() };
      },
    },
    messages: {},
  },
});

// ?app=1 tells the page it runs in the desktop app (so it shows the updates setting).
// On the Mac the page's own titlebar sits beside the traffic lights, and the menu bar owns the ⌘ shortcuts
// (?desktop=1 does both). Windows and Linux keep the system titlebar and the page handles Ctrl shortcuts.
const win = new BrowserWindow({
  title: "postmortem",
  url: isMac ? "views://main/app.html?desktop=1&app=1" : "views://main/app.html?app=1",
  rpc,
  frame: { width: 1280, height: 860 },
  titleBarStyle: isMac ? "hiddenInset" : "default",
  hidden: process.platform === "linux",
});

// Give the page the keyboard, or the shortcuts only work after a click in it. The Mac does this by itself.
// Windows forgets it every time you switch to another app and back. Linux decides it when the window is shown,
// so there the window starts hidden and is shown once the page is inside.
if (process.platform === "win32") win.on("focus", () => win.activate());
let shown = false;
win.webview.on("dom-ready", () => {
  if (shown) return;
  shown = true;
  if (process.platform === "win32") win.activate();
  if (process.platform === "linux") win.show();
});

// ---------- menu bar (Mac) ----------
// Items with an `action` are handled by the page: the click is passed on to window.menuAction in app.html.
// Items with a `role` are the system's own (copy, paste, minimize...).
if (isMac) {
  ApplicationMenu.setApplicationMenu([
    {
      label: "postmortem",
      submenu: [
        { role: "about", label: "About postmortem" },
        { type: "divider" },
        { label: "Settings…", action: "settings", accelerator: "CommandOrControl+," },
        { label: "Check for Updates…", action: "check-updates" },
        { type: "divider" },
        { role: "hide", label: "Hide postmortem", accelerator: "CommandOrControl+h" },
        { role: "hideOthers", accelerator: "CommandOrControl+Alt+h" },
        { role: "showAll" },
        { type: "divider" },
        { role: "quit", label: "Quit postmortem", accelerator: "CommandOrControl+q" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo", accelerator: "CommandOrControl+z" },
        { role: "redo", accelerator: "CommandOrControl+Shift+z" },
        { type: "divider" },
        { role: "cut", accelerator: "CommandOrControl+x" },
        { role: "copy", accelerator: "CommandOrControl+c" },
        { role: "paste", accelerator: "CommandOrControl+v" },
        { role: "selectAll", accelerator: "CommandOrControl+a" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Check for New Games", action: "refresh", accelerator: "CommandOrControl+r" },
        { label: "Trends", action: "trends", accelerator: "CommandOrControl+t" },
        { type: "divider" },
        { label: "Actual Size", action: "zoomReset", accelerator: "CommandOrControl+0" },
        { label: "Zoom In", action: "zoomIn", accelerator: "CommandOrControl+=" },
        { label: "Zoom Out", action: "zoomOut", accelerator: "CommandOrControl+-" },
        { type: "divider" },
        { label: "Toggle Dark Mode", action: "toggleTheme" },
        { label: "Mute Sound", action: "toggleSound" },
        { label: "Keyboard Shortcuts", action: "shortcuts" },
        { type: "divider" },
        { role: "toggleFullScreen", accelerator: "CommandOrControl+Control+f" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize", accelerator: "CommandOrControl+m" },
        { role: "zoom" },
        { type: "divider" },
        { role: "bringAllToFront" },
      ],
    },
  ]);

}

// ---------- menu bar (Windows) ----------
// The same actions to click, but no accelerators: on Windows the page handles Ctrl+, Ctrl+= Ctrl+- Ctrl+0
// itself, and a menu shortcut as well would fire each one twice. Linux gets no menu: Electrobun leaves
// application menus unwired there on purpose (see its proc/linux.md), so the page shortcuts are all it has.
if (process.platform === "win32") {
  ApplicationMenu.setApplicationMenu([
    {
      label: "File",
      submenu: [
        { label: "Settings…", action: "settings" },
        { label: "Check for Updates…", action: "check-updates" },
        { type: "divider" },
        { role: "quit", label: "Exit" },
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Check for New Games", action: "refresh" },
        { label: "Trends", action: "trends" },
        { type: "divider" },
        { label: "Actual Size", action: "zoomReset" },
        { label: "Zoom In", action: "zoomIn" },
        { label: "Zoom Out", action: "zoomOut" },
        { type: "divider" },
        { label: "Toggle Dark Mode", action: "toggleTheme" },
        { label: "Mute Sound", action: "toggleSound" },
        { label: "Keyboard Shortcuts", action: "shortcuts" },
      ],
    },
  ]);
}

// Clicks from either menu bar.
if (isMac || process.platform === "win32") {
  ApplicationMenu.on("application-menu-clicked", (event) => {
    const action = (event as { data: { action: string } }).data.action;
    if (action === "check-updates") {
      offerUpdate(true).catch((error) => console.error("update check failed:", error));
      return;
    }
    // The page's own function, called with the action's name (see "menu and keys" in app.html).
    win.webview.executeJavascript(`window.menuAction(${JSON.stringify(action)})`);
  });
}

// ---------- updates ----------
// Look for a newer release on GitHub (release.baseUrl in electrobun.config.ts). Once it has
// downloaded, ask before restarting. "Later" just means it asks again on the next launch.
// `fromMenu` is true for "Check for Updates…", which also says when there is nothing new.
async function offerUpdate(fromMenu: boolean) {
  const info = await Updater.checkForUpdate();
  if (info.error) {
    if (!fromMenu) throw new Error(info.error);
    await Utils.showMessageBox({ title: "Update check failed", message: "Could not check for updates.", detail: info.error, buttons: ["OK"] });
    return;
  }
  if (!info.updateAvailable) {
    if (fromMenu) {
      await Utils.showMessageBox({ title: "No update", message: "postmortem is up to date.", buttons: ["OK"] });
    }
    return;
  }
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
  if (choice.response !== 0) return;
  if (isMac) await removeFinderFile();
  // Windows takes about a minute to swap the files, so say what the window is waiting for.
  showStatus("Installing the update, postmortem restarts by itself…");
  await Updater.applyUpdate();
  const error = Updater.updateInfo().error; // applyUpdate does not throw when it fails
  if (error) showStatus("The update failed: " + error);
}

function showStatus(text: string) {
  win.webview.executeJavascript(`setStatus(${JSON.stringify(text)})`);
}

// The "Check now" button in Settings. Returns the text shown next to it. A new version downloads in the
// background, and the same "Restart now?" question comes up when it is ready.
async function checkFromSettings(): Promise<string> {
  const info = await Updater.checkForUpdate();
  if (info.error) throw new Error(info.error);
  if (!info.updateAvailable) return "Up to date";
  offerUpdate(false).catch((error) => console.error("update failed:", error));
  return `Downloading ${info.version}`;
}

// The downloaded update waits in a folder beside the app. If that folder is on screen, Finder can drop a
// .DS_Store in it, and Electrobun then rejects the whole update (InvalidUpdateArchive) and reopens the
// old version, which asks to update again, forever. So delete the file just before applying.
async function removeFinderFile() {
  const recordPath = join(await Updater.appDataFolder(), "self-extraction", ".electrobun-prepared-update.json");
  const record = await Bun.file(recordPath).json();
  await rm(join(record.staging_path, ".DS_Store"), { force: true }); // force: no error if it is not there
}

// The launch check can be turned off in Settings, which the server saves in settings.json.
async function checkOnLaunch(): Promise<boolean> {
  try {
    const settings = await Bun.file(dataFolder + "settings.json").json();
    return settings.updates !== false;
  } catch {
    return true; // no settings saved yet
  }
}
if (await checkOnLaunch()) offerUpdate(false).catch((error) => console.error("update check failed:", error));
