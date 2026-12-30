import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SystemRuntime } from "@krazitv/signal";
import { pino } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("composeBreakScans", () => {
  // Only Linux has a drive priority to give way with.
  it.runIf(process.platform === "linux")(
    "lets a check's decoding yield the drive, but no preview and no chapter read",
    async () => {
      const root = await createTemporaryDirectory();
      const path = join(root, "show.mkv");
      await writeFile(path, "video");
      const tools = await createTemporaryDirectory();
      const ffmpeg = await writeDrivePriorityRecorder(tools, "ffmpeg");
      const ffprobe = await writeDrivePriorityRecorder(tools, "ffprobe");
      const { db } = await openTestDatabase();
      await db
        .insertInto("media_roots")
        .values({ ...rootFixture, path: root, path_key: root })
        .execute();
      // Its chapters are unread, so a check reads them before it decodes.
      await db
        .insertInto("media_items")
        .values(itemFixtureAt("a", path))
        .execute();
      const { breakScans, breakPreviews } = composeBreakScans({
        db,
        mediaItems: new MediaItemRepository(db),
        log: pino({ level: "silent" }),
        runtime: new SystemRuntime(),
        ffmpegPath: ffmpeg.path,
        probe: { ffprobePath: ffprobe.path, timeoutMs: 60_000 },
        isScanning: () => false,
        isOnAir: () => false,
      });

      try {
        const { signal } = new AbortController();
        await breakPreviews.frame(path, 0, signal);
        await breakPreviews.clip(path, { startMs: 0, endMs: 1_000 }, signal);
        const previews = await ffmpeg.priorities();
        expect(previews).toHaveLength(2);
        expect(previews).not.toContain("idle");

        await breakScans.request("a");
        await vi.waitFor(async () =>
          expect((await ffmpeg.priorities()).length).toBeGreaterThan(2),
        );
        await breakScans.shutdown();
        const decodes = (await ffmpeg.priorities()).slice(2);
        expect(new Set(decodes)).toEqual(new Set(["idle"]));
        const chapterReads = await ffprobe.priorities();
        expect(chapterReads).toHaveLength(1);
        expect(chapterReads).not.toContain("idle");
      } finally {
        breakPreviews.shutdown();
        await breakScans.shutdown();
      }
    },
  );
});
