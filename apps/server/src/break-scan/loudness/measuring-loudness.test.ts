import { FfmpegStartError, type FileState } from "@krazitv/media";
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
  HOUR,
  REST_MS,
} from "../../testing/break-scan-setup.js";
import { itemMember, replaceBucket } from "../../testing/bucket-fixtures.js";
import { collectionFixture } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { ControlledBreakDetector } from "../../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import { FILE_CHANGED_REASON } from "../file-check/failure-reasons.js";
import { BreakScanOverview } from "../overview/break-scan-overview.js";
import { currentLoudness } from "./current-loudness.js";

afterEach(cleanUpTestEnvironment);

const COMMERCIAL = { effective_clip_type: "commercial" };
/** What the disk says of a file that was replaced since the last media scan. */
const REPLACED = { fileSize: 900, fileModifiedAt: 2_600 };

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
  /** How loud the cataloged version of an item is, as playout is to read it. */
  const current = async (id: string) => {
    const row = await db
      .selectFrom("media_items as items")
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .select(currentLoudness().as("loudnessLufs"))
      .where("items.id", "=", id)
      .executeTakeFirstOrThrow();
    return row.loudnessLufs;
  };
  const tries = async (id: string) => {
    const row = await db
      .selectFrom("media_items")
      .select("loudness_tries")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return row.loudness_tries;
  };
  /** Starts a new server over the same database, whose first decode never ends. */
  const bootAndCrash = async (stamp?: FileState["stamp"]) => {
    const decoder = new ControlledBreakDetector();
    if (stamp !== undefined) decoder.stamp = stamp;
    context.boot(decoder).lookAgain();
    return vi.waitFor(() => {
      const [first] = [...decoder.measured, ...decoder.started];
      if (first === undefined) throw new Error("Nothing has started");
      return idOf(first.path);
    });
  };
  const hold = (bucket: Bucket, mediaItemId: string) =>
    replaceBucket(db, channelFixture.id, bucket, [itemMember(mediaItemId)]);
  /** Looks again and checks every show, then sees that nothing was measured since. */
  const measuresNothingMore = async () => {
    const before = measured();
    service.lookAgain();
    await context.checkAll();
    await flushMicrotasks(50);
    expect(measured()).toEqual(before);
  };
  const overview = new BreakScanOverview({
    db,
    breakScans: service,
    mediaItems: new MediaItemRepository(db),
    now: context.clock.now,
  });
  /** What Break Finder is told the work is doing. */
  const state = async () => (await overview.status()).state;
  return {
    ...context,
    overview,
    state,
    measuring,
    measured,
    loudness,
    stored,
    current,
    tries,
    bootAndCrash,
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

    context.detector.stamp = REPLACED;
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

    context.detector.stamp = REPLACED;
    await context.catalogNewVersion();
    context.service.lookAgain();
    (await context.measuring(2))?.resolve({ loudnessLufs: -30 });
    await vi.waitFor(async () =>
      expect((await context.loudness("a")).loudness_lufs).toBe(-30),
    );
  });

  it("gives a changed file the loudness a check for breaks found in it since", async () => {
    const context = await setUp();
    await context.hold("filler", "a");
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await context.checkAll();
    await expect(context.current("a")).resolves.toBe(-14);

    context.detector.stamp = REPLACED;
    await context.catalogNewVersion();
    await expect(context.current("a")).resolves.toBeNull();
    const checks = context.checked().length;
    await context.service.request("a");
    (await context.started(checks + 1)).resolve({
      ...FOUND,
      loudnessLufs: -30,
    });
    await context.settled("a");
    await context.measuresNothingMore();

    await expect(context.current("a")).resolves.toBe(-30);
  });

  it("gives a changed file no loudness a check for breaks found in it before", async () => {
    const context = await setUp();
    context.service.lookAgain();
    await context.checkAll();
    await expect(context.current("a")).resolves.toBe(FOUND.loudnessLufs);

    await context.setItem("a", COMMERCIAL);
    context.detector.stamp = REPLACED;
    await context.catalogNewVersion();
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: null });
    await context.stored("a");

    await expect(context.current("a")).resolves.toBeNull();
  });

  it("gives a changed file whose check failed no loudness of the version before", async () => {
    const context = await setUp();
    context.service.lookAgain();
    await context.checkAll();
    context.detector.stamp = REPLACED;
    await context.catalogNewVersion();
    await context.service.request("a");
    (await context.started(3)).reject(failure());
    await context.settled("a");

    const rows = await context.scanRows();
    expect(rows.find((row) => row.media_item_id === "a")).toMatchObject({
      probed_file_size: 900,
      loudness_lufs: FOUND.loudnessLufs,
    });
    await expect(context.current("a")).resolves.toBeNull();
  });

  it("gives what a later check found while the catalog knows no version", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("a", {
      probed_file_size: null,
      probed_file_modified_at: null,
    });
    await context.hold("filler", "a");
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await expect(context.stored("a")).resolves.toBe(-14);
    await expect(context.current("a")).resolves.toBe(-14);

    context.detector.stamp = REPLACED;
    context.clock.advance(HOUR);
    await context.service.request("a");
    (await context.started(1)).resolve({
      ...FOUND,
      loudnessLufs: -30,
    });
    await context.settled("a");
    await expect(context.current("a")).resolves.toBe(-30);

    // The answer stays the same once a media scan has read the new file.
    await context.catalogNewVersion();
    await expect(context.current("a")).resolves.toBe(-30);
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

    context.detector.stamp = REPLACED;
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

  it("measures a clip that was replaced on the disk once the old file is back", async () => {
    const context = await setUp();
    // No show takes the place, so nothing else has the service look again.
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.detector.stamps.set("/media/movies/c.mkv", REPLACED);
    context.service.lookAgain();
    await vi.waitFor(() => expect(context.timers.delays).toContain(HOUR));
    await flushMicrotasks(50);
    expect(context.measured()).toEqual([]);
    expect((await context.loudness("c")).loudness_measured_at).toBeNull();
    await expect(context.tries("c")).resolves.toBe(0);

    context.detector.stamps.clear();
    context.timers.fire(HOUR);
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await expect(context.stored("c")).resolves.toBe(-14);
  });

  it("does not count a clip replaced while it was measured as measured", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    context.detector.stamps.set("/media/movies/c.mkv", REPLACED);
    run?.resolve({ loudnessLufs: -30 });
    await vi.waitFor(() => expect(context.timers.delays).toContain(HOUR));
    expect((await context.loudness("c")).loudness_measured_at).toBeNull();

    // A media scan reads the new file, and has the service look again.
    await context.setItem("c", {
      probed_file_size: REPLACED.fileSize,
      probed_file_modified_at: REPLACED.fileModifiedAt,
    });
    context.service.lookAgain();
    (await context.measuring(2))?.resolve({ loudnessLufs: -30 });
    await expect(context.stored("c")).resolves.toBe(-30);
  });

  it("measures at once a clip a media scan read anew while it was measured", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    context.detector.stamps.set("/media/movies/c.mkv", REPLACED);
    await context.setItem("c", {
      probed_file_size: REPLACED.fileSize,
      probed_file_modified_at: REPLACED.fileModifiedAt,
    });
    context.service.lookAgain();
    await flushMicrotasks(50);
    run?.resolve({ loudnessLufs: -14 });

    (await context.measuring(2))?.resolve({ loudnessLufs: -30 });
    await expect(context.stored("c")).resolves.toBe(-30);
  });

  it("still has a check tell the owner of a show in a bucket that was replaced", async () => {
    const context = await setUp();
    await context.hold("filler", "a");
    context.detector.stamps.set("/media/movies/a.mkv", REPLACED);
    context.service.lookAgain();

    await vi.waitFor(async () => {
      const rows = await context.scanRows();
      expect(rows.find((row) => row.media_item_id === "a")).toMatchObject({
        state: "failed",
        failure_reason: FILE_CHANGED_REASON,
      });
    });
    expect(context.measured()).toEqual([]);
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

  it("holds nothing against a clip that FFmpeg could not be started for", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    await context.setItem("d", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    run?.reject(new FfmpegStartError("spawn ENOENT"));

    // Any file would fare the same, so all are left for the next look.
    await vi.waitFor(() => expect(context.timers.delays).toContain(REST_MS));
    await flushMicrotasks(50);
    expect(context.measured()).toEqual(["c"]);
    expect(context.checked()).toEqual([]);
    expect((await context.loudness("c")).loudness_measured_at).toBeNull();
    await expect(context.tries("c")).resolves.toBe(0);

    context.timers.fire(REST_MS);
    (await context.measuring(2))?.resolve({ loudnessLufs: -14 });
    (await context.measuring(3))?.resolve({ loudnessLufs: -14 });
    await context.stored("d");
    expect(context.measured()).toEqual(["c", "c", "d"]);
    await context.checkAll();
  });

  it("gives up a clip that ended the server twice, until it changes", async () => {
    const context = await setUp();
    await context.setItem("a", { ...COMMERCIAL, duration_ms: 1_000 });
    await expect(context.bootAndCrash()).resolves.toBe("a");
    await expect(context.bootAndCrash()).resolves.toBe("a");
    await expect(context.bootAndCrash()).resolves.toBe("b");
    await expect(context.stored("a")).resolves.toBeNull();
    // Nothing on the screen tells of it, so the log has to.
    expect(context.log.lines).toContainEqual({
      level: "warn",
      fields: { mediaItemId: "a" },
      message: expect.stringContaining("left unmeasured"),
    });

    context.detector.stamp = REPLACED;
    await context.catalogNewVersion();
    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await vi.waitFor(() => expect(context.current("a")).resolves.toBe(-14));
  });

  it("gives a changed file both its tries, whatever the version before used up", async () => {
    const context = await setUp();
    await context.setItem("a", { ...COMMERCIAL, duration_ms: 1_000 });
    await expect(context.bootAndCrash()).resolves.toBe("a");

    await context.catalogNewVersion();
    await expect(context.bootAndCrash(REPLACED)).resolves.toBe("a");
    await expect(context.tries("a")).resolves.toBe(1);
    await expect(context.bootAndCrash(REPLACED)).resolves.toBe("a");
  });

  it("measures a clip after one crash, and then counts no try", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    await context.bootAndCrash();
    await expect(context.tries("c")).resolves.toBe(1);

    context.service.lookAgain();
    (await context.measuring(1))?.resolve({ loudnessLufs: -14 });
    await expect(context.stored("c")).resolves.toBe(-14);
    await expect(context.tries("c")).resolves.toBe(0);
  });

  it("counts no try for a normal shutdown", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    for (let boot = 1; boot <= 3; boot += 1) {
      const service = context.boot();
      service.lookAgain();
      await context.measuring(boot);
      await service.shutdown();
      await expect(context.tries("c")).resolves.toBe(0);
    }
  });

  it("gives back a try it owes before it counts the next one", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    vi.spyOn(context.breaks, "giveBackMeasuring").mockRejectedValueOnce(
      new Error("disk full"),
    );
    context.service.lookAgain();
    await context.measuring(1);
    await context.service.pause();
    await vi.waitFor(() => expect(context.timers.delays).toContain(REST_MS));
    await expect(context.tries("c")).resolves.toBe(1);

    await context.service.resume();
    await context.measuring(2);
    await expect(context.tries("c")).resolves.toBe(1);
  });

  it("stops while paused, and starts over on resume", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const first = await context.measuring(1);

    await context.service.pause();
    expect(first?.stop.signal.aborted).toBe(true);
    await flushMicrotasks(50);
    const choose = vi.spyOn(context.breaks, "findUnmeasuredTarget");
    context.service.lookAgain();
    await flushMicrotasks(50);
    // Chosen and refused, it would be chosen again for as long as the pause.
    expect(choose).not.toHaveBeenCalled();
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

  it("says it is measuring from the first clip to the last, and that a pause holds it", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await expect(context.state()).resolves.toBe("nothing_to_check");
    await context.setItem("c", { ...COMMERCIAL, duration_ms: 1_000 });
    await context.setItem("d", { ...COMMERCIAL, duration_ms: 2_000 });
    context.service.lookAgain();
    await context.measuring(1);
    await expect(context.overview.status()).resolves.toMatchObject({
      state: "measuring_loudness",
      hasStartedUnasked: false,
      counts: { checking: 0, up_next: 0, checked: 0, failed: 0 },
      totalCount: 0,
    });

    await context.service.pause();
    await expect(context.state()).resolves.toBe("paused");
    await context.service.resume();
    const again = await context.measuring(2);
    await expect(context.state()).resolves.toBe("measuring_loudness");

    // Nothing runs between two clips, and Pause must not flicker away then.
    const between: boolean[] = [];
    const find = context.breaks.findUnmeasuredTarget.bind(context.breaks);
    vi.spyOn(context.breaks, "findUnmeasuredTarget").mockImplementation(
      (id) => {
        between.push(context.service.progress().hasLoudnessLeft);
        return find(id);
      },
    );
    again?.resolve({ loudnessLufs: -14 });
    const last = await context.measuring(3);
    expect(between.length).toBeGreaterThan(0);
    expect(between).not.toContain(false);

    last?.resolve({ loudnessLufs: -14 });
    await vi.waitFor(async () =>
      expect(await context.state()).toBe("nothing_to_check"),
    );
  });

  it("says it is measuring while shows wait behind a clip, until one is checked", async () => {
    const context = await setUp();
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    await expect(context.overview.status()).resolves.toMatchObject({
      state: "measuring_loudness",
      counts: { checking: 0, up_next: 2 },
    });

    run?.resolve({ loudnessLufs: -14 });
    await context.started(1);
    await expect(context.state()).resolves.toBe("running");
  });

  it("still has something to measure while FFmpeg cannot be used", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    run?.reject(new FfmpegStartError("spawn ENOENT"));
    await vi.waitFor(() => expect(context.timers.delays).toContain(REST_MS));

    await expect(context.overview.status()).resolves.toMatchObject({
      state: "measuring_loudness",
      cannotUseFfmpeg: true,
    });
  });

  it("has nothing to measure while the only clip is not on the disk", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.detector.stamp = GONE;
    context.service.lookAgain();
    await vi.waitFor(() =>
      expect(context.service.progress().missingIds.size).toBe(1),
    );
    await expect(context.state()).resolves.toBe("nothing_to_check");
  });

  it("says that clips left to measure wait for a media scan", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", { ...COMMERCIAL, duration_ms: 1_000 });
    await context.setItem("d", { ...COMMERCIAL, duration_ms: 2_000 });
    context.service.lookAgain();
    const run = await context.measuring(1);
    context.scan.running = true;
    // The scan does not stop the clip under way.
    await expect(context.state()).resolves.toBe("measuring_loudness");
    run?.resolve({ loudnessLufs: -14 });
    await vi.waitFor(async () =>
      expect(await context.state()).toBe("waiting_for_media_scan"),
    );

    context.scan.running = false;
    context.service.lookAgain();
    await context.measuring(2);
    await expect(context.state()).resolves.toBe("measuring_loudness");
  });

  it("has nothing to measure once the last clip ends, also during a media scan", async () => {
    const context = await setUp();
    context.channelIds.length = 0;
    await context.setItem("c", COMMERCIAL);
    context.service.lookAgain();
    const run = await context.measuring(1);
    context.scan.running = true;
    run?.resolve({ loudnessLufs: -14 });

    await vi.waitFor(async () =>
      expect(await context.state()).toBe("nothing_to_check"),
    );
  });

  it("puts nothing that is measured or left to measure in Break Finder's lists", async () => {
    const context = await setUp(2);
    const { overview } = context;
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
