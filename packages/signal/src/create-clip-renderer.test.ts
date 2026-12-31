import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createClipRenderer } from "./create-clip-renderer.js";
import { generatedClip } from "./testing/generated-clip.js";
import { RecordingLogger } from "./testing/recording-logger.js";

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "krazitv-clip-renderer-"));
});

afterEach(async () => {
  await rm(folder, { recursive: true });
});

// Only Linux has a drive priority to give way with, and `ionice` to read it.
describe.runIf(process.platform === "linux")("createClipRenderer", () => {
  it("renders behind everything else, and asks for a version without waiting for the drive", async () => {
    // Fails on every clip, and works all the same. It waits first, because its
    // processor priority is set just after it starts.
    const ffmpegPath = join(folder, "ffmpeg");
    await writeFile(
      ffmpegPath,
      `#!/bin/sh
sleep 0.2
core=$(prlimit --pid $$ --core --output SOFT --noheadings --raw)
echo "$1|$(nice)|$(ionice)|$core" >> "$0.log"
[ "$1" = -version ] || exit 1
echo "ffmpeg version 6.1"
`,
      { mode: 0o755 },
    );
    const logger = new RecordingLogger();
    const renderer = createClipRenderer({ logger, ffmpegPath });

    await expect(
      renderer.render(
        generatedClip(),
        join(folder, "clip.mp4"),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ isClipAtFault: true });

    const [render, version] = (await readFile(`${ffmpegPath}.log`, "utf8"))
      .split("\n")
      .map((line) => line.split("|"));
    // The lowest processor priority, an idle drive, and a limit of one byte,
    // under which a crash leaves no core file.
    expect(render).toEqual(["-hide_banner", "19", "idle", "1"]);
    expect(version?.slice(0, 2)).toEqual(["-version", "19"]);
    expect(version?.[2]).not.toBe("idle");
    expect(logger.warns).toEqual([]);
  });
});
