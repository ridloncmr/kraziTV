import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeProcessSpawner, type SpawnedProcess } from "@krazitv/process";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  type TestContext,
  vi,
} from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../testing/fake-process.js";
import { pngDataUri, readPng } from "../testing/png-pixels.js";
import type { LogoRefusal } from "./logo-refused-error.js";
import { renderSvgLogo } from "./render-svg-logo.js";

const LIME = [0, 255, 0, 255];
const RED = [255, 0, 0, 255];
const CLEAR = [0, 0, 0, 0];
// Fills the left half of a 10 by 10 picture and leaves the right half clear.
const LEFT_HALF = '<rect width="5" height="10" fill="lime"/>';

// Above the renderer's own 10 s limit, so a slow machine reports that instead.
const TEST_TIMEOUT_MS = 20_000;

let folder: string;
let redPng: Uint8Array;
let redPngPath: string;
let secretPath: string;
let server: Server;
let address: string;
let requests: string[];

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "krazitv-logo-"));
  redPng = await render('<rect width="10" height="10" fill="red"/>');
  redPngPath = join(folder, "red.png");
  await writeFile(redPngPath, redPng);
  secretPath = join(folder, "secret.txt");
  await writeFile(secretPath, LEFT_HALF);

  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.end(redPng);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, TEST_TIMEOUT_MS);

beforeEach(() => {
  requests = [];
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(folder, { recursive: true, force: true });
});

// Wraps drawing elements in a root element, 10 by 10 unless told otherwise.
function svg(content: string, size = 'width="10" height="10"', prolog = "") {
  return `${prolog}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${size}>${content}</svg>`;
}

// Draws a wrapped SVG and returns the PNG's bytes.
function render(content: string, size?: string, prolog?: string) {
  return renderSvgLogo(Buffer.from(svg(content, size, prolog)));
}

// Expects one refusal, with words the owner can read.
async function expectRefusal(
  result: Promise<unknown>,
  code: LogoRefusal,
): Promise<void> {
  await expect(result).rejects.toMatchObject({
    name: "LogoRefusedError",
    code,
    message: expect.stringMatching(/^This .+\.$/),
  });
}

// Starts real children and keeps each one, to look at after the call settles.
function watchedSpawner() {
  const spawner = new NodeProcessSpawner();
  const spawn = vi.spyOn(spawner, "spawn");
  const child = () => spawn.mock.results[0]?.value as SpawnedProcess;
  return { spawner, spawn, child };
}

// Draws for hours unless something stops it.
const ENDLESS = Buffer.from(
  svg(
    '<filter id="f"><feTurbulence baseFrequency="1" numOctaves="100000000"/></filter><rect width="10" height="10" filter="url(#f)"/>',
  ),
);

const RENDERER_PATH = fileURLToPath(
  new URL("./render-svg-child.js", import.meta.url),
);
const ANNOUNCE_DRAWING = new URL(
  "../testing/announce-drawing.js",
  import.meta.url,
).href;

// Starts the command it is given on its own input and output, and reports that
// child's ID on stdout. When it is killed, the child keeps those pipes.
const CALLER = `
  const [command, ...args] = process.argv.slice(1);
  const child = require("node:child_process").spawn(command, args, {
    stdio: "inherit",
  });
  process.stdout.write(String(child.pid));
`;

/**
 * Draws for hours in a real renderer that may live for `lifetimeMs`, and kills
 * the renderer's caller once it says it is drawing. Settles when the renderer
 * has ended, with whether it was drawing when its caller was killed.
 */
async function orphanWhileDrawing(
  lifetimeMs: number,
  onTestFinished: TestContext["onTestFinished"],
): Promise<boolean> {
  const caller = new NodeProcessSpawner().spawn({
    command: process.execPath,
    args: [
      ...["-e", CALLER, process.execPath, "--import", ANNOUNCE_DRAWING],
      ...[RENDERER_PATH, String(lifetimeMs)],
    ],
    input: ENDLESS,
  });
  let rendererId = "";
  let announced = "";
  let ended = false;
  caller.stdout.on("data", (chunk: Buffer) => {
    rendererId += chunk.toString();
  });
  caller.stderr.on("data", (chunk: Buffer) => {
    announced += chunk.toString();
    if (announced === "drawing") caller.terminate("SIGKILL");
  });
  // Only for a renderer that did not end by itself. It still holds its pipes,
  // so its ID is still its own. Any ID but a whole one above 1 could name this
  // test's own process group, or every process there is.
  onTestFinished(() => {
    if (ended) return;
    caller.terminate("SIGKILL");
    const id = /^\d+$/.test(rendererId) ? Number(rendererId) : 0;
    if (Number.isSafeInteger(id) && id > 1) process.kill(id, "SIGKILL");
  });

  // Settles once the pipes are closed, which only the renderer's end does.
  const exit = await caller.exited;
  ended = true;
  expect(["", "drawing"]).toContain(announced);
  // A caller that was not killed ended because its renderer already had.
  return exit.signal === "SIGKILL";
}

