import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { CHAPTERS_VERSION } from "../../media-items/persistence/media-chapters.js";
import { send, typeFiles } from "../../testing/api-requests.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  answerSuggestions,
  namedGroup,
} from "../../testing/clip-type-suggestions.js";
import { ControlledBreakDetector } from "../../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { THREE_LEVEL_LIBRARY } from "../../testing/folder-fixtures.js";
import { ManualTimers } from "../../testing/manual-timers.js";
import { expectRefusal } from "../../testing/refusal-details.js";
import { seedScheduleScenario } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";
import { BreakScanService } from "../break-scan-service.js";
import { BreakScanRepository } from "../persistence/break-scan-repository.js";

afterEach(cleanUpTestEnvironment);

const MARK = { startMs: 1_200_000, title: "Act Two" };

/** Catalogs one file with a chapter mark, one the last scan did not find, and one it could not probe. */
async function seed(db: Kysely<DatabaseSchema>): Promise<void> {
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values([
      { ...itemFixture, chapters_version: CHAPTERS_VERSION },
      titledItemFixture("gone", { status: "missing" }),
      titledItemFixture("unprobed", {
        status: "probe_failed",
        probe_error: "ffprobe failed",
        duration_ms: null,
        has_audio: null,
        has_video: null,
      }),
    ])
    .execute();
  await db
    .insertInto("media_chapters")
    .values({
      media_item_id: itemFixture.id,
      position: 0,
      start_ms: MARK.startMs,
      title: MARK.title,
    })
    .execute();
}

/** Stores a request for the file that waits its turn, as one for many files does. */
async function seedRequest(db: Kysely<DatabaseSchema>): Promise<void> {
  await db
    .insertInto("media_break_requests")
    .values({
      media_item_id: itemFixture.id,
      goes_first: 0,
      runs_while_paused: 0,
      includes_chapter_marks: 1,
      requested_at: FIXTURE_TIME,
    })
    .execute();
}

/** Starts a server whose checks the test settles, and whose scan it holds. */
async function setup(seedDatabase = seed, channelIds: string[] = []) {
  const detector = new ControlledBreakDetector();
  const scan = { running: false };
  const { server, db } = await startTestServer({
    seed: seedDatabase,
    overrides: (db) => ({
      breakScans: new BreakScanService({
        breaks: new BreakScanRepository(db),
        detect: detector.detect,
        measureLoudness: detector.measureLoudness,
        readChapters: detector.readChapters,
        readState: detector.readState,
        assertListed: detector.assertListed,
        channelsWithCommercials: async () => channelIds,
        maxRunning: 1,
        isOnAir: () => false,
        isScanning: () => scan.running,
        now: () => FIXTURE_TIME,
        timers: new ManualTimers(),
        log: { warn: () => {}, error: () => {} },
      }),
    }),
  });
  return { server, db, detector, scan };
}

const BREAKS_URL = `/media-items/${itemFixture.id}/breaks`;

