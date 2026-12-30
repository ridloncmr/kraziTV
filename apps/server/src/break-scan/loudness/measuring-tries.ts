import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { BreakCheckTarget } from "../contracts.js";
import { isCheckCurrent, MAX_TRIES } from "../persistence/needs-check.js";
import { saveLoudness } from "./save-loudness.js";

/** Whether measuring may go on; `not_found` is a file removed since it was chosen. */
export type MeasuringStart = "started" | "given_up" | "not_found";

/**
 * Counts a try as measuring a file starts, and answers whether to go on, inside
 * the caller's transaction. It serves clips as `startTry` serves shows: a
 * version that had every try and never ended one is left unmeasured instead,
 * until the file changes. That can be another file's doing: every one under way
 * as the server ends has used up a try.
 */
export async function startMeasuring(
  trx: Kysely<DatabaseSchema>,
  target: BreakCheckTarget,
  now: number,
): Promise<MeasuringStart> {
  const { mediaItemId, fileSize, fileModifiedAt } = target;
  const last = await trx
    .selectFrom("media_items")
    .select([
      "loudness_tries as tries",
      "loudness_file_size as fileSize",
      "loudness_file_modified_at as fileModifiedAt",
    ])
    .where("id", "=", mediaItemId)
    .where("removed_at", "is", null)
    .executeTakeFirst();
  if (last === undefined) return "not_found";
  // What an earlier version of the file did says nothing about this one.
  const tries = isCheckCurrent(last, target) ? last.tries : 0;
  if (tries >= MAX_TRIES) {
    await saveLoudness(trx, target, null, target, now);
    return "given_up";
  }
  await trx
    .updateTable("media_items")
    .set({
      // The row names one version, so what an earlier one measured goes.
      loudness_lufs: null,
      loudness_measured_at: null,
      loudness_file_size: fileSize,
      loudness_file_modified_at: fileModifiedAt,
      loudness_tries: tries + 1,
    })
    .where("id", "=", mediaItemId)
    .execute();
  return "started";
}

/** Gives back the try of a measuring that says nothing about its file. */
export async function giveBackMeasuring(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<void> {
  await db
    .updateTable("media_items")
    .set((eb) => ({ loudness_tries: eb("loudness_tries", "-", 1) }))
    .where("id", "=", mediaItemId)
    .where("loudness_tries", ">", 0)
    .execute();
}
