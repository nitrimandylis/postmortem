// Draws the app icon: the blunder glyph "??" lit in pink on a dot-matrix grid, the same
// dot look as the Doto wordmark. White in light mode, black in dark mode.
// Writes postmortem.icon, the Icon Composer format: Electrobun compiles it with Xcode's actool,
// which also makes a plain .icns for older macOS. Also writes icon.png (light, rounded) for Windows and Linux.
// Run: bun scripts/icon.ts   (icon.png needs rsvg-convert from Homebrew's librsvg)
import { mkdirSync, rmSync } from "node:fs";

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

const size = 1024; // the system masks this square to its own icon shape
const margin = 148; // keeps the dot grid clear of the rounded corners
const columns = 11;
const pitch = (size - margin * 2) / columns;
const radius = pitch * 0.36;

// Lit dots: two glyphs side by side with one empty column between, centred in the grid.
const lit = new Set<string>();
for (let copy = 0; copy < 2; copy++) {
  for (let row = 0; row < glyph.length; row++) {
    for (let column = 0; column < 5; column++) {
      if (glyph[row]?.[column] === "#") {
        lit.add(`${copy * 6 + column},${row + 2}`);
      }
    }
  }
}

// One SVG of dots: either the lit ones or the unlit ones, in one colour.
function dotsSvg(wantLit: boolean, color: string): string {
  let dots = "";
  for (let row = 0; row < columns; row++) {
    for (let column = 0; column < columns; column++) {
      if (lit.has(`${column},${row}`) !== wantLit) continue;
      const x = margin + pitch * (column + 0.5);
      const y = margin + pitch * (row + 0.5);
      dots += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${radius.toFixed(1)}" fill="${color}"/>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${dots}</svg>\n`;
}

rmSync("postmortem.icon", { recursive: true, force: true });
mkdirSync("postmortem.icon/Assets", { recursive: true });
await Bun.write("postmortem.icon/Assets/glyph.svg", dotsSvg(true, "#ff0d50"));
await Bun.write("postmortem.icon/Assets/grid-light.svg", dotsSvg(false, "#e6e6e6"));
await Bun.write("postmortem.icon/Assets/grid-dark.svg", dotsSvg(false, "#2b2b2b"));

// Each grid layer is hidden in the other appearance.
const showInLightOnly = [{ value: false }, { appearance: "dark", value: true }];
const showInDarkOnly = [{ value: true }, { appearance: "dark", value: false }];

const iconJson = {
  "fill-specializations": [
    { value: { solid: "srgb:1.00000,1.00000,1.00000,1.00000" } },
    { appearance: "dark", value: { solid: "srgb:0.03922,0.03922,0.03922,1.00000" } },
  ],
  groups: [
    {
      layers: [
        { name: "glyph", "image-name": "glyph.svg", glass: false },
        { name: "grid-light", "image-name": "grid-light.svg", glass: false, "hidden-specializations": showInLightOnly },
        { name: "grid-dark", "image-name": "grid-dark.svg", glass: false, "hidden-specializations": showInDarkOnly },
      ],
      shadow: { kind: "neutral", opacity: 0.5 },
      translucency: { enabled: false, value: 0.5 },
    },
  ],
  "supported-platforms": { squares: ["macOS"] },
};
await Bun.write("postmortem.icon/icon.json", JSON.stringify(iconJson, null, 2) + "\n");
console.log("wrote postmortem.icon/");

// Windows and Linux take one flat PNG: the light version on a rounded square. 256px is the most Windows accepts.
const inner = (svg: string) => svg.replace(/<svg[^>]*>/, "").replace("</svg>\n", "");
const flat = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<rect width="${size}" height="${size}" rx="230" fill="#ffffff"/>${inner(dotsSvg(false, "#e6e6e6"))}${inner(dotsSvg(true, "#ff0d50"))}</svg>`;
const converted = Bun.spawnSync(["rsvg-convert", "-w", "256", "-h", "256", "-o", "icon.png"], { stdin: new TextEncoder().encode(flat) });
if (converted.exitCode !== 0) throw new Error(`rsvg-convert failed: ${converted.stderr}`);
console.log("wrote icon.png");
