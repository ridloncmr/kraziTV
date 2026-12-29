import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { ScannedFiles } from "../contracts.js";
import { findRequestedIds } from "../persistence/find-check-target.js";
import { readItemBreaks } from "../persistence/read-item-breaks.js";
import { findFilesLeft } from "./find-files-left.js";

/**
 * Counts the files a media scan just read that wait for a check now, chosen by
 * kraziTV or asked for by the owner. The scan has just read their media root, so
 * one that could not be read before no longer holds its files back.
 */
export async function countScannedFiles(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  { mediaRootId, scannedAt }: ScannedFiles,
  now: number,
): Promise<number> {
  const rows = await db
    .selectFrom("media_items")
    .select("id")
    .where("media_root_id", "=", mediaRootId)
    .where("last_seen_at", "=", scannedAt)
    .where("status", "=", "available")
    .where("removed_at", "is", null)
    .execute();
  const scannedIds = new Set(rows.map(({ id }) => id));
  if (scannedIds.size === 0) return 0;
  const left = await findFilesLeft(db, channelIds, now, []);
  const waitingIds = new Set(
    left
      .map(({ mediaItemId }) => mediaItemId)
      .filter((id) => scannedIds.has(id)),
  );
  const requestedIds = await findRequestedIds(db, channelIds, now);
  for (const chunk of parameterChunks(
    requestedIds.filter((id) => scannedIds.has(id)),
  )) {
    await yieldToEventLoop();
    for (const [id, { isRequested }] of await readItemBreaks(db, chunk, now)) {
      if (isRequested) waitingIds.add(id);
    }
  }
  return waitingIds.size;
}
