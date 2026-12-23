import { afterEach, describe, expect, it } from "vitest";

import {
  animeRootFixture,
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { toSourceFactColumns } from "./source-fact-columns.js";
import { findStoredDetections } from "./stored-detections.js";

afterEach(cleanUpTestEnvironment);

/** A scanned item whose header was silent and whose picture read as interlaced. */
const DETECTED = {
  ...toSourceFactColumns(PROBE_RESULT),
  video_field_order: "interlaced",
  video_field_order_source: "detected",
  probed_file_size: 700,
  probed_file_modified_at: FIXTURE_TIME,
} as const;

describe("findStoredDetections", () => {
  it("reads only the answers a rescan of the root may reuse", async () => {
    const { db } = await openTestDatabase();
    await db
      .insertInto("media_roots")
      .values([rootFixture, animeRootFixture])
      .execute();
    await db
      .insertInto("media_items")
      .values([
        titledItemFixture("interlaced", DETECTED),
        titledItemFixture("unclear", {
          ...DETECTED,
          video_field_order: null,
          video_field_order_source: null,
        }),
        titledItemFixture("failed-decode", {
          ...DETECTED,
          probed_file_size: null,
          probed_file_modified_at: null,
        }),
        titledItemFixture("header", {
          ...DETECTED,
          video_field_order_source: "header",
        }),
        titledItemFixture("no-video-block", {
          ...DETECTED,
          ...toSourceFactColumns({ video: null, audio: null }),
        }),
        titledItemFixture("other-version", {
          ...DETECTED,
          source_facts_version: 0,
        }),
        titledItemFixture("never-probed"),
        titledItemFixture("removed", {
          ...DETECTED,
          removed_at: FIXTURE_TIME,
        }),
        titledItemFixture("other-root", {
          ...DETECTED,
          media_root_id: animeRootFixture.id,
        }),
      ])
      .execute();

    const stamp = { fileSize: 700, fileModifiedAt: FIXTURE_TIME };
    await expect(findStoredDetections(db, rootFixture.id)).resolves.toEqual(
      new Map([
        [
          "/media/movies/interlaced.mkv",
          { ...stamp, fieldOrder: "interlaced" },
        ],
        ["/media/movies/unclear.mkv", { ...stamp, fieldOrder: null }],
      ]),
    );
  });
});
