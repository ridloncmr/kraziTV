import type { FileState } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { BreakCheckTarget } from "../contracts.js";
import { isKnownStamp } from "../persistence/needs-check.js";

/**
 * Stores how loud a file is, or that it has no loudness anyone could measure,
 * for the version that was listened to: the cataloged one, or what the disk said
 * while the catalog knows none. A version cataloged since is measured anew.
 */
export async function saveLoudness(
  db: Kysely<DatabaseSchema>,
  target: BreakCheckTarget,
  loudnessLufs: number | null,
  readStamp: FileState["stamp"],
  measuredAt: number,
): Promise<void> {
  const stamp = isKnownStamp(target) ? target : readStamp;
  await db
    .updateTable("media_items")
    .set({
      loudness_lufs: loudnessLufs,
      loudness_measured_at: measuredAt,
      loudness_file_size: stamp.fileSize,
      loudness_file_modified_at: stamp.fileModifiedAt,
      loudness_tries: 0,
    })
    .where("id", "=", target.mediaItemId)
    .where("removed_at", "is", null)
    .execute();
}
