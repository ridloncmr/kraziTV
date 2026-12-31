import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  channelFixture,
  scheduleStateFixture,
} from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { pendingRebuildMigration } from "./058-pending-rebuild.js";

afterEach(cleanUpTestEnvironment);

describe("058_pending_rebuild", () => {
  it("leaves a schedule stored before it waiting for nothing, and takes only the two kinds", async () => {
    const { db } = await openTestDatabase();
    await db.insertInto("channels").values(channelFixture).execute();
    await db
      .insertInto("channel_schedule_states")
      .values(scheduleStateFixture)
      .execute();
    const legacy = db as Kysely<unknown>;
    const read = () =>
      db
        .selectFrom("channel_schedule_states")
        .selectAll()
        .executeTakeFirstOrThrow();
    const mark = (kind: string) =>
      db
        .updateTable("channel_schedule_states")
        .set({ pending_rebuild: kind as "regenerate" })
        .execute();

    await pendingRebuildMigration.down?.(legacy);
    const before = await read();
    await pendingRebuildMigration.up(legacy);

    await expect(read()).resolves.toEqual({ ...before, pending_rebuild: null });
    for (const kind of ["regenerate", "interrupt"]) {
      await mark(kind);
      await expect(read()).resolves.toMatchObject({ pending_rebuild: kind });
    }
    await expect(mark("later")).rejects.toThrow(/pending_rebuild_kind/);
  });
});
