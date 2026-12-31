import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeProcess, FakeProcessSpawner } from "../../testing/fake-process.js";
import { generatedClip } from "../../testing/generated-clip.js";
import type { GeneratedClip } from "../contracts.js";
import { ClipRenderer } from "./clip-renderer.js";

const CLEAN_EXIT = { code: 0, signal: null };
const FAILED_EXIT = { code: 1, signal: null };
const FONT_FILE = "/home/owner/My Font.ttf";

let folder: string;
let file: string;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  folder = await mkdtemp(join(tmpdir(), "krazitv-clip-"));
  file = join(folder, "clip.mp4");
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(folder, { recursive: true });
});

/** A renderer over FFmpeg processes the test drives, and the version it then asks for. */
const setup = (renders = 1) => {
  const spawner = new FakeProcessSpawner();
  const versionSpawner = new FakeProcessSpawner();
  const processes = Array.from({ length: renders }, () => new FakeProcess());
  processes.forEach((process) => spawner.enqueue(process));
  const versions = [new FakeProcess(), new FakeProcess()];
  versions.forEach((version) => versionSpawner.enqueue(version));
  const renderer = new ClipRenderer({
    ffmpegPath: "ffmpeg",
    spawner,
    versionSpawner,
    fontFile: FONT_FILE,
  });
  const ask = (overrides: Partial<GeneratedClip> = {}, target = file) => {
    const cancel = new AbortController();
    const render = renderer.render(
      generatedClip(overrides),
      target,
      cancel.signal,
    );
    // Read later by most tests; an early rejection must not end the run.
    render.catch(() => {});
    return { cancel, render };
  };
  /** Has the nth render fail as FFmpeg does on what it cannot use, and then give its version. */
  const failRender = async (nth: number, said = ""): Promise<void> => {
    await started(spawner, nth + 1);
    processes[nth]?.writeStderr(said);
    processes[nth]?.exit(FAILED_EXIT);
    await started(versionSpawner, nth + 1);
    versions[nth]?.writeStdout("ffmpeg version 7.1\n");
    versions[nth]?.exit(CLEAN_EXIT);
  };
  return { spawner, versionSpawner, processes, versions, ask, failRender };
};

const started = (spawner: FakeProcessSpawner, count = 1) =>
  vi.waitFor(() => expect(spawner.spawnCalls).toHaveLength(count));

/** Writes what FFmpeg would have so far, where it was told to. */
const writeOutput = (spawner: FakeProcessSpawner, content = "clip") =>
  writeFile(spawner.spawnCalls.at(-1)?.args.at(-1) ?? "", content);

