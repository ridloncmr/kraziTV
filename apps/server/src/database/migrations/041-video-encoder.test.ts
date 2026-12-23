import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { videoEncoderMigration } from "./041-video-encoder.js";

afterEach(cleanUpTestEnvironment);

describe("041_video_encoder", () => {
  it("starts an existing server on auto and keeps its other settings", async () => {
    const { db } = await openTestDatabase();
    const legacy = db as Kysely<unknown>;
    await videoEncoderMigration.down?.(legacy);
    await db
      .updateTable("server_settings")
      .set({ programming_timezone: "Europe/Oslo" })
      .execute();

    await videoEncoderMigration.up(legacy);

    await expect(
      db
        .selectFrom("server_settings")
        .select(["programming_timezone", "video_encoder"])
        .execute(),
    ).resolves.toEqual([
      { programming_timezone: "Europe/Oslo", video_encoder: "auto" },
    ]);
  });

  it.each(["h264_vaapi", null])("refuses the choice %s", async (choice) => {
    const { db } = await openTestDatabase();

    await expect(
      db
        .updateTable("server_settings")
        // Typed as a valid choice, since the value deliberately breaks it.
        .set({ video_encoder: choice as "auto" })
        .execute(),
    ).rejects.toThrow(/constraint/);
  });
});
