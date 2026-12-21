// How the desktop app is put together. `bunx electrobun dev` runs it, `bunx electrobun build --env=stable` packages it.
import type { ElectrobunConfig } from "electrobun";

export default {
  app: { name: "postmortem", identifier: "dev.nick.postmortem", version: "0.1.0" },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/desktop.ts" },
    // Files the server reads at runtime. The bundled code lands in app/bun/, so these keep
    // the same relative places they have in the repo (app.html beside the code, data/ one level up).
    copy: {
      "src/app.html": "bun/app.html",
      "data/openings.tsv": "data/openings.tsv",
    },
    // Made by `bun scripts/icon.ts`. Light and dark variants; actool also makes a .icns fallback.
    mac: { icons: "postmortem.icon" },
  },
} satisfies ElectrobunConfig;