describe("renderSvgLogo", { timeout: TEST_TIMEOUT_MS }, () => {
  it("draws a plain logo with its transparency", async () => {
    const png = await readPng(await render(LEFT_HALF));

    expect([png.width, png.height]).toEqual([1024, 1024]);
    expect(png.at(0.25, 0.5)).toEqual(LIME);
    expect(png.at(0.75, 0.5)).toEqual(CLEAR);
  });

  it.each([
    ["wide", 'width="20" height="10"', 1024, 512],
    ["tall", 'width="10" height="20"', 512, 1024],
    ["sized by its view box only", 'viewBox="0 0 20 10"', 1024, 512],
    ["smaller than one pixel", 'viewBox="0 0 0.2 0.4"', 512, 1024],
    [
      "nearly square",
      'width="10.3" height="10.4"',
      expect.closeTo(1014, -1),
      1024,
    ],
    ["enormous", 'width="1e9" height="1e9" viewBox="0 0 10 10"', 1024, 1024],
  ])(
    "makes the longest side 1024 pixels when it is %s",
    async (_name, size, width, height) => {
      const png = await readPng(await render(LEFT_HALF, size));

      expect([png.width, png.height]).toEqual([width, height]);
    },
  );

  it.each([
    ["a script", () => "<script>while (true) {}</script>"],
    [
      "an event attribute",
      () => `<g onload="fetch('${address}')" onclick="alert(1)"/>`,
    ],
    [
      "an image at an address",
      () => `<image href="${address}/a.png" x="5" width="5" height="10"/>`,
    ],
    [
      "an image at a file path",
      () => `<image href="${redPngPath}" x="5" width="5" height="10"/>`,
    ],
    [
      "an image at a file address",
      () =>
        `<image xlink:href="${pathToFileURL(redPngPath).href}" x="5" width="5" height="10"/>`,
    ],
    [
      "a file inside an embedded SVG",
      () => {
        const inner = svg(
          `<image href="${redPngPath}" width="10" height="10"/>`,
        );
        return `<image href="data:image/svg+xml;base64,${Buffer.from(inner).toString("base64")}" x="5" width="5" height="10"/>`;
      },
    ],
    [
      "a filter's file",
      () =>
        `<filter id="f"><feImage href="${redPngPath}"/></filter><rect x="5" width="5" height="10" filter="url(#f)"/>`,
    ],
    ["an external use", () => `<use href="${address}/a.svg#part" x="5"/>`],
    [
      "an external stylesheet and font",
      () =>
        `<style>@import url("${address}/a.css"); @font-face { font-family: a; src: url("${address}/a.woff"); }</style>
         <text x="5" y="9" font-family="a">Hi</text>`,
    ],
  ])("leaves out %s and draws the rest", async (_name, part) => {
    const png = await readPng(await render(part() + LEFT_HALF));

    expect(png.at(0.25, 0.5)).toEqual(LIME);
    expect(png.at(0.75, 0.5)).toEqual(CLEAR);
    expect(requests).toEqual([]);
  });

  it("draws a picture embedded in the SVG itself", async () => {
    const image = `<image href="${pngDataUri(redPng)}" x="5" width="5" height="10" preserveAspectRatio="none"/>`;
    const png = await readPng(await render(LEFT_HALF + image));

    expect(png.at(0.75, 0.5)).toEqual(RED);
  });

  it("refuses an entity that names a local file", async () => {
    const prolog = `<!DOCTYPE svg [<!ENTITY file SYSTEM "${pathToFileURL(secretPath).href}">]>`;

    await expectRefusal(
      render(`&file;${LEFT_HALF}`, undefined, prolog),
      "not_svg",
    );
  });

  it("refuses entities that expand without end", async () => {
    const levels = Array.from(
      { length: 9 },
      (_, level) => `<!ENTITY e${level + 1} "${`&e${level};`.repeat(10)}">`,
    );
    const prolog = `<!DOCTYPE svg [<!ENTITY e0 "ha">${levels.join("")}]>`;

    await expectRefusal(
      render(`<text>&e9;</text>${LEFT_HALF}`, undefined, prolog),
      "not_svg",
    );
  });

  it("draws a file whose type and namespaces are entities, as Illustrator writes them", async () => {
    const png = await renderSvgLogo(
      Buffer.from(
        `<?xml version="1.0" encoding="utf-8"?><!-- <svg> -->
         <!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "${address}/svg11.dtd" [
           <!ENTITY ns_svg "http://www.w3.org/2000/svg">
         ]>
         <svg xmlns="&ns_svg;" width="10" height="10">${LEFT_HALF}</svg>`,
      ),
    );

    expect((await readPng(png)).at(0.25, 0.5)).toEqual(LIME);
    expect(requests).toEqual([]);
  });

  it.each([
    ["text that is not XML", Buffer.from("hello")],
    ["nothing", Buffer.alloc(0)],
    ["a web page", Buffer.from("<html><body/></html>")],
    ["bytes that are not text", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff])],
  ])("refuses %s", async (_name, bytes) => {
    await expectRefusal(renderSvgLogo(bytes), "not_svg");
  });

  it.each([
    ["no size", ""],
    ["only a width", 'width="10"'],
    ["a size relative to a page", 'width="100%" height="100%"'],
    ["a height of zero", 'width="10" height="0"'],
    ["a width that is not a number", 'width="abc" height="10"'],
    ["a view box that is not numbers", 'viewBox="junk"'],
    ["a view box holding something else", 'viewBox="0 0 NaN 10"'],
    ["a view box of three numbers", 'viewBox="0 0 10"'],
    ["an empty view box", 'viewBox="0 0 0 0"'],
  ])("refuses an SVG with %s", async (_name, size) => {
    await expectRefusal(render(LEFT_HALF, size), "no_size");
  });

  it.each([
    ["is empty", ""],
    ["holds only text", '<text y="9">Hi</text>'],
    ["is invisible", '<rect width="5" height="5" opacity="0"/>'],
    ["draws outside its frame", '<rect x="50" width="5" height="5"/>'],
  ])("refuses an SVG that %s", async (_name, content) => {
    await expectRefusal(render(content), "draws_nothing");
  });

  it("refuses an SVG too thin to have a pixel across", async () => {
    await expectRefusal(
      render(LEFT_HALF, 'width="100000" height="1"'),
      "too_thin",
    );
  });

  it("refuses references that multiply without end", async () => {
    const levels = Array.from(
      { length: 30 },
      (_, level) =>
        `<g id="g${level + 1}"><use href="#g${level}"/><use href="#g${level}"/></g>`,
    );

    await expectRefusal(
      render(`<g id="g0">${LEFT_HALF}</g>${levels.join("")}`),
      "too_complex",
    );
  });

  it("refuses an SVG that needs more memory than one logo may take", async () => {
    // Each group is drawn on its own 4 MiB layer, all of them held at once.
    const content =
      '<g opacity="0.9">'.repeat(800) + LEFT_HALF + "</g>".repeat(800);

    await expectRefusal(render(content), "too_complex");
  });

  it("stops an SVG that would draw for hours, leaving no child", async () => {
    const { spawner, child } = watchedSpawner();

    await expectRefusal(
      renderSvgLogo(ENDLESS, { timeoutMs: 1_000, spawner }),
      "too_complex",
    );
    // False only for a child that has ended.
    expect(child().terminate("SIGKILL")).toBe(false);
  });

  it(
    "ends by itself, even while drawing, when its caller was killed",
    { timeout: 120_000 },
    async ({ onTestFinished, signal }) => {
      // A renderer whose time was up before its caller was killed proves
      // nothing, so a machine too slow for one lifetime gets a longer one.
      let lifetimeMs = 2_000;
      while (!(await orphanWhileDrawing(lifetimeMs, onTestFinished))) {
        signal.throwIfAborted();
        lifetimeMs *= 2;
      }
    },
  );

  it("lets the renderer live longer than its caller waits for it", async () => {
    const spawner = new FakeProcessSpawner();
    const child = new FakeProcess();
    spawner.enqueue(child);
    const drawing = renderSvgLogo(ENDLESS, { timeoutMs: 1_000, spawner });
    child.stdout.write(JSON.stringify({ refusal: "too_complex" }));
    child.exit({ code: 0, signal: null });

    await expectRefusal(drawing, "too_complex");
    expect(spawner.spawnCalls[0]?.args).toEqual([RENDERER_PATH, "6000"]);
  });

  it("stops a cancelled drawing, leaving no child", async () => {
    const { spawner, child } = watchedSpawner();
    const cancel = new AbortController();
    const drawing = renderSvgLogo(ENDLESS, { signal: cancel.signal, spawner });
    cancel.abort(new Error("The upload was cancelled"));

    await expect(drawing).rejects.toThrow("The upload was cancelled");
    expect(child().terminate("SIGKILL")).toBe(false);
  });

  it("starts nothing for a drawing cancelled beforehand", async () => {
    const { spawner, spawn } = watchedSpawner();

    await expect(
      renderSvgLogo(ENDLESS, { signal: AbortSignal.abort(), spawner }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(spawn).not.toHaveBeenCalled();
  });

  it(
    "outlives a renderer that kills itself, and draws the next SVG",
    { timeout: 120_000 },
    async () => {
      const { spawner, spawn } = watchedSpawner();
      // So large a file is slow to draw on a busy machine.
      const timeoutMs = 60_000;
      // Far more than a pipe holds, so writing to the dead child fails as well.
      const large = Buffer.from(svg(LEFT_HALF + " ".repeat(4 * 1024 * 1024)));
      spawn.mockImplementationOnce((request) =>
        new NodeProcessSpawner().spawn({
          ...request,
          args: ["-e", "process.kill(process.pid, 'SIGKILL')"],
        }),
      );

      await expect(
        renderSvgLogo(large, { timeoutMs, spawner }),
      ).rejects.toThrow("The SVG renderer was terminated by SIGKILL");
      const png = await readPng(
        await renderSvgLogo(large, { timeoutMs, spawner }),
      );
      expect(png.at(0.25, 0.5)).toEqual(LIME);
    },
  );

  it.each([
    [
      "an illegal instruction",
      { code: null, signal: "SIGILL" },
      "The SVG renderer was terminated by SIGILL",
    ],
    [
      "an error of its own",
      { code: 1, signal: null },
      "The SVG renderer exited with code 1: no WebAssembly",
    ],
  ] as const)(
    "reports a renderer ended by %s as a failure, not a bad file",
    async (_name, exit, message) => {
      const spawner = new FakeProcessSpawner();
      const child = new FakeProcess();
      spawner.enqueue(child);
      const drawing = renderSvgLogo(Buffer.from(svg(LEFT_HALF)), { spawner });
      // Even with a whole answer written, a crashed child is not believed.
      child.stdout.write(JSON.stringify({ png: "" }));
      if (exit.code !== null) child.stderr.write("no WebAssembly\n");
      child.exit(exit);

      await expect(drawing).rejects.toMatchObject({ name: "Error", message });
    },
  );

  it("stops a renderer that writes too much", async () => {
    const spawner = new FakeProcessSpawner();
    const child = new FakeProcess();
    spawner.enqueue(child);
    const drawing = renderSvgLogo(Buffer.from(svg(LEFT_HALF)), { spawner });
    child.stdout.write(Buffer.alloc(8 * 1024 * 1024 + 1));
    await vi.waitFor(() =>
      expect(child.terminationSignals).toEqual(["SIGTERM"]),
    );
    child.exit({ code: null, signal: "SIGTERM" });

    await expect(drawing).rejects.toMatchObject({
      name: "Error",
      message: "The SVG renderer wrote too much",
    });
  });

  it.each([
    ["nothing", "", "SyntaxError"],
    ["half an answer", '{"png":"', "SyntaxError"],
    ["an answer without a picture", "{}", "TypeError"],
  ])(
    "reports a renderer that wrote %s as a failure, not a bad file",
    async (_name, answer, name) => {
      const spawner = new FakeProcessSpawner();
      const child = new FakeProcess();
      spawner.enqueue(child);
      const drawing = renderSvgLogo(Buffer.from(svg(LEFT_HALF)), { spawner });
      child.stdout.write(answer);
      child.exit({ code: 0, signal: null });

      await expect(drawing).rejects.toMatchObject({ name });
    },
  );

  it("draws a picture that hardly compresses", async () => {
    const noise =
      '<filter id="f"><feTurbulence baseFrequency="0.9"/></filter><rect width="10" height="10" filter="url(#f)"/>';

    const png = await render(
      noise,
      'width="1024" height="1024" viewBox="0 0 10 10"',
    );
    expect(png.length).toBeGreaterThan(1024 * 1024);
  });
});