describe("break scan routes", () => {
  it("reads a file's chapter marks as breaks before any check", async () => {
    const { server } = await setup();

    await expect(send(server, "GET", BREAKS_URL)).resolves.toEqual({
      status: 200,
      body: {
        state: "unchecked",
        finishedAt: null,
        failureReason: null,
        failureKind: null,
        request: null,
        noBreaks: false,
        isEdited: false,
        isFileChanged: false,
        usesChapterMarks: false,
        isChecked: false,
        durationMs: itemFixture.duration_ms,
        breakPoints: [
          {
            instantMs: MARK.startMs,
            blackMs: 0,
            silenceMs: null,
            chapter: MARK,
            origin: "chapter",
            trust: "trusted",
          },
        ],
      },
    });
  });

  it("answers a check at once and shows what it found when read again", async () => {
    const { server, detector } = await setup();

    const answer = await send(server, "POST", `${BREAKS_URL}/check`);
    expect(answer).toEqual({ status: 202, body: undefined });
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect((await send(server, "GET", BREAKS_URL)).body).toMatchObject({
      request: "checking",
    });
    const fade = { instantMs: 2_400_000, blackMs: 700, silenceMs: 900 };
    detector.started[0].resolve({
      candidates: [fade],
      loudnessLufs: null,
      tookMs: 1,
    });

    await vi.waitFor(async () =>
      expect((await send(server, "GET", BREAKS_URL)).body).toMatchObject({
        state: "checked",
        finishedAt: "2024-01-01T00:00:00.000Z",
        request: null,
        breakPoints: [
          { instantMs: MARK.startMs, origin: "chapter" },
          { ...fade, origin: "found", trust: "trusted" },
        ],
      }),
    );
  });

  it("tries a file again that could not be checked twice", async () => {
    const { server, db, detector } = await setup();
    await db
      .insertInto("media_break_scans")
      .values({
        media_item_id: itemFixture.id,
        state: "failed",
        failure_reason: "FFmpeg exited with code 1",
        tries: 2,
        finished_at: FIXTURE_TIME,
      })
      .execute();
    expect((await send(server, "GET", BREAKS_URL)).body).toMatchObject({
      state: "failed",
      request: null,
    });

    const answer = await send(server, "POST", `${BREAKS_URL}/check`);

    expect(answer.status).toBe(202);
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
  });

  it("pauses, moves a file to the front without starting it, and resumes", async () => {
    const { server, db, detector } = await setup();
    const accepted = { status: 202, body: undefined };
    const done = { status: 204, body: undefined };

    await expect(send(server, "POST", "/break-scan/pause")).resolves.toEqual(
      done,
    );
    await seedRequest(db);
    await expect(
      send(server, "POST", `${BREAKS_URL}/check-next`),
    ).resolves.toEqual(accepted);
    expect((await send(server, "GET", BREAKS_URL)).body).toMatchObject({
      request: "waiting",
    });
    expect(detector.started).toEqual([]);

    await expect(send(server, "POST", "/break-scan/resume")).resolves.toEqual(
      done,
    );
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
  });

  it("stays paused when the server starts on a paused database", async () => {
    const { server, detector } = await setup(async (db) => {
      await seed(db);
      await seedRequest(db);
      await db
        .updateTable("server_settings")
        .set({ break_scan_paused: 1 })
        .execute();
    });

    await send(server, "POST", `${BREAKS_URL}/check-next`);
    await flushMicrotasks(50);
    expect(detector.started).toEqual([]);

    await send(server, "POST", `${BREAKS_URL}/check`);
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
  });

  it("refuses to move a file that is not waiting, is unknown, or could not be read", async () => {
    const { server, db } = await setup();
    await db
      .insertInto("media_break_scans")
      .values({
        media_item_id: itemFixture.id,
        state: "failed",
        failure_reason: "FFmpeg exited with code 1",
        tries: 2,
        finished_at: FIXTURE_TIME,
      })
      .execute();
    for (const [id, status, code] of [
      [itemFixture.id, 409, "break_check_not_waiting"],
      ["unknown", 404, "media_item_not_found"],
      ["gone", 409, "media_item_unavailable"],
    ] as const) {
      const answer = await send(
        server,
        "POST",
        `/media-items/${id}/breaks/check-next`,
      );
      expect(answer.status).toBe(status);
      expectRefusal(answer.body, code, { mediaItemId: id });
    }
  });

  it("answers each edit with the breaks it leaves", async () => {
    const { server } = await setup();
    const edit = (body: object) =>
      send(server, "POST", `${BREAKS_URL}/edits`, body);
    const added = 2_400_000;
    const moved = 2_500_000;

    for (const [body, instants] of [
      [{ kind: "add", instantMs: added }, [MARK.startMs, added]],
      [{ kind: "move", fromMs: added, toMs: moved }, [MARK.startMs, moved]],
      [{ kind: "remove", instantMs: MARK.startMs }, [moved]],
      [{ kind: "keep_whole", keepWhole: true }, []],
      [{ kind: "keep_whole", keepWhole: false }, [moved]],
      [{ kind: "undo_all" }, [MARK.startMs]],
    ] as const) {
      const answer = await edit(body);
      expect(answer).toMatchObject({
        status: 200,
        body: {
          isEdited: body.kind !== "undo_all",
          noBreaks: body.kind === "keep_whole" && body.keepWhole,
          breakPoints: instants.map((instantMs) => ({ instantMs })),
        },
      });
      await expect(send(server, "GET", BREAKS_URL)).resolves.toEqual(answer);
    }
  });

  it.each([
    { kind: "add", instantMs: -1 },
    { kind: "add", instantMs: 1.5 },
    { kind: "move", fromMs: 1 },
    { kind: "shuffle" },
  ])("refuses the malformed edit %o", async (body) => {
    const { server } = await setup();

    const answer = await send(server, "POST", `${BREAKS_URL}/edits`, body);

    expect(answer).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });

  it("refuses a break at or past the file's end, storing nothing", async () => {
    const { server } = await setup();
    const end = itemFixture.duration_ms ?? 0;

    for (const body of [
      { kind: "add", instantMs: end },
      { kind: "move", fromMs: MARK.startMs, toMs: end + 1 },
    ]) {
      const answer = await send(server, "POST", `${BREAKS_URL}/edits`, body);
      expect(answer.status).toBe(400);
      expectRefusal(answer.body, "break_point_past_end", {
        mediaItemId: itemFixture.id,
        durationMs: itemFixture.duration_ms,
      });
    }
    expect((await send(server, "GET", BREAKS_URL)).body).toMatchObject({
      isEdited: false,
      breakPoints: [{ instantMs: MARK.startMs }],
    });
  });

  it("refuses an edit of an unknown file, and a break in one never probed", async () => {
    const { server } = await setup();
    const add = { kind: "add", instantMs: 0 };

    const unknown = await send(
      server,
      "POST",
      "/media-items/unknown/breaks/edits",
      add,
    );
    expect(unknown.status).toBe(404);
    expectRefusal(unknown.body, "media_item_not_found", {
      mediaItemId: "unknown",
    });
    const unprobed = await send(
      server,
      "POST",
      "/media-items/unprobed/breaks/edits",
      add,
    );
    expect(unprobed.status).toBe(409);
    expectRefusal(unprobed.body, "media_item_unavailable", {
      mediaItemId: "unprobed",
    });
  });

  it.each([
    ["file", { mediaItemIds: [itemFixture.id] }],
    ["media root", { mediaRootId: rootFixture.id }],
  ])("stops decoding a file when its %s is deleted", async (_, target) => {
    const { server, detector } = await setup();
    await send(server, "POST", `${BREAKS_URL}/check`);
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));

    const removal = await send(server, "POST", "/catalog-removals", { target });

    expect(removal.status).toBe(200);
    expect(detector.started[0].stop.signal.aborted).toBe(true);
  });

  it("counts files, then asks for them", async () => {
    const { server, db, scan } = await setup();
    scan.running = true;
    await db
      .insertInto("media_items")
      .values(
        titledItemFixture("marked", { chapters_version: CHAPTERS_VERSION }),
      )
      .execute();
    await db
      .insertInto("media_chapters")
      .values(
        [40, 80].map((minutes, position) => ({
          media_item_id: "marked",
          position,
          start_ms: minutes * 60_000,
          title: "Act",
        })),
      )
      .execute();
    const requested = () =>
      db
        .selectFrom("media_break_requests")
        .select(["media_item_id", "includes_chapter_marks"])
        .orderBy("media_item_id")
        .execute();
    const url = "/break-scan/requests";
    const root = { kind: "media_root", mediaRootId: rootFixture.id };

    for (const files of [root, { kind: "library" }]) {
      await expect(
        send(server, "POST", `${url}/preview`, files),
      ).resolves.toEqual({
        status: 200,
        body: {
          fileCount: 1,
          chapterMarkFileCount: 1,
          unreadChapterFileCount: 0,
        },
      });
    }
    expect(await requested()).toEqual([]);

    // The flag is off unless given.
    await expect(send(server, "POST", url, root)).resolves.toEqual({
      status: 202,
      body: { fileCount: 1 },
    });
    expect(await requested()).toEqual([
      { media_item_id: itemFixture.id, includes_chapter_marks: 0 },
    ]);
    await expect(
      send(server, "POST", url, { ...root, includesChapterMarks: true }),
    ).resolves.toEqual({ status: 202, body: { fileCount: 2 } });
    const picked = { kind: "items", mediaItemIds: ["marked"] };
    await expect(send(server, "POST", url, picked)).resolves.toEqual({
      status: 202,
      body: { fileCount: 1 },
    });
    expect(
      (await requested()).map((row) => row.includes_chapter_marks),
    ).toEqual([1, 1]);
  });

  describe("for a folder", () => {
    const WEEDS = [
      "TV Shows/Weeds/Season 1/s01e01.mkv",
      "TV Shows/Weeds/Season 1/s01e02.mkv",
      "TV Shows/Weeds/Specials/christmas.mkv",
      "TV Shows/Weeds/trailer.mkv",
    ];
    /** Asks for the files below a folder of the fixture root, held by a scan. */
    async function setupFolders() {
      const context = await setup(async (db) => {
        await db.insertInto("media_roots").values(rootFixture).execute();
        await db
          .insertInto("media_items")
          .values(THREE_LEVEL_LIBRARY)
          .execute();
      });
      context.scan.running = true;
      const { server, db } = context;
      const ask = (
        folder: string,
        {
          path = "",
          ...body
        }: { path?: string; [field: string]: unknown } = {},
      ) =>
        send(server, "POST", `/break-scan/requests${path}`, {
          kind: "folder",
          folderRootId: rootFixture.id,
          folderPath: `${rootFixture.path}/${folder}`,
          ...body,
        });
      const requested = async () =>
        (
          await db
            .selectFrom("media_break_requests")
            .select("media_item_id")
            .orderBy("media_item_id")
            .execute()
        ).map((row) => row.media_item_id);
      return { ...context, ask, requested };
    }

    it("asks for the files at every level below it and no others", async () => {
      const { ask, requested } = await setupFolders();
      await expect(
        ask("TV Shows/Weeds", { path: "/preview" }),
      ).resolves.toEqual({
        status: 200,
        body: {
          fileCount: 4,
          chapterMarkFileCount: 0,
          unreadChapterFileCount: 4,
        },
      });
      expect(await requested()).toEqual([]);
      await expect(ask("TV Shows/Weeds")).resolves.toEqual({
        status: 202,
        body: { fileCount: 4 },
      });
      expect(await requested()).toEqual(WEEDS);

      // "TV Shows" and "TV.mkv" only begin with its name.
      await expect(ask("TV")).resolves.toMatchObject({
        body: { fileCount: 1 },
      });
      expect(await requested()).toEqual([...WEEDS, "TV/pilot.mkv"]);
    });

    it("leaves out files already checked, and those using their marks unless included", async () => {
      const { db, ask, requested } = await setupFolders();
      const [marked, checked, ...others] = WEEDS;
      await db
        .updateTable("media_items")
        .set({ chapters_version: CHAPTERS_VERSION })
        .where("id", "=", marked)
        .execute();
      await db
        .insertInto("media_chapters")
        .values(
          [40, 80].map((minutes, position) => ({
            media_item_id: marked,
            position,
            start_ms: minutes * 60_000,
            title: "Act",
          })),
        )
        .execute();
      await db
        .insertInto("media_break_scans")
        .values({
          media_item_id: checked,
          state: "checked",
          rules_version: 1,
          finished_at: FIXTURE_TIME,
          took_ms: 1,
        })
        .execute();

      await ask("TV Shows/Weeds");
      expect(await requested()).toEqual(others);
      await ask("TV Shows/Weeds", { includesChapterMarks: true });
      expect(await requested()).toEqual([marked, ...others]);
    });

    it("asks only for the shows of one that holds commercials too", async () => {
      const { server, ask, requested } = await setupFolders();
      const [show, ...commercials] = WEEDS;
      await typeFiles(server, commercials, "commercial");
      await expect(ask("TV Shows/Weeds")).resolves.toMatchObject({
        body: { fileCount: 1 },
      });
      expect(await requested()).toEqual([show]);
    });

    it("refuses one that holds no cataloged file, or is on no media root", async () => {
      const { db, ask } = await setupFolders();
      for (const path of ["", "/preview"]) {
        const empty = await ask("Movies", { path });
        expect(empty.status).toBe(404);
        expectRefusal(empty.body, "folder_not_found", {
          mediaRootId: rootFixture.id,
          path: `${rootFixture.path}/Movies`,
        });
        const outside = await ask("", { path, folderPath: "/elsewhere" });
        expect(outside.status).toBe(404);
        const rootless = await ask("TV", { path, folderRootId: "no-such" });
        expect(rootless.status).toBe(404);
        expectRefusal(rootless.body, "media_root_not_found", {
          mediaRootId: "no-such",
        });
        const { status } = await ask("TV", { path, folderPath: undefined });
        expect(status).toBe(400);
      }
      await db.updateTable("media_items").set({ removed_at: 1 }).execute();
      expect((await ask("TV")).status).toBe(404);
    });
  });

  it("refuses to check a file that is no show", async () => {
    const { server, detector } = await setup();
    await typeFiles(server, [itemFixture.id], "filler");
    for (const action of ["check", "check-next"]) {
      const { status, body } = await send(
        server,
        "POST",
        `${BREAKS_URL}/${action}`,
      );
      expect(status).toBe(409);
      expectRefusal(body, "media_item_not_show", {
        mediaItemId: itemFixture.id,
      });
    }
    expect(detector.started).toEqual([]);
  });

  it.each([
    [
      "the folder's type",
      (server: FastifyInstance) =>
        send(server, "PUT", "/media-items/folder/clip-type", {
          mediaRootId: rootFixture.id,
          path: `${rootFixture.path}/Commercials`,
          clipType: "commercial",
        }),
    ],
    [
      "the file's own type",
      (server: FastifyInstance) =>
        typeFiles(server, ["item-001"], "commercial"),
    ],
    [
      "an accepted suggestion",
      (server: FastifyInstance) =>
        answerSuggestions(
          server,
          "accept",
          namedGroup(`${rootFixture.path}/Commercials`),
        ),
    ],
  ])(
    "stops a check once %s makes its file a clip, and checks it once it is a show again",
    async (_, makeClip) => {
      const { server, detector } = await setup(
        async (db) => {
          await seedScheduleScenario(db, {
            items: [
              {
                durationMs: 7_200_000,
                path: `${rootFixture.path}/Commercials/cola.mkv`,
              },
            ],
            source: "chronological",
          });
        },
        [channelFixture.id],
      );
      await server.ready();
      await vi.waitFor(() => expect(detector.started).toHaveLength(1));

      await makeClip(server);
      // No timer here ever goes off, so only the change itself can do this.
      await vi.waitFor(() =>
        expect(detector.started[0].stop.signal.aborted).toBe(true),
      );
      await expect(send(server, "GET", "/break-scan")).resolves.toMatchObject({
        body: { totalCount: 0 },
      });
      expect(detector.started).toHaveLength(1);

      await typeFiles(server, ["item-001"], "show");
      await vi.waitFor(() => expect(detector.started).toHaveLength(2));
    },
  );

  it("refuses many files that do not exist or are not named properly", async () => {
    const { server } = await setup();
    for (const url of [
      "/break-scan/requests",
      "/break-scan/requests/preview",
    ]) {
      const post = (body: object) => send(server, "POST", url, body);
      const root = await post({ kind: "media_root", mediaRootId: "no-such" });
      expect(root.status).toBe(404);
      expectRefusal(root.body, "media_root_not_found", {
        mediaRootId: "no-such",
      });
      const collection = await post({
        kind: "collection",
        mediaCollectionId: "no-such",
      });
      expect(collection.status).toBe(404);
      expectRefusal(collection.body, "media_collection_not_found", {
        mediaCollectionId: "no-such",
      });
      const items = await post({
        kind: "items",
        mediaItemIds: [itemFixture.id, "no-such"],
      });
      expect(items.status).toBe(400);
      expectRefusal(items.body, "media_item_not_found", {
        mediaItemIds: ["no-such"],
      });
      for (const body of [
        { kind: "items", mediaItemIds: [] },
        { kind: "items", mediaItemIds: ["no-such", "no-such"] },
        // Picked files are checked whatever their marks.
        {
          kind: "items",
          mediaItemIds: ["no-such"],
          includesChapterMarks: true,
        },
        { kind: "library", includesChapterMarks: "yes" },
        { kind: "everything" },
      ]) {
        expect((await post(body)).status).toBe(400);
      }
    }
  });

  it("checks a channel's file at once when its media root is turned on", async () => {
    const { server, detector } = await setup(
      async (db) => {
        await seedScheduleScenario(db, {
          items: [{ durationMs: 7_200_000 }],
          source: "chronological",
        });
        await db.updateTable("media_roots").set({ enabled: 0 }).execute();
      },
      [channelFixture.id],
    );
    // The first look, as the server starts, finds nothing it may check.
    await server.ready();
    await expect(send(server, "GET", "/break-scan")).resolves.toMatchObject({
      body: { state: "caught_up", totalCount: 0 },
    });
    await flushMicrotasks(50);
    expect(detector.started).toEqual([]);

    const { status } = await send(
      server,
      "PATCH",
      `/media-roots/${rootFixture.id}`,
      { enabled: true },
    );

    expect(status).toBe(200);
    // No timer here ever goes off, so only the change itself can start it.
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
  });

  it("refuses an unknown file and one the last scan could not read", async () => {
    const { server, detector } = await setup();

    for (const [method, url] of [
      ["GET", "/media-items/unknown/breaks"],
      ["POST", "/media-items/unknown/breaks/check"],
    ] as const) {
      const { status, body } = await send(server, method, url);
      expect(status).toBe(404);
      expectRefusal(body, "media_item_not_found", { mediaItemId: "unknown" });
    }
    const { status, body } = await send(
      server,
      "POST",
      "/media-items/gone/breaks/check",
    );
    expect(status).toBe(409);
    expectRefusal(body, "media_item_unavailable", { mediaItemId: "gone" });
    expect(detector.started).toEqual([]);
  });
});
