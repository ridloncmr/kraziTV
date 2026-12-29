import type { TypedFolder } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";

/**
 * Reads the folders the owner typed, grouped by media root, as the clip type
 * resolver takes them. A root with none is absent.
 */
export async function readTypedFolders(
  executor: Kysely<DatabaseSchema>,
): Promise<Map<string, TypedFolder[]>> {
  const rows = await executor
    .selectFrom("media_folder_types")
    .select(["media_root_id", "path", "clip_type"])
    .execute();
  return new Map(
    [...Map.groupBy(rows, (row) => row.media_root_id)].map(([id, folders]) => [
      id,
      folders.map(({ path, clip_type }) => ({ path, clipType: clip_type })),
    ]),
  );
}
