// Run with bun so the dashboard's TSX mark is the single source of geometry.
import { writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { Logo } from "../src/components/logo.tsx";
import tokens from "../src/styles/dify-tokens/tokens.json" with { type: "json" };

const output = (name) => new URL(`../public/${name}`, import.meta.url);
async function icon(size, name) {
  const svg = renderToStaticMarkup(createElement(Logo, { size })).replace(
    /var\((--[\w-]+)\)/g,
    (_, token) => tokens.color.light[token].$value,
  );
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  await writeFile(output(name), png);
  return png;
}

const sizes = [16, 32];
const frames = await Promise.all(sizes.map((size) => icon(size, `favicon-${size}x${size}.png`)));
await icon(180, "apple-touch-icon.png");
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
