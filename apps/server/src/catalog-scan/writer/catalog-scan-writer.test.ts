import { sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  animeRootFixture,
  FIXTURE_TIME,
  insertTitledItems,
  itemFixture,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { toSourceFacts } from "../../media-items/persistence/source-fact-columns.js";
import type { CatalogCandidate } from "../contracts.js";
import { SavedProbeRepository } from "../progress/saved-probe-repository.js";
import { CatalogScanWriter } from "./catalog-scan-writer.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { sequentialIds } from "../../testing/record-sources.js";

const SCANNED_AT = FIXTURE_TIME + 60_000;
const PROBED_AT = FIXTURE_TIME + 30_000;

/** How the facts of an `available` candidate, a silent video, are stored. */
const PROBED_FACTS = {
  video_codec: "h264",
  video_profile: "High",
  video_level: 40,
  video_width: 1_920,
  video_height: 1_080,
  video_sar_num: 1,
  video_sar_den: 1,
  video_pixel_format: "yuv420p",
  video_field_order: "progressive",
  video_field_order_source: "header",
  video_frame_rate_num: 24_000,
  video_frame_rate_den: 1_001,
  audio_codec: null,
  audio_channels: null,
  audio_sample_rate: null,
  audio_channel_layout: null,
  subtitle_tracks: "[]",
  probed_file_size: PROBE_RESULT.fileSize,
  probed_file_modified_at: PROBE_RESULT.fileModifiedAt,
  source_facts_version: 1,
  chapters_version: 1,
} as const;

afterEach(cleanUpTestEnvironment);

// Opens a migrated database seeded with the fixture root and one available item.
async function setup() {
  const database = await openTestDatabase();
  await database.db.insertInto("media_roots").values(rootFixture).execute();
  await database.db.insertInto("media_items").values(itemFixture).execute();
  const writer = new CatalogScanWriter(database.db, {
    createId: sequentialIds("item"),
  });
  return { db: database.db, writer };
}

function available(
  name: string,
  overrides: Partial<CatalogCandidate> = {},
): CatalogCandidate {
  return {
    path: `/media/movies/${name}.mkv`,
    pathKey: `/media/movies/${name}.mkv`,
    title: name,
    probedAt: PROBED_AT,
    status: "available",
    ...PROBE_RESULT,
    durationMs: 1_234,
    hasAudio: false,
    audio: null,
    ...overrides,
  } as CatalogCandidate;
}

function failed(
  name: string,
  probeError = "ffprobe timed out",
): CatalogCandidate {
  return {
    path: `/media/movies/${name}.mkv`,
    pathKey: `/media/movies/${name}.mkv`,
    title: name,
    probedAt: PROBED_AT,
    status: "probe_failed",
    probeError,
  };
}

async function items(db: Awaited<ReturnType<typeof setup>>["db"]) {
  return db.selectFrom("media_items").selectAll().orderBy("path_key").execute();
}

async function lastScannedAt(db: Awaited<ReturnType<typeof setup>>["db"]) {
  const root = await db
    .selectFrom("media_roots")
    .select("last_scanned_at")
    .where("id", "=", rootFixture.id)
    .executeTakeFirstOrThrow();
  return root.last_scanned_at;
}

describe("CatalogScanWriter", () => {
  it("inserts new items, updates rediscovered items, and records the scan time", async () => {
    const { db, writer } = await setup();

    const result = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [
        available("example", {
          durationMs: 7_300_000,
          hasAudio: false,
          hasVideo: false,
        }),
        available("new-film"),
        failed("broken"),
      ],
    });

    expect(result).toEqual({ kind: "committed", missingCount: 0 });
    expect(await lastScannedAt(db)).toBe(SCANNED_AT);
    expect(await items(db)).toEqual([
      {
        ...itemFixture,
        id: "item-002",
        media_root_id: rootFixture.id,
        path: "/media/movies/broken.mkv",
        path_key: "/media/movies/broken.mkv",
        title: "broken",
        duration_ms: null,
        has_audio: null,
        has_video: null,
        status: "probe_failed",
        probe_error: "ffprobe timed out",
        created_at: SCANNED_AT,
        updated_at: SCANNED_AT,
        last_seen_at: SCANNED_AT,
        last_probed_at: PROBED_AT,
        removed_at: null,
      },
      {
        ...itemFixture,
        title: "example",
        duration_ms: 7_300_000,
        has_audio: 0,
        has_video: 0,
        ...PROBED_FACTS,
        updated_at: SCANNED_AT,
        last_seen_at: SCANNED_AT,
        last_probed_at: PROBED_AT,
      },
      {
        id: "item-001",
        media_root_id: rootFixture.id,
        path: "/media/movies/new-film.mkv",
        path_key: "/media/movies/new-film.mkv",
        title: "new-film",
        duration_ms: 1_234,
        has_audio: 0,
        has_video: 1,
        ...PROBED_FACTS,
        status: "available",
        probe_error: null,
        created_at: SCANNED_AT,
        updated_at: SCANNED_AT,
        last_seen_at: SCANNED_AT,
        last_probed_at: PROBED_AT,
        removed_at: null,
        clip_type: null,
        effective_clip_type: "show",
        bumper_direction: null,
        loudness_lufs: null,
        loudness_measured_at: null,
        loudness_file_size: null,
        loudness_file_modified_at: null,
        loudness_tries: 0,
      },
    ]);
  });

  it("keeps last known metadata when a previously probed item now fails", async () => {
    const { db, writer } = await setup();

    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [failed("example", "ffprobe exited with code 1")],
    });

    const [item] = await items(db);
    expect(item).toMatchObject({
      status: "probe_failed",
      probe_error: "ffprobe exited with code 1",
      duration_ms: itemFixture.duration_ms,
      has_audio: itemFixture.has_audio,
      last_probed_at: PROBED_AT,
    });
  });

  it("stores every source fact, and keeps them all when a later probe fails", async () => {
    const { db, writer } = await setup();
    const { video, audio } = PROBE_RESULT;
    const subtitleTracks = [
      {
        index: 0,
        codec: "subrip",
        language: "eng",
        forced: false,
        default: true,
      },
      { index: 1, codec: null, language: null, forced: true, default: false },
    ];
    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [
        available("example", { hasAudio: true, video, audio, subtitleTracks }),
      ],
    });

    const [stored] = await items(db);
    expect(stored).toMatchObject({
      ...PROBED_FACTS,
      audio_codec: "aac",
      audio_channels: 2,
      audio_sample_rate: 48_000,
      audio_channel_layout: "stereo",
      subtitle_tracks: JSON.stringify(subtitleTracks),
    });
    if (stored === undefined) throw new Error("The item was not stored");
    expect(toSourceFacts(stored)).toEqual({ video, audio });

    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT + 1,
      candidates: [failed("example")],
    });

    expect(await items(db)).toEqual([
      {
        ...stored,
        status: "probe_failed",
        probe_error: "ffprobe timed out",
        updated_at: SCANNED_AT + 1,
        last_seen_at: SCANNED_AT + 1,
      },
    ]);
  });

  it("clears facts a file no longer has when it is probed again", async () => {
    const { db, writer } = await setup();
    const commit = (scannedAt: number, overrides: Partial<CatalogCandidate>) =>
      writer.commit({
        rootId: rootFixture.id,
        scannedAt,
        candidates: [available("example", overrides)],
      });
    await commit(SCANNED_AT, {});

    await commit(SCANNED_AT + 1, {
      video: null,
      fileSize: null,
      fileModifiedAt: null,
    });

    const [item] = await items(db);
    expect(item).toMatchObject({
      video_codec: null,
      video_field_order: null,
      probed_file_size: null,
      probed_file_modified_at: null,
      source_facts_version: 1,
    });
  });

  it("clears the probe error when a failed item later probes successfully", async () => {
    const { db, writer } = await setup();
    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [failed("example")],
    });

    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT + 1,
      candidates: [available("example")],
    });

    const [item] = await items(db);
    expect(item).toMatchObject({
      status: "available",
      probe_error: null,
      duration_ms: 1_234,
    });
  });

  it("marks unseen items missing, preserving their metadata, and counts only new transitions", async () => {
    const { db, writer } = await setup();

    const first = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [],
    });
    const second = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT + 1,
      candidates: [],
    });

    expect(first).toEqual({ kind: "committed", missingCount: 1 });
    expect(second).toEqual({ kind: "committed", missingCount: 0 });
    expect(await items(db)).toEqual([
      {
        ...itemFixture,
        status: "missing",
        updated_at: SCANNED_AT,
      },
    ]);
  });

  // An unmounted network share leaves an empty mount point, so a whole large
  // library can go missing in one scan.
  it("marks more items missing at once than SQLite binds parameters in one statement", async () => {
    const { db, writer } = await setup();
    const count = 33_000;
    await insertTitledItems(
      db,
      Array.from(
        { length: count },
        (_, index) => `bulk-${String(index).padStart(5, "0")}`,
      ),
    );

    const result = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [],
    });

    expect(result).toEqual({ kind: "committed", missingCount: count + 1 });
    const { remaining } = await db
      .selectFrom("media_items")
      .select((eb) => eb.fn.countAll<number>().as("remaining"))
      .where("status", "!=", "missing")
      .executeTakeFirstOrThrow();
    expect(remaining).toBe(0);
  });

  it("restores a rediscovered missing item from its new probe result", async () => {
    const { db, writer } = await setup();
    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [],
    });

    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT + 1,
      candidates: [failed("example")],
    });

    const [item] = await items(db);
    expect(item).toMatchObject({
      status: "probe_failed",
      duration_ms: itemFixture.duration_ms,
      last_seen_at: SCANNED_AT + 1,
    });
  });

  it("never reconciles or deduplicates items belonging to another root", async () => {
    const { db, writer } = await setup();
    await db
      .insertInto("media_roots")
      .values({
        ...rootFixture,
        id: "root-overlap",
        path: "/media",
        path_key: "/media",
      })
      .execute();

    await writer.commit({
      rootId: "root-overlap",
      scannedAt: SCANNED_AT,
      candidates: [available("example")],
    });

    const rows = await db
      .selectFrom("media_items")
      .select(["id", "media_root_id", "status"])
      .orderBy("id")
      .execute();
    expect(rows).toEqual([
      { id: "item-001", media_root_id: "root-overlap", status: "available" },
      {
        id: itemFixture.id,
        media_root_id: rootFixture.id,
        status: "available",
      },
    ]);
  });

  it("returns a removed item whose file still exists to the catalog under its ID", async () => {
    const { db, writer } = await setup();
    await db
      .updateTable("media_items")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", itemFixture.id)
      .execute();

    await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [available("example")],
    });

    await expect(
      db
        .selectFrom("media_items")
        .select(["id", "status", "removed_at"])
        .execute(),
    ).resolves.toEqual([
      { id: itemFixture.id, status: "available", removed_at: null },
    ]);
  });

  it("leaves a removed item whose file is gone removed, not missing", async () => {
    const { db, writer } = await setup();
    await db
      .updateTable("media_items")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", itemFixture.id)
      .execute();

    const result = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [],
    });

    expect(result).toEqual({ kind: "committed", missingCount: 0 });
    expect(await items(db)).toEqual([
      { ...itemFixture, removed_at: FIXTURE_TIME },
    ]);
  });

  it("forgets only its own root's saved probes, and none when it fails", async () => {
    const { db, writer } = await setup();
    await db.insertInto("media_roots").values(animeRootFixture).execute();
    const saved = new SavedProbeRepository(db);
    const probes = [{ pathKey: "a", result: PROBE_RESULT }];
    await saved.save(rootFixture.id, probes);
    await saved.save(animeRootFixture.id, probes);
    const commit = () =>
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: [available("new")],
      });

    await sql`
      create trigger fail_commit before update on media_roots
      begin select raise(abort, 'simulated commit failure'); end
    `.execute(db);
    await expect(commit()).rejects.toThrow(/simulated commit failure/);
    expect((await saved.find(rootFixture.id)).size).toBe(1);

    await sql`drop trigger fail_commit`.execute(db);
    await commit();
    expect((await saved.find(rootFixture.id)).size).toBe(0);
    expect((await saved.find(animeRootFixture.id)).size).toBe(1);
  });

  it("forgets only the deleted files a full scan listed, and none when it fails or is refused", async () => {
    const { db, writer } = await setup();
    const listed = available("new");
    await db.insertInto("media_roots").values(animeRootFixture).execute();
    await db
      .insertInto("deleted_media_files")
      .values(
        [
          [rootFixture.id, listed.pathKey],
          [rootFixture.id, "/unmounted.mkv"],
          [animeRootFixture.id, listed.pathKey],
        ].map(([media_root_id, path_key]) => ({ media_root_id, path_key })),
      )
      .execute();
    const deletedFiles = () =>
      db
        .selectFrom("deleted_media_files")
        .selectAll()
        .orderBy("media_root_id")
        .orderBy("path_key")
        .execute();
    const before = await deletedFiles();
    const setEnabled = (enabled: number) =>
      db
        .updateTable("media_roots")
        .set({ enabled })
        .where("id", "=", rootFixture.id)
        .execute();
    const commit = () =>
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: [listed],
      });

    await setEnabled(0);
    await expect(commit()).resolves.toEqual({ kind: "root_disabled" });
    expect(await deletedFiles()).toEqual(before);
    await setEnabled(1);

    // Fails after the entries are deleted, so only a rollback restores them.
    await sql`
      create trigger fail_commit after delete on deleted_media_files
      begin select raise(abort, 'simulated commit failure'); end
    `.execute(db);
    await expect(commit()).rejects.toThrow(/simulated commit failure/);
    expect(await deletedFiles()).toEqual(before);

    await sql`drop trigger fail_commit`.execute(db);
    await commit();
    expect(await deletedFiles()).toEqual(
      before.filter(
        (entry) =>
          entry.media_root_id !== rootFixture.id ||
          entry.path_key !== listed.pathKey,
      ),
    );
  });

  it("commits a new-files scan without touching seen items or recording a full scan", async () => {
    const { db, writer } = await setup();
    const saved = new SavedProbeRepository(db);
    await saved.save(rootFixture.id, [
      { pathKey: "/unfinished.mkv", result: PROBE_RESULT },
    ]);
    const entry = { media_root_id: rootFixture.id, path_key: "/deleted.mkv" };
    await db.insertInto("deleted_media_files").values(entry).execute();
    const commit = (seenPathKeys: string[]) =>
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: [available("new")],
        seenPathKeys,
      });

    await expect(commit([itemFixture.path_key])).resolves.toEqual({
      kind: "committed",
      missingCount: 0,
    });
    expect(await items(db)).toContainEqual(itemFixture);
    // An item the listing no longer has becomes missing, as in a full scan.
    await expect(commit([])).resolves.toEqual({
      kind: "committed",
      missingCount: 1,
    });

    expect(await lastScannedAt(db)).toBeNull();
    expect((await saved.find(rootFixture.id)).size).toBe(1);
    await expect(
      db.selectFrom("deleted_media_files").selectAll().execute(),
    ).resolves.toEqual([entry]);
  });

  it("forgets only a new-files scan's own saved probes, and none when it fails", async () => {
    const { db, writer } = await setup();
    await db.insertInto("media_roots").values(animeRootFixture).execute();
    const saved = new SavedProbeRepository(db);
    // More than one chunk, so every chunk must be forgotten.
    const candidates = Array.from({ length: 501 }, (_, index) =>
      available(`new-${index}`),
    );
    const own = [candidates[0], candidates[500]].map(({ pathKey }) => pathKey);
    const probes = [...own, "/unfinished.mkv"].map((pathKey) => ({
      pathKey,
      result: PROBE_RESULT,
    }));
    await saved.save(rootFixture.id, probes);
    await saved.save(animeRootFixture.id, probes);
    const savedKeys = async (rootId: string) => [
      ...(await saved.find(rootId)).keys(),
    ];
    const commit = () =>
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates,
        seenPathKeys: [itemFixture.path_key],
      });

    // Fails after a probe is deleted, so only a rollback restores it.
    await sql`
      create trigger fail_commit after delete on saved_probes
      begin select raise(abort, 'simulated commit failure'); end
    `.execute(db);
    await expect(commit()).rejects.toThrow(/simulated commit failure/);
    expect(await savedKeys(rootFixture.id)).toHaveLength(3);

    await sql`drop trigger fail_commit`.execute(db);
    await commit();
    expect(await savedKeys(rootFixture.id)).toEqual(["/unfinished.mkv"]);
    expect(await savedKeys(animeRootFixture.id)).toHaveLength(3);
  });

  it("refuses to commit for a root removed before finalization", async () => {
    const { db, writer } = await setup();
    await db
      .updateTable("media_roots")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", rootFixture.id)
      .execute();

    await expect(
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: [available("new-film")],
      }),
    ).resolves.toEqual({ kind: "root_not_found" });
    expect(await items(db)).toEqual([itemFixture]);
    expect(await lastScannedAt(db)).toBeNull();
  });

  it("refuses to commit for a root disabled before finalization", async () => {
    const { db, writer } = await setup();
    await db
      .updateTable("media_roots")
      .set({ enabled: 0 })
      .where("id", "=", rootFixture.id)
      .execute();

    const result = await writer.commit({
      rootId: rootFixture.id,
      scannedAt: SCANNED_AT,
      candidates: [],
    });

    expect(result).toEqual({ kind: "root_disabled" });
    expect(await items(db)).toEqual([itemFixture]);
    expect(await lastScannedAt(db)).toBeNull();
  });

  it("reports a root deleted before finalization as not found", async () => {
    const { writer } = await setup();

    await expect(
      writer.commit({
        rootId: "root-gone",
        scannedAt: SCANNED_AT,
        candidates: [],
      }),
    ).resolves.toEqual({ kind: "root_not_found" });
  });

  describe("batched commit", () => {
    // Six 500-row chunks, with the last chunk partly full so a writer
    // that only flushes full chunks would visibly drop rows.
    const CANDIDATE_COUNT = 2_600;
    const CHUNK_COUNT = 6;
    const names = Array.from(
      { length: CANDIDATE_COUNT },
      (_, index) => `batch-${String(index).padStart(5, "0")}`,
    );

    it("yields to the event loop between chunks inside the one transaction", async () => {
      const { db } = await setup();
      let upserts = 0;
      let upsertsWhenEventLoopRan: number | undefined;
      const counter = countQueries(db, (node) => {
        if (node.kind !== "InsertQueryNode") {
          return;
        }
        upserts += 1;
        if (upserts === 1) {
          setImmediate(() => {
            upsertsWhenEventLoopRan = upserts;
          });
        }
      });
      const writer = new CatalogScanWriter(counter.db, {
        createId: sequentialIds("item"),
      });

      await writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: names.map((name) => available(name)),
      });

      expect(upserts).toBe(CHUNK_COUNT);
      expect(upsertsWhenEventLoopRan).toBeLessThan(CHUNK_COUNT);
    });

    it("rolls back every earlier chunk when a later chunk fails", async () => {
      const { db, writer } = await setup();
      const lastPath = `/media/movies/${names.at(-1)}.mkv`;
      await sql`
        create trigger fail_last_chunk
        before insert on media_items
        when new.path_key = ${sql.lit(lastPath)}
        begin
          select raise(abort, 'simulated chunk failure');
        end
      `.execute(db);

      await expect(
        writer.commit({
          rootId: rootFixture.id,
          scannedAt: SCANNED_AT,
          candidates: names.map((name) => available(name)),
        }),
      ).rejects.toThrow(/simulated chunk failure/);

      expect(await items(db)).toEqual([itemFixture]);
      expect(await lastScannedAt(db)).toBeNull();
    });

    it("runs a number of statements bounded by chunk count, not candidate count", async () => {
      const { db } = await setup();
      await insertTitledItems(db, names.slice(0, 1_200));
      const counter = countQueries(db);
      const writer = new CatalogScanWriter(counter.db, {
        createId: sequentialIds("item"),
      });

      const result = await writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: names.map((name) => available(name)),
      });

      expect(result).toEqual({ kind: "committed", missingCount: 1 });
      // Root re-check, reads of the typed folders, the files with their own type
      // and the existing rows, one upsert and one chapter deletion
      // per chunk, no chapter insert since no file has any, one missing update,
      // the root's scan time, and the deletion of its saved probes and of the
      // deleted files it listed.
      expect(counter.count()).toBe(4 + 2 * CHUNK_COUNT + 1 + 1 + 1 + 1);
    });

    it("updates existing rows in place across chunks and keeps metadata when a probe fails", async () => {
      const { db, writer } = await setup();
      await insertTitledItems(db, names.slice(0, 1_500));
      const failedName = names[1_400];
      const updatedName = names[10];
      const newName = names[2_000];

      await writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: names.map((name) =>
          name === failedName ? failed(name) : available(name),
        ),
      });

      const rows = await items(db);
      const byTitle = new Map(rows.map((row) => [row.title, row]));
      expect(rows).toHaveLength(CANDIDATE_COUNT + 1);
      expect(byTitle.get(failedName)).toEqual({
        ...titledItemFixture(failedName),
        status: "probe_failed",
        probe_error: "ffprobe timed out",
        updated_at: SCANNED_AT,
        last_seen_at: SCANNED_AT,
        last_probed_at: PROBED_AT,
      });
      expect(byTitle.get(updatedName)).toEqual({
        ...titledItemFixture(updatedName),
        duration_ms: 1_234,
        has_audio: 0,
        has_video: 1,
        ...PROBED_FACTS,
        updated_at: SCANNED_AT,
        last_seen_at: SCANNED_AT,
        last_probed_at: PROBED_AT,
      });
      // IDs are drawn only for the 1,100 new path keys, in candidate order.
      expect(byTitle.get(names[1_500])?.id).toBe("item-001");
      expect(byTitle.get(newName)?.id).toBe("item-501");
      expect(byTitle.get(names.at(-1) ?? "")?.id).toBe("item-1100");
    });
  });

  it("rolls back item changes and lastScannedAt together when the transaction fails", async () => {
    const { db, writer } = await setup();
    await sql`
      create trigger fail_root_scan_update
      before update of last_scanned_at on media_roots
      begin
        select raise(abort, 'simulated commit failure');
      end
    `.execute(db);

    await expect(
      writer.commit({
        rootId: rootFixture.id,
        scannedAt: SCANNED_AT,
        candidates: [available("new-film")],
      }),
    ).rejects.toThrow(/simulated commit failure/);

    expect(await items(db)).toEqual([itemFixture]);
    expect(await lastScannedAt(db)).toBeNull();
  });
});
