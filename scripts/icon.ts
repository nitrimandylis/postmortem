// Draws the app icon: the blunder glyph "??" lit in pink on a dot-matrix grid, the same
// dot look as the Doto wordmark. Writes icon.svg and the icon.iconset folder Electrobun packs.
// Run: bun scripts/icon.ts   (needs rsvg-convert from Homebrew's librsvg)
import { mkdirSync } from "node:fs";

// One 5x7 question mark, # = lit dot.
const glyph = [
  ".###.",
  "#...#",
  "....#",
  "...#.",
  "..#..",
  ".....",
  "..#..",
];

const size = 1024;
const inset = 100; // macOS icon grid: the body is 824px with 100px around it
const body = size - inset * 2;
const margin = 96; // keeps the dot grid clear of the rounded corners
const columns = 11;
const pitch = (body - margin * 2) / columns;
const radius = pitch * 0.36;

// Lit dots: two glyphs side by side with one empty column between, centred in the grid.
const lit = new Set<string>();
const firstColumn = 0;
const firstRow = 2;
for (let copy = 0; copy < 2; copy++) {
  for (let row = 0; row < glyph.length; row++) {
    for (let column = 0; column < 5; column++) {
      if (glyph[row]?.[column] === "#") {
        lit.add(`${firstColumn + copy * 6 + column},${firstRow + row}`);
      }
    }
  }
}

let dots = "";
for (let row = 0; row < columns; row++) {
  for (let column = 0; column < columns; column++) {
    const x = inset + margin + pitch * (column + 0.5);
    const y = inset + margin + pitch * (row + 0.5);
    const color = lit.has(`${column},${row}`) ? "#ff0d50" : "#ebebeb";
    dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius.toFixed(1)}" fill="${color}"/>`;
  }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs>
  <linearGradient id="face" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f2f2f2"/>
  </linearGradient>
  <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
    <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000" flood-opacity="0.18"/>
  </filter>
</defs>
<rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="185" fill="url(#face)" filter="url(#shadow)"/>
<rect x="${inset + 1}" y="${inset + 1}" width="${body - 2}" height="${body - 2}" rx="184" fill="none" stroke="#e2e2e2" stroke-width="2"/>
${dots}
</svg>
`;

await Bun.write("icon.svg", svg);

// macOS wants these exact names in an .iconset.
mkdirSync("icon.iconset", { recursive: true });
for (const base of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const pixels = base * scale;
    const name = scale === 1 ? `icon_${base}x${base}.png` : `icon_${base}x${base}@2x.png`;
    const result = Bun.spawnSync(["rsvg-convert", "-w", `${pixels}`, "-h", `${pixels}`, "icon.svg", "-o", `icon.iconset/${name}`]);
    if (result.exitCode !== 0) throw new Error(`rsvg-convert failed for ${name}: ${result.stderr}`);
  }
}
console.log("wrote icon.svg and icon.iconset/");
