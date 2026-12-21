// How the desktop app is put together. `bunx electrobun dev` runs it, `bunx electrobun build --env=stable` packages it.
import type { ElectrobunConfig } from "electrobun";
import packageJson from "./package.json";

export default {
  // The version lives in package.json, so `bun pm version` bumps it and tags the release in one step.
  app: { name: "postmortem", identifier: "dev.nick.postmortem", version: packageJson.version },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/desktop.ts" },
    // Files the server reads at runtime. The bundled code lands in app/bun/, so these keep
    // the same relative places they have in the repo (app.html beside the code, data/ one level up).
    copy: {
      "src/app.html": "bun/app.html",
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
  release: {
    // Installed apps look for <platform>-update.json here. GitHub redirects this URL to the newest release's files.
    baseUrl: "https://github.com/nitrimandylis/postmortem/releases/latest/download",
    // ponytail: no delta patches, updates download the full ~35 MB bundle. Turn on if update size matters.
    generatePatch: false,
  },
} satisfies ElectrobunConfig;
