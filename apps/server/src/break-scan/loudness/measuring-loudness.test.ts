import { afterEach, describe, expect, it, vi } from "vitest";

import { removeFromCatalog } from "../../catalog-removal/writes/remove-from-catalog.js";
import type { Bucket } from "../../channel-buckets/contracts.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import {
  idOf,
  setUpBreakScanChannel,
} from "../../testing/break-scan-channel-setup.js";
import {
  failure,
  FOUND,
  GONE,
  REST_MS,
} from "../../testing/break-scan-setup.js";
import { replaceBucket } from "../../testing/bucket-fixtures.js";
import { collectionFixture } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import { BreakScanOverview } from "../overview/break-scan-overview.js";

afterEach(cleanUpTestEnvironment);

const COMMERCIAL = { effective_clip_type: "commercial" };

/** The channel setup, where "a" and "b" are shows to check and "c" and "d" are in nothing. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  const { db, detector, service } = context;
  /** Waits for the nth measuring of the test, counted from 1, to start. */
  const measuring = (count: number) =>
    vi.waitFor(() => {
      expect(detector.measured).toHaveLength(count);
      return detector.measured[count - 1];
    });
  const measured = () => detector.measured.map(({ path }) => idOf(path));
  const loudness = (id: string) =>
    db
      .selectFrom("media_items")
      .select(["loudness_lufs", "loudness_measured_at"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  /** Waits until measuring an item was stored, and gives its loudness. */
  const stored = (id: string) =>
    vi.waitFor(async () => {
      const row = await loudness(id);
      expect(row.loudness_measured_at).not.toBeNull();
      return row.loudness_lufs;
    });
  const hold = (bucket: Bucket, mediaItemId: string) =>
    replaceBucket(db, channelFixture.id, bucket, [
      { source: { kind: "media_item", mediaItemId }, hours: null },
    ]);
  /** Looks again and checks every show, then sees that nothing was measured since. */
  const measuresNothingMore = async () => {
    const before = measured();
    service.lookAgain();
    await context.checkAll();
    await flushMicrotasks(50);
    expect(measured()).toEqual(before);
  };
  return {
    ...context,
    measuring,
    measured,
    loudness,
    stored,
    hold,
    measuresNothingMore,
  };
}

describe("BreakScanService, measuring loudness", () => {
  it("measures a new commercial before a waiting show, and looks for no break in it", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();

    const run = await context.measuring(1);
    expect(context.checked()).toEqual([]);
    run?.resolve({ loudnessLufs: -14.2 });

    await expect(context.stored("c")).resolves.toBe(-14.2);
    await context.checkAll();
    expect(context.measured()).toEqual(["c"]);
    expect(context.checked()).toEqual(["a", "b"]);
    const rows = await context.scanRows();
    expect(rows.map((row) => row.media_item_id)).toEqual(["a", "b"]);
  });

  it("measures the shortest first, before the files asked for many at a time", async () => {
    const context = await setUp();
    await context.setItem("c", { ...COMMERCIAL, duration_ms: 60_000 });
    await context.setItem("d", { ...COMMERCIAL, duration_ms: 30_000 });
    await context.service.requestMany(
      { kind: "items", mediaItemIds: ["b"] },
      false,
    );

    (await context.measuring(1))?.resolve({ loudnessLufs: -20 });
    (await context.measuring(2))?.resolve({ loudnessLufs: -20 });

    await context.started(1);
    expect(context.measured()).toEqual(["d", "c"]);
    expect(context.checked()).toEqual(["b"]);
  });

  it("lets a file the owner wants at once go first", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    await context.service.request("a");

    (await context.started(1)).resolve(FOUND);
    await context.measuring(1);
    expect(context.checked()).toEqual(["a"]);
  });

  it("measures a show in a bucket, by itself or in a collection, and no other", async () => {
    const context = await setUp();
    await context.hold("filler", "d");
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -19 });
    await context.stored("d");
    await context.checkAll();
    expect(context.measured()).toEqual(["d"]);

    await context.db.deleteFrom("media_break_scans").execute();
    await replaceBucket(context.db, channelFixture.id, "filler", [
      {
        source: {
          kind: "collection",
          mediaCollectionId: collectionFixture.id,
        },
        hours: null,
      },
    ]);
    context.service.lookAgain();
    (await context.measuring(2))?.resolve({ loudnessLufs: -19 });
    (await context.measuring(3))?.resolve({ loudnessLufs: -19 });
    await context.checkAll();
    expect(context.measured()).toEqual(["d", "a", "b"]);
  });

  it("does not measure what a check for breaks listened to, until it changes", async () => {
    const context = await setUp();
    context.service.lookAgain();
    await context.checkAll();
    await context.hold("filler", "a");
    await context.measuresNothingMore();

    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    context.service.lookAgain();
    await context.measuring(1);
    expect(context.measured()).toEqual(["a"]);
  });

  it("measures a changed file again, and an unchanged one never", async () => {
    const context = await setUp();
    await context.setItem("a", COMMERCIAL);
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await context.stored("a");
    await context.measuresNothingMore();

    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    context.service.lookAgain();
    (await context.measuring(2))?.resolve({ loudnessLufs: -30 });
    await vi.waitFor(async () =>
      expect((await context.loudness("a")).loudness_lufs).toBe(-30),
    );
  });

  it("keeps a loudness measured before the catalog knew the file's state", async () => {
    const context = await setUp();
    const unknown = { probed_file_size: null, probed_file_modified_at: null };
    await context.setItem("c", { ...COMMERCIAL, ...unknown });
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await context.stored("c");
    await context.measuresNothingMore();

    await context.setItem("c", {
      probed_file_size: 700,
      probed_file_modified_at: 1_600,
    });
    await context.measuresNothingMore();
  });

  it.each([
    ["has no loudness", { loudnessLufs: null }],
    ["cannot be decoded", failure()],
  ])("leaves a clip that %s unmeasured until it changes", async (_, end) => {
    const context = await setUp();
    await context.setItem("a", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    if (end instanceof Error) run?.reject(end);
    else run?.resolve(end);
    await expect(context.stored("a")).resolves.toBeNull();
    await context.measuresNothingMore();

    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    context.service.lookAgain();
    await context.measuring(2);
  });

  it("never opens a clip with no sound, one on a disabled media root, or a missing one", async () => {
    const context = await setUp();
    await context.setItem("c", { ...COMMERCIAL, has_audio: 0 });
    await context.setItem("d", { ...COMMERCIAL, status: "missing" });
    await context.measuresNothingMore();

    await context.setItem("c", { has_audio: 1 });
    await context.db.updateTable("media_roots").set({ enabled: 0 }).execute();
    await context.measuresNothingMore();
    expect(context.measured()).toEqual([]);
  });

  it("stores nothing for a clip that is not on the disk, and goes on with the shows", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.detector.stamps.set("/media/movies/c.mkv", GONE);
    context.service.lookAgain();
    await context.checkAll();
    expect(context.measured()).toEqual([]);

    context.detector.stamps.clear();
    context.service.lookAgain();
    await context.measuring(1);
  });

  it("waits for a media root that cannot be read", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.detector.stamps.set("/media/movies/c.mkv", GONE);
    context.detector.isRootListed = false;
    context.service.lookAgain();
    await vi.waitFor(() =>
      expect(context.service.progress().unreadableRootIds).toHaveLength(1),
    );

    context.detector.isRootListed = true;
    context.detector.stamps.clear();
    context.timers.fire(REST_MS);
    await context.measuring(1);
  });

  it("passes over a clip whose loudness could not be stored", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    vi.spyOn(context.breaks, "saveLoudness").mockRejectedValueOnce(
      new Error("disk full"),
    );
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await vi.waitFor(() => expect(context.timers.delays).toContain(REST_MS));

    context.timers.fire(REST_MS);
    await context.started(1);
    expect(context.measured()).toEqual(["c"]);
  });

  it("stops while paused, and starts over on resume", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const first = await context.measuring(1);

    await context.service.pause();
    expect(first?.stop.signal.aborted).toBe(true);
    context.service.lookAgain();
    await flushMicrotasks(50);
    expect(context.measured()).toEqual(["c"]);
    expect((await context.loudness("c")).loudness_measured_at).toBeNull();

    await context.service.resume();
    await context.measuring(2);
    expect(context.measured()).toEqual(["c", "c"]);
  });

  it("stops measuring what is no clip any more, and goes on with the shows", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);

    await context.setItem("c", { effective_clip_type: "show" });
    context.service.lookAgain();
    await context.started(1);

    expect(run?.stop.signal.aborted).toBe(true);
    expect((await context.loudness("c")).loudness_measured_at).toBeNull();
  });

  it("shares the two places a channel on the air leaves, and gives the others up", async () => {
    const context = await setUp(3);
    await context.setItem("c", { ...COMMERCIAL, duration_ms: 1_000 });
    await context.setItem("d", { ...COMMERCIAL, duration_ms: 2_000 });
    await context.setItem("b", { ...COMMERCIAL, duration_ms: 3_000 });
    context.service.lookAgain();
    await context.measuring(3);

    context.air.hasWorkers = true;
    context.service.giveWay();
    expect(
      context.detector.measured.map(({ stop }) => stop.signal.aborted),
    ).toEqual([false, false, true]);
    await flushMicrotasks(50);
    expect(context.measured()).toHaveLength(3);
    expect(context.checked()).toEqual([]);

    context.detector.measured[0]?.resolve({ loudnessLufs: -14 });
    await context.measuring(4);
    expect(context.measured()).toEqual(["c", "d", "b", "b"]);
  });

  it("starts nothing while a media scan runs", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.scan.running = true;
    context.service.lookAgain();
    await flushMicrotasks(50);
    expect(context.measured()).toEqual([]);

    context.scan.running = false;
    context.service.lookAgain();
    await context.measuring(1);
  });

  it("lets the owner ask for a check of a file being measured, which then waits", async () => {
    const context = await setUp();
    await context.hold("filler", "a");
    context.service.lookAgain();
    const run = await context.measuring(1);
    expect((await context.service.read("a"))?.request).toBeNull();

    await context.service.request("a");
    expect((await context.service.read("a"))?.request).toBe("waiting");
    run?.resolve({ loudnessLufs: -14 });
    await context.started(1);
    expect(context.checked()).toEqual(["a"]);
  });

  it("forgets a clip's loudness with the clip", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await context.stored("c");

    await runImmediateTransaction(context.db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["c"] }, context.clock.now()),
    );

    await expect(context.loudness("c")).resolves.toEqual({
      loudness_lufs: null,
      loudness_measured_at: null,
    });
  });

  it("tells Break Finder and Gregg nothing of what is measured or left to measure", async () => {
    const context = await setUp(2);
    const overview = new BreakScanOverview({
      db: context.db,
      breakScans: context.service,
      mediaItems: new MediaItemRepository(context.db),
      now: context.clock.now,
    });
    // Nothing starts, so only what is left to measure could make a difference.
    context.scan.running = true;
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const withClip = await overview.status();
    await context.setItem("c", { has_audio: 0 });
    context.service.lookAgain();
    await expect(overview.status()).resolves.toEqual(withClip);

    // One of these is a show, which the lists would otherwise hold.
    await context.setItem("c", { has_audio: 1 });
    await context.hold("filler", "d");
    context.scan.running = false;
    context.service.lookAgain();
    await context.measuring(2);
    const status = await overview.status();
    expect(status.counts).toEqual(withClip.counts);
    expect(status.hasStartedUnasked).toBe(false);
    expect(context.service.progress().running.size).toBe(0);
  });
});
