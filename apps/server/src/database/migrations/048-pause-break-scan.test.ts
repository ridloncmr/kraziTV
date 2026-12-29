import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { pauseBreakScanMigration } from "./048-pause-break-scan.js";

afterEach(cleanUpTestEnvironment);

describe("048_pause_break_scan", () => {
  it("leaves an existing server unpaused and keeps its other settings", async () => {
    const { db } = await openTestDatabase();
    const legacy = db as Kysely<unknown>;
    await db
      .updateTable("server_settings")
      .set({ daily_look: 0, break_scan_paused: 1 })
      .execute();
    await pauseBreakScanMigration.down?.(legacy);

    await pauseBreakScanMigration.up(legacy);

    await expect(
      db
        .selectFrom("server_settings")
        .select(["daily_look", "break_scan_paused"])
        .execute(),
    ).resolves.toEqual([{ daily_look: 0, break_scan_paused: 0 }]);
  });

  it.each([2, null])("refuses the paused value %s", async (value) => {
    const { db } = await openTestDatabase();

    await expect(
      db
        .updateTable("server_settings")
        // Typed as a number, since null deliberately breaks the column.
        .set({ break_scan_paused: value as number })
        .execute(),
    ).rejects.toThrow(/constraint/);
  });

  it("has a request stored before it include files with enough chapter marks", async () => {
    const { db } = await openTestDatabase();
    const legacy = db as Kysely<unknown>;
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db.insertInto("media_items").values(itemFixture).execute();
    const request = {
      media_item_id: itemFixture.id,
      goes_first: 1,
      runs_while_paused: 1,
      requested_at: 5,
    };
    await db
      .insertInto("media_break_requests")
      .values({ ...request, includes_chapter_marks: 0 })
      .execute();
    await pauseBreakScanMigration.down?.(legacy);

    await pauseBreakScanMigration.up(legacy);

    await expect(
      db.selectFrom("media_break_requests").selectAll().execute(),
    ).resolves.toEqual([{ ...request, includes_chapter_marks: 1 }]);
    await expect(
      db
        .updateTable("media_break_requests")
        .set({ includes_chapter_marks: 2 })
        .execute(),
    ).rejects.toThrow(/constraint/);
  });
});
