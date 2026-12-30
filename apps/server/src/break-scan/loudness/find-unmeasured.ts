import { sql, type Kysely, type SqlBool } from "kysely";

import { selectHeldItems } from "../../channel-buckets/persistence/select-held-items.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { BreakCheckTarget, UnmeasuredFile } from "../contracts.js";
import { selectTargets, toTarget } from "../persistence/find-check-target.js";

/**
 * Lists the files whose loudness is still to be measured, shortest first, since
 * a commercial is ready in the time an hour of cartoons takes to begin. Files on
 * a disabled media root wait until it is enabled.
 */
export async function findUnmeasured(
  db: Kysely<DatabaseSchema>,
): Promise<UnmeasuredFile[]> {
  const rows = await db
    .selectFrom("media_items as items")
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select(["items.id", "items.media_root_id"])
    .where("items.status", "=", "available")
    .where("items.removed_at", "is", null)
    .where(needsLoudness(db))
    .orderBy("items.duration_ms")
    .orderBy("items.id")
    .execute();
  return rows.map((row) => ({
    mediaItemId: row.id,
    mediaRootId: row.media_root_id,
  }));
}

/**
 * Reads one of the files `findUnmeasured` listed, or nothing when it needs no
 * measuring any more: that list was made a while ago.
 */
export async function findUnmeasuredTarget(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<BreakCheckTarget | undefined> {
  const row = await selectTargets(db)
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .where("items.id", "=", mediaItemId)
    .where(needsLoudness(db))
    .executeTakeFirst();
  return (
    row && {
      ...toTarget(row, {
        includesChapterMarks: false,
        runsWhilePaused: false,
        isRequested: false,
        isLoudnessOnly: true,
      }),
      // Only its sound counts, so its chapters are left for whoever needs them.
      hasUnreadChapters: false,
    }
  );
}

/**
 * Whether a file with sound is a clip, an infomercial or in a bucket, and
 * neither this nor a check for breaks has listened to this version of it. One
 * that was listened to in vain counts as done: it would only fail again. For a
 * query that names its tables `items`, `roots` and `scans`.
 */
function needsLoudness(db: Kysely<DatabaseSchema>) {
  return sql<SqlBool>`(roots.enabled = 1 and items.has_audio = 1
    and (items.effective_clip_type != 'show'
      or items.id in (${selectHeldItems(db)}))
    and not (items.loudness_measured_at is not null
      and ${isOfCatalogedFile("items.loudness_file_size", "items.loudness_file_modified_at")})
    and not (scans.rules_version is not null
      and ${isOfCatalogedFile("scans.probed_file_size", "scans.probed_file_modified_at")}))`;
}

/** Says in SQL what `isCheckCurrent` says, so that a finished library lists no rows. */
function isOfCatalogedFile(size: string, modifiedAt: string) {
  return sql<SqlBool>`(items.probed_file_size is null
    or items.probed_file_modified_at is null
    or (${sql.ref(size)} is items.probed_file_size
      and ${sql.ref(modifiedAt)} is items.probed_file_modified_at))`;
}