describe("ClipRenderer", () => {
  it("names the file only once FFmpeg has finished it", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);

    expect(await readdir(folder)).toEqual(["clip.mp4.partial"]);
    processes[0]?.exit(CLEAN_EXIT);
    await render;

    expect(await readdir(folder)).toEqual(["clip.mp4"]);
  });

  it("holds a failure against the clip when it fails with nothing to write too", async () => {
    const { spawner, ask, failRender } = setup(2);
    const { render } = ask({
      background: { kind: "loop", file: "/media/it's [bad].mkv" },
    });
    await started(spawner);
    await writeOutput(spawner);
    await failRender(0, "/media/it's [bad].mkv: Invalid data found\n");
    await failRender(1);

    await expect(render).rejects.toMatchObject({
      name: "ClipRenderError",
      isClipAtFault: true,
    });
    expect(spawner.spawnCalls[1]?.args.slice(-3)).toEqual(["-f", "null", "-"]);
    expect(await readdir(folder)).toEqual([]);
  });

  it.each([
    [
      "output",
      () => `${file}.partial: No space left on device`,
      "[redacted]: No space left on device",
    ],
    [
      "font",
      () => `Could not load font "${FONT_FILE}": cannot open resource`,
      'Could not load font "[redacted]": cannot open resource',
    ],
  ])(
    "blames the drive when the clip can be made but not written, without the path of the %s",
    async (_label, said, message) => {
      const { spawner, processes, ask, failRender } = setup(2);
      const { render } = ask();
      await started(spawner);
      await writeOutput(spawner);
      await failRender(0, `${said()}\n`);
      await started(spawner, 2);
      processes[1]?.exit(CLEAN_EXIT);

      await expect(render).rejects.toMatchObject({
        isClipAtFault: false,
        message: `The clip could not be written: FFmpeg exited with code 1: ${message}`,
      });
      expect(await readdir(folder)).toEqual([]);
    },
  );

  it("does not blame the clip, or name its path, when it cannot be put in place", async () => {
    const { spawner, processes, ask } = setup();
    await mkdir(file);
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    processes[0]?.exit(CLEAN_EXIT);

    await expect(render).rejects.toMatchObject({
      name: "ClipRenderError",
      isClipAtFault: false,
      message: "The clip could not be put in place: EISDIR",
    });
    expect(await readdir(folder)).toEqual(["clip.mp4"]);
  });

  it.each([
    ["crashes", { code: null, signal: "SIGSEGV" as const }],
    ["is killed for memory", { code: null, signal: "SIGKILL" as const }],
    ["never got going", { code: 127, signal: null }],
    ["was told to stop from outside", { code: 255, signal: null }],
  ])("blames FFmpeg and not the clip when it %s", async (_label, exit) => {
    const { spawner, processes, versionSpawner, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    processes[0]?.exit(exit);

    await expect(render).rejects.toMatchObject({ isClipAtFault: false });
    expect(versionSpawner.spawnCalls).toEqual([]);
    expect(await readdir(folder)).toEqual([]);
  });

  it("blames FFmpeg when it cannot be started", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    processes[0]?.fail(new Error("spawn ffmpeg ENOENT"));

    await expect(render).rejects.toMatchObject({
      isClipAtFault: false,
      message: "FFmpeg could not be started: spawn ffmpeg ENOENT",
    });
  });

  it("blames an FFmpeg that cannot even give its version", async () => {
    const { spawner, processes, versions, versionSpawner, ask } = setup();
    const { render } = ask();
    await started(spawner);
    processes[0]?.exit(FAILED_EXIT);
    await started(versionSpawner);
    versions[0]?.exit(FAILED_EXIT);

    await expect(render).rejects.toMatchObject({ isClipAtFault: false });
  });

  it("stops FFmpeg when cancelled, leaving no part of the clip and any older one alone", async () => {
    const { spawner, processes, ask } = setup();
    await writeFile(file, "older");
    const { cancel, render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    cancel.abort(new Error("shutting down"));

    expect(processes[0]?.terminationSignals).toEqual(["SIGTERM"]);
    // FFmpeg asked to stop finishes its file and may exit cleanly.
    processes[0]?.exit(CLEAN_EXIT);
    await expect(render).rejects.toThrow("shutting down");
    expect(await readdir(folder)).toEqual(["clip.mp4"]);
    expect(await readFile(file, "utf8")).toBe("older");
  });

  it("starts nothing for a render already cancelled", async () => {
    const { spawner, ask } = setup();
    const { cancel, render } = ask();
    cancel.abort(new Error("changed their mind"));

    await expect(render).rejects.toThrow("changed their mind");
    expect(spawner.spawnCalls).toEqual([]);
  });

  it("stops an FFmpeg that takes far too long, and does not blame the clip", async () => {
    const { spawner, processes, ask } = setup();
    const { render } = ask();
    await started(spawner);
    await writeOutput(spawner);
    vi.advanceTimersByTime(10 * 60_000);
    processes[0]?.exit({ code: null, signal: "SIGTERM" });

    await expect(render).rejects.toMatchObject({
      isClipAtFault: false,
      message: "FFmpeg was stopped: timed_out",
    });
    expect(await readdir(folder)).toEqual([]);
  });

  describe("with music", () => {
    /** Renders a clip with music that FFmpeg measures as told, up to the second run. */
    const measured = async (report: string) => {
      const harness = setup(2);
      const { spawner, processes } = harness;
      const { render } = harness.ask({ musicFile: "/music/bed.m4a" });
      await started(spawner);
      processes[0]?.writeStderr(report);
      processes[0]?.exit(CLEAN_EXIT);
      return { ...harness, render };
    };
    const soundFilter = (spawner: FakeProcessSpawner): string => {
      const args = spawner.spawnCalls[1]?.args ?? [];
      return args[args.indexOf("-af") + 1] ?? "";
    };

    it.each([
      ["lowers loud music", "-14.0", /,volume=-10dB$/],
      ["raises quiet music", "-30.0", /,compand=.*-12\.0\/-6\|/],
      [
        "raises very quiet music no further than any clip",
        "-50.0",
        /-18\.0\/-6\|/,
      ],
      ["leaves silence alone", "-70.0", /afade=[^,]*$/],
    ])("%s", async (_label, lufs, filter) => {
      const { spawner, processes, render } = await measured(
        `Summary:\n  Integrated loudness:\n    I:         ${lufs} LUFS\n`,
      );
      await started(spawner, 2);
      await writeOutput(spawner);
      processes[1]?.exit(CLEAN_EXIT);
      await render;

      expect(soundFilter(spawner)).toMatch(filter);
    });

    it.each([
      ["far past full scale", "68.7"],
      ["that is no number", "nan"],
    ])("refuses music with a peak %s", async (_label, peak) => {
      const { spawner, render } = await measured(
        `    I:          10.0 LUFS\n  Sample peak:\n    Peak:       ${peak} dBFS\n`,
      );

      await expect(render).rejects.toMatchObject({
        isClipAtFault: true,
        message:
          "The music file is damaged: it decodes to sound far past full scale",
      });
      expect(spawner.spawnCalls).toHaveLength(1);
    });

    it.each(["-inf", "-5.2", "7.7"])(
      "plays music with a peak of %s dB",
      async (peak) => {
        const { spawner, processes, render } = await measured(
          `    I:         -20.0 LUFS\n  Sample peak:\n    Peak:       ${peak} dBFS\n`,
        );
        await started(spawner, 2);
        await writeOutput(spawner);
        processes[1]?.exit(CLEAN_EXIT);

        await expect(render).resolves.toBeUndefined();
      },
    );

    it("does not blame the clip when FFmpeg ends without measuring", async () => {
      const { spawner, render } = await measured("");

      await expect(render).rejects.toMatchObject({ isClipAtFault: false });
      expect(spawner.spawnCalls).toHaveLength(1);
    });

    it("starts no render when cancelled while it measures", async () => {
      const { spawner, processes, ask } = setup(2);
      const { cancel, render } = ask({ musicFile: "/music/bed.m4a" });
      await started(spawner);
      cancel.abort(new Error("cancelled"));
      processes[0]?.exit(CLEAN_EXIT);

      await expect(render).rejects.toThrow("cancelled");
      expect(spawner.spawnCalls).toHaveLength(1);
    });
  });

  it("makes one clip at a time, and goes on after one that failed", async () => {
    const { spawner, processes, ask } = setup(2);
    const first = ask();
    const second = ask({}, join(folder, "second.mp4"));
    await started(spawner);
    await new Promise((resolve) => setImmediate(resolve));
    expect(spawner.spawnCalls).toHaveLength(1);

    processes[0]?.exit({ code: null, signal: "SIGSEGV" });
    await expect(first.render).rejects.toThrow("SIGSEGV");
    await started(spawner, 2);
    await writeOutput(spawner);
    processes[1]?.exit(CLEAN_EXIT);
    await second.render;

    expect(await readdir(folder)).toEqual(["second.mp4"]);
  });
});
