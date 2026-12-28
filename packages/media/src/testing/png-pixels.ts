import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { initWasm, Resvg } from "@resvg/resvg-wasm";

let ready: Promise<void> | undefined;

/** Decodes a PNG so a test can check its size and the color at a point. */
export async function readPng(png: Uint8Array) {
  ready ??= initWasm(
    readFileSync(
      createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm"),
    ),
  );
  await ready;
  // The header holds the size, and an SVG of that size draws the PNG unscaled.
  const header = Buffer.from(png);
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  const { pixels } = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <image width="${width}" height="${height}" href="${pngDataUri(png)}"/>
    </svg>`,
  ).render();
  return {
    width,
    height,
    /** The color at a fraction of the width and height, as red, green, blue, alpha. */
    at(x: number, y: number): number[] {
      const start =
        4 * (Math.floor(y * height) * width + Math.floor(x * width));
      return [...pixels.subarray(start, start + 4)];
    },
  };
}

/** Writes a PNG the way an SVG embeds one. */
export function pngDataUri(png: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}
