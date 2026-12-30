import { afterEach, describe, expect, it } from "vitest";

import { send } from "../../testing/api-requests.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** Starts a server with one file checked for breaks and one never. */
async function setUp() {
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db
        .insertInto("media_items")
        .values([itemFixture, titledItemFixture("unchecked")])
        .execute();
      await db
        .insertInto("media_break_scans")
        .values({
          media_item_id: itemFixture.id,
          state: "checked",
          rules_version: 1,
          finished_at: FIXTURE_TIME,
          took_ms: 60_000,
        })
        .execute();
    },
  });
  return server;
}

describe("break overview routes", () => {
  it("sums up the work", async () => {
    const server = await setUp();

    await expect(send(server, "GET", "/break-scan")).resolves.toEqual({
      status: 200,
      body: {
        state: "caught_up",
        hasStartedUnasked: false,
        cannotStartFfmpeg: false,
        uncheckedShows: { count: 0, channelNumber: null },
        counts: { checking: 0, upNext: 0, checked: 1, failed: 0 },
        waiting: { forRetry: 0, forFile: 0 },
        totalCount: 1,
        lastFinishedAt: "2024-01-01T00:00:00.000Z",
        nextDayMsLeft: null,
        allMsLeft: null,
      },
    });
  });

  it("lists files with what each row shows, and nothing else", async () => {
    const server = await setUp();

    const { body } = await send(
      server,
      "GET",
      "/break-scan/files?list=checked&filter=none_found&q=example",
    );

    expect(body).toEqual({
      items: [
        {
          mediaItem: expect.objectContaining({
            id: itemFixture.id,
            title: "Example",
          }),
          breakCount: 0,
          usesChapterMarks: false,
          isChecked: true,
          isRequested: false,
          noBreaks: false,
          isEdited: false,
          isFileChanged: false,
          finishedAt: "2024-01-01T00:00:00.000Z",
          failureKind: null,
          failureReason: null,
          runningMs: null,
          nextAiring: null,
        },
      ],
      total: 1,
    });
  });

  it.each([
    ["The file changed since the last media scan", "file_changed"],
    ["The file could not be read", "unreadable"],
    ["Looking for breaks took too long", "took_too_long"],
    ["FFmpeg exited with code 183: Invalid data found", "other"],
  ])("tells what kind of failure %j is", async (reason, failureKind) => {
    const { server } = await startTestServer({
      seed: async (db) => {
        await db.insertInto("media_roots").values(rootFixture).execute();
        await db.insertInto("media_items").values(itemFixture).execute();
        await db
          .insertInto("media_break_scans")
          .values({
            media_item_id: itemFixture.id,
            state: "failed",
            tries: 2,
            failure_reason: reason,
            rules_version: 1,
            finished_at: FIXTURE_TIME,
          })
          .execute();
      },
    });

    await expect(
      send(server, "GET", "/break-scan/files?list=failed"),
    ).resolves.toMatchObject({
      body: { items: [{ failureKind, failureReason: reason }], total: 1 },
    });
  });

  it.each([
    ["no list", ""],
    ["an unknown list", "list=waiting"],
    ["a filter on another list", "list=up_next&filter=edited"],
    ["too long a page", "list=checked&limit=201"],
  ])("refuses %s", async (_, query) => {
    const server = await setUp();

    await expect(
      send(server, "GET", `/break-scan/files?${query}`),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });
});
