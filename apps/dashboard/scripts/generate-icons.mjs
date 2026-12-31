// Run with bun so the dashboard's TSX mark is the single source of geometry.
import { writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { Logo } from "../src/components/logo.tsx";
import tokens from "../src/styles/dify-tokens/tokens.json" with { type: "json" };

const output = (name) => new URL(`../public/${name}`, import.meta.url);
const lightColor = (token) => tokens.color.light[token].$value;

function renderLogoSvg(size, { borderless = false } = {}) {
  let svg = renderToStaticMarkup(createElement(Logo, { size })).replace(
    /var\((--[\w-]+)\)/g,
    (_, token) => lightColor(token),
  );
  if (!svg.includes("xmlns=")) {
    svg = svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
  }
  if (borderless) {
    svg = svg.replace(/<rect[^>]*>(?:<\/rect>)?/, `<rect width="64" height="64" fill="${lightColor("--color-background-default")}"/>`);
  }
  return svg;
}

async function icon(size, name, { flatten = false, borderless = false } = {}) {
  const svg = renderLogoSvg(size, { borderless });
  let pipeline = sharp(Buffer.from(svg));
  if (flatten) {
    pipeline = pipeline.flatten({ background: lightColor("--color-background-default") });
  }
  const png = await pipeline.png().toBuffer();
  await writeFile(output(name), png);
  return png;
}

// Crisp scalable SVG favicon for modern browsers.
await writeFile(output("favicon.svg"), renderLogoSvg(64) + "\n");

const sizes = [16, 32];
const frames = await Promise.all(sizes.map((size) => icon(size, `favicon-${size}x${size}.png`)));
// iOS applies its own mask and turns transparent corners black; use a full-bleed white tile.
await icon(180, "apple-touch-icon.png", { flatten: true, borderless: true });
for (const size of [192, 512]) await icon(size, `android-chrome-${size}x${size}.png`);

// ICONDIR followed by one ICONDIRENTRY per embedded PNG.
const directory = Buffer.alloc(6 + 16 * frames.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
let offset = directory.length;
frames.forEach((png, index) => {
  const entry = 6 + index * 16;
  directory[entry] = directory[entry + 1] = sizes[index];
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
});
await writeFile(output("favicon.ico"), Buffer.concat([directory, ...frames]));
