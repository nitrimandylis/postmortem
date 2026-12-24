// How the desktop app is put together. `bunx electrobun dev` runs it, `bunx electrobun build --env=stable` packages it.
import type { ElectrobunConfig } from "electrobun";
import packageJson from "./package.json";

export default {
  // The version lives in package.json, so `bun pm version` bumps it and tags the release in one step.
  app: { name: "postmortem", identifier: "dev.nick.postmortem", version: packageJson.version },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/desktop.ts" },
    // Runs in the window before the page and connects it to desktop.ts. Becomes views://bridge/index.js.
    views: { bridge: { entrypoint: "src/bridge.ts" } },
    // app.html is the window's page (views://main/app.html). The openings are read by the bundled code
    // in app/bun/, so data/ stays one level up from it like in the repo.
    copy: {
      "src/app.html": "views/main/app.html",
      "assets": "views/main/assets", // pieces and fonts, so nothing is loaded from the internet
      "data/openings.tsv": "data/openings.tsv",
    },
    // Made by `bun scripts/icon.ts`. The Mac one has light and dark variants (actool also makes a .icns fallback).
    mac: {
      icons: "postmortem.icon",
      // Ad-hoc signed: the build script sets ELECTROBUN_DEVELOPER_ID to "-" (no Apple account) and skips notarizing.
      codesign: true,
    },
    win: { icon: "icon.png" },
    linux: { icon: "icon.png" },
  },
  // Page and app talk through the system webview, not through Electrobun's own localhost socket.
  runtime: { rpcTransport: "native" },
  release: {
    // Installed apps look for <platform>-update.json here. GitHub redirects this URL to the newest release's files.
    baseUrl: "https://github.com/nitrimandylis/postmortem/releases/latest/download",
    // ponytail: no delta patches, updates download the full ~35 MB bundle. Turn on if update size matters.
    generatePatch: false,
  },
} satisfies ElectrobunConfig;
