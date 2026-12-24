// Downloads the Nippo font into assets/fonts, once. `bun run web`, `desktop` and `build` run it first.
// Nippo's license (fontshare.com/licenses/itf-ffl) allows shipping it inside an app but not putting the
// files in a public repository, so they are in .gitignore and fetched here instead.
// Without internet the app still works, its text just falls back to the system font.

import { join } from "node:path";

const folder = join(import.meta.dir, "..", "assets", "fonts");

for (const weight of [400, 500, 700]) {
  const file = Bun.file(join(folder, `nippo-${weight}.woff2`));
  if (await file.exists()) continue;
  try {
    const css = await (await fetch(`https://api.fontshare.com/v2/css?f[]=nippo@${weight}`)).text();
    const address = css.match(/url\('(\/\/[^']+\.woff2)'\)/)?.[1];
    if (!address) throw new Error("no font address in Fontshare's answer");
    const response = await fetch("https:" + address);
    if (!response.ok) throw new Error(`Fontshare answered ${response.status}`);
    await Bun.write(file, await response.arrayBuffer());
    console.log(`downloaded Nippo ${weight}`);
  } catch (error) {
    console.error(`could not download Nippo ${weight}: ${error}`);
    // A release must not go out without its font, so CI stops here.
    if (process.env.CI) process.exit(1);
  }
}
