import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SystemRuntime } from "@krazitv/signal";
import type { Insertable } from "kysely";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { MediaItemTable } from "../database/schema/media-item-table.js";
import { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import { itemFixtureAt, rootFixture } from "../testing/catalog-fixtures.js";
import { writeDrivePriorityRecorder } from "../testing/drive-priority-recorder.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../testing/test-environment.js";
import { composeBreakScans } from "./break-scan-composition.js";

afterEach(cleanUpTestEnvironment);

/** Composes the checks over one file on disk, whose chapters are unread. */
async function setUp(overrides: Partial<Insertable<MediaItemTable>> = {}) {
  const root = await createTemporaryDirectory();
  const path = join(root, "file.mkv");
  await writeFile(path, "video");
  const tools = await createTemporaryDirectory();
  const ffmpeg = await writeDrivePriorityRecorder(tools, "ffmpeg");
  const ffprobe = await writeDrivePriorityRecorder(tools, "ffprobe");
  const { db } = await openTestDatabase();
  await db
    .insertInto("media_roots")
    .values({ ...rootFixture, path: root, path_key: root })
    .execute();
  await db
    .insertInto("media_items")
    .values(itemFixtureAt("a", path, overrides))
    .execute();
  const runtime = new SystemRuntime();
  const composed = composeBreakScans({
    db,
    mediaItems: new MediaItemRepository(db),
    log: pino({ level: "silent" }),
    runtime,
    ffmpegPath: ffmpeg.path,
    probe: { ffprobePath: ffprobe.path, timeoutMs: 60_000 },
    isScanning: () => false,
    isOnAir: () => false,
  });
  /** Waits until FFmpeg has run, ends the checks, and says at which priorities. */
  const priorities = async () => {
    try {
      await vi.waitFor(async () =>
        expect(await ffmpeg.priorities()).not.toHaveLength(0),
      );
    } finally {
      await composed.breakScans.shutdown();
    }
    return new Set(await ffmpeg.priorities());
  };
  return { ...composed, runtime, path, ffmpeg, ffprobe, priorities };
}

// Only Linux has a drive priority to give way with.
describe.runIf(process.platform === "linux")("composeBreakScans", () => {
  it("lets a check's decoding yield the drive, but not its chapter read", async () => {
    const { breakScans, ffprobe, priorities } = await setUp();

    await breakScans.request("a");

    await expect(priorities()).resolves.toEqual(new Set(["idle"]));
    const chapterReads = await ffprobe.priorities();
    expect(chapterReads).toHaveLength(1);
    expect(chapterReads).not.toContain("idle");
  });

  it("lets measuring how loud a clip is yield the drive", async () => {
    const { breakScans, priorities } = await setUp({
      clip_type: "commercial",
      effective_clip_type: "commercial",
    });

    // Nobody asks for it: a clip is measured as soon as there is a place.
    breakScans.lookAgain();

    await expect(priorities()).resolves.toEqual(new Set(["idle"]));
  });

  it("asks FFmpeg for its version without waiting for a busy drive", async () => {
    const { breakScans, ffmpeg } = await setUp();
    // Fails on every file, and works all the same.
    await writeFile(
      ffmpeg.path,
      `#!/bin/sh
echo "$1 $(ionice)" >> "$0.log"
[ "$1" = -version ] || exit 1
echo "ffmpeg version 6.1"
`,
    );
    try {
      await breakScans.request("a");
      await vi.waitFor(async () =>
        expect(await ffmpeg.priorities()).toHaveLength(2),
      );
    } finally {
      await breakScans.shutdown();
    }

    const [decode, version] = await ffmpeg.priorities();
    expect(decode).toMatch(/ idle$/);
    expect(version).toMatch(/^-version /);
    expect(version).not.toMatch(/ idle$/);
  });

  it("does not take the wait for FFmpeg's version for a decode", async () => {
    const { breakScans, runtime, ffmpeg } = await setUp();
    const asked = `${ffmpeg.path}.asked`;
    try {
      await writeFile(ffmpeg.path, "#!/bin/sh\nexit 127\n");
      await breakScans.request("a");
      await vi.waitFor(() =>
        expect(breakScans.progress().cannotUseFfmpeg).toBe(true),
      );

      // Fails on the file at once, and then never says its version.
      await writeFile(
        ffmpeg.path,
        `#!/bin/sh
[ "$1" = -version ] || exit 1
touch "${asked}"
exec sleep 60
`,
      );
      await breakScans.request("a");
      await vi.waitFor(() => access(asked));
      const later = Date.now() + 5_000;
      vi.spyOn(runtime, "now").mockReturnValue(later);
      expect(breakScans.progress().cannotUseFfmpeg).toBe(true);
    } finally {
      await breakScans.shutdown();
    }
  });

  it("keeps previews at normal drive priority, since an owner waits for them", async () => {
    const { breakPreviews, path, ffmpeg } = await setUp();
    const { signal } = new AbortController();

    await breakPreviews.frame(path, 0, signal);
    await breakPreviews.clip(path, { startMs: 0, endMs: 1_000 }, signal);

    const previews = await ffmpeg.priorities();
    expect(previews).toHaveLength(2);
    expect(previews).not.toContain("idle");
  });
});
