// Draws one untrusted SVG for `renderSvgLogo`, which starts this file as a
// child process, so a crash in here ends only the child. It reads the SVG from
// stdin and writes one JSON `RenderOutcome` to stdout. It is JavaScript because
// Node loads it by path, and only JavaScript has the same path in `src/`, where
// tests run, and in `dist/`. Its one argument is how many milliseconds it may
// live.
//
// The renderer is resvg's WebAssembly build, which cannot reach the disk or the
// network: it has no way to call out. resvg's native build does read image
// files an SVG names, and ends its whole process when it runs out of memory.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buffer } from "node:stream/consumers";
import { Worker } from "node:worker_threads";

import { initWasm, Resvg } from "@resvg/resvg-wasm";

const LONGEST_SIDE = 1024;
const MEMORY_LIMIT_PAGES = 8192; // 64 KiB each, 512 MiB in all.
const WASM_HEADER_BYTES = 8;
const WASM_MEMORY_SECTION = 5;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

endAfter(Number(process.argv[2]));
try {
  const wasmPath = createRequire(import.meta.url).resolve(
    "@resvg/resvg-wasm/index_bg.wasm",
  );
  await initWasm(limitMemory(readFileSync(wasmPath)));
  process.stdout.write(JSON.stringify(render(await buffer(process.stdin))));
} catch (error) {
  // The caller reports the last line, which Node would make its own version.
  console.error(String(error));
  process.exitCode = 1;
}

/**
 * Ends this process when its time is up, because a caller that has died can no
 * longer stop it. Drawing holds the main thread, where a timer would never
 * fire, so the timer runs in a thread of its own. That thread does not keep a
 * finished process alive.
 *
 * @param {number} lifetimeMs
 */
function endAfter(lifetimeMs) {
  new Worker(
    `setTimeout(() => process.kill(process.pid, "SIGKILL"), ${lifetimeMs})`,
    { eval: true },
  ).unref();
}

/**
 * Draws the SVG, or names why it cannot be a logo. Every error the SVG itself
 * causes becomes a refusal.
 *
 * @param {Uint8Array} bytes
 * @returns {{ png: string } | { refusal: import("./logo-refused-error.js").LogoRefusal }}
 */
function render(bytes) {
  try {
    const svg = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const drawing = new Resvg(svg);
    if (!statesSize(svg)) return { refusal: "no_size" };

    const { width, height } = exactSize(drawing);
    const longest = Math.max(width, height);
    if ((Math.min(width, height) * LONGEST_SIDE) / longest < 1) {
      return { refusal: "too_thin" };
    }
    const image = new Resvg(svg, {
      fitTo: {
        mode: width >= height ? "width" : "height",
        value: LONGEST_SIDE,
      },
    }).render();
    if (!hasVisiblePixel(image.pixels)) return { refusal: "draws_nothing" };
    return { png: Buffer.from(image.asPng()).toString("base64") };
  } catch (error) {
    return { refusal: refusalFor(error) };
  }
}

/**
 * Tells what the renderer's failure means. It traps when it runs out of memory
 * or stack, and otherwise reports by message only.
 *
 * @param {unknown} error
 */
function refusalFor(error) {
  if (
    error instanceof WebAssembly.RuntimeError ||
    error instanceof RangeError
  ) {
    return "too_complex";
  }
  const message = String(error);
  if (message.includes("nodes limit reached")) return "too_complex";
  if (message.includes("invalid size")) return "no_size";
  return "not_svg";
}

/**
 * Whether the root element gives a usable size or view box. Without either,
 * resvg invents a size from what is drawn. The SVG has already been parsed, so
 * its comments are closed and its first `svg` tag is the root.
 *
 * @param {string} svg
 */
function statesSize(svg) {
  const root = /<(?:[\w.-]+:)?svg(?=[\s/>])(?:[^"'>]|"[^"]*"|'[^']*')*>/.exec(
    svg.replace(/<!--[\s\S]*?-->/g, ""),
  );
  const attributes = new Map(
    [
      ...(root?.[0] ?? "").matchAll(
        /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
      ),
    ].map(([, name, double, single]) => [name, double ?? single]),
  );
  const viewBox = (attributes.get("viewBox") ?? "").trim().split(/[\s,]+/);
  /** @param {string} side */
  const isLength = (side) =>
    isPositive(
      (attributes.get(side) ?? "")
        .trim()
        .replace(/(?:em|ex|px|in|cm|mm|pt|pc)$/, ""),
    );
  return (
    (viewBox.length === 4 &&
      viewBox.every((number) => NUMBER.test(number)) &&
      viewBox.slice(2).every(isPositive)) ||
    (isLength("width") && isLength("height"))
  );
}

/**
 * Whether an attribute holds a number a picture can be sized by.
 *
 * @param {string} text
 */
function isPositive(text) {
  return NUMBER.test(text) && Number(text) > 0;
}

/**
 * Reads the size from resvg's own rewriting of the SVG, because its `width` and
 * `height` are rounded to whole pixels, which would misjudge a tiny drawing.
 *
 * @param {InstanceType<typeof Resvg>} drawing
 */
function exactSize(drawing) {
  const [, width, height] =
    /^<svg width="([\d.]+)" height="([\d.]+)"/.exec(drawing.toString()) ?? [];
  if (width === undefined || height === undefined) {
    throw new Error("resvg did not report a size");
  }
  return { width: Number(width), height: Number(height) };
}

/**
 * Whether any pixel of an RGBA picture is not fully transparent.
 *
 * @param {Uint8Array} pixels
 */
function hasVisiblePixel(pixels) {
  for (let alpha = 3; alpha < pixels.length; alpha += 4) {
    if (pixels[alpha] !== 0) return true;
  }
  return false;
}

/**
 * Gives the renderer's one memory a maximum, which its build leaves out, so an
 * SVG asking for more fails instead of taking up to 4 GiB from the machine. A
 * WebAssembly file is a header, then sections of an ID, a length, and content.
 *
 * @param {Buffer} wasm
 */
function limitMemory(wasm) {
  let offset = WASM_HEADER_BYTES;
  while (offset < wasm.length) {
    const start = offset;
    const id = wasm[offset];
    const length = readUnsigned(wasm, offset + 1);
    const end = length.next + length.value;
    if (id === WASM_MEMORY_SECTION) {
      // One memory, whose flag byte 0 says that only a minimum follows.
      const [count, flags] = wasm.subarray(length.next, end);
      if (count !== 1 || flags !== 0) break;
      const limits = [
        ...[count, 1],
        ...wasm.subarray(length.next + 2, end),
        ...unsigned(MEMORY_LIMIT_PAGES),
      ];
      return Buffer.concat([
        wasm.subarray(0, start),
        Buffer.from([id, ...unsigned(limits.length), ...limits]),
        wasm.subarray(end),
      ]);
    }
    offset = end;
  }
  throw new Error("The SVG renderer's memory could not be limited");
}

/**
 * Reads WebAssembly's variable-length integer: seven bits a byte, lowest first.
 *
 * @param {Buffer} bytes
 * @param {number} offset
 */
function readUnsigned(bytes, offset) {
  let value = 0;
  for (let shift = 0; ; shift += 7) {
    const byte = bytes[offset++] ?? 0;
    value |= (byte & 0x7f) << shift;
    if (byte < 0x80) return { value, next: offset };
  }
}

/**
 * Writes the integer `readUnsigned` reads.
 *
 * @param {number} value
 * @returns {number[]}
 */
function unsigned(value) {
  return value < 0x80
    ? [value]
    : [(value & 0x7f) | 0x80, ...unsigned(value >>> 7)];
}
