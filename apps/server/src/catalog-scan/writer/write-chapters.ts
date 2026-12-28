import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Transaction } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { CatalogCandidate } from "../contracts.js";

/**
 * Replaces the stored chapters of every item whose probe succeeded, inside the
 * scan's commit. A failed probe keeps the item's earlier ones, as it keeps its
 * source facts. A result saved before chapters were read clears them, because
 * its item is marked not read yet. Each chunk yields first, as the item upserts
 * do, so the event loop stays responsive.
 */
export async function writeChapters(
  trx: Transaction<DatabaseSchema>,
  itemIds: ReadonlyMap<string, string>,
  candidates: readonly CatalogCandidate[],
): Promise<void> {
  const probed = candidates.flatMap((candidate) => {
    const id = itemIds.get(candidate.pathKey);
    return id === undefined || candidate.status !== "available"
      ? []
      : [{ id, chapters: candidate.chapters ?? [] }];
  });
  for (const chunk of parameterChunks(probed.map(({ id }) => id))) {
    await yieldToEventLoop();
    await trx
      .deleteFrom("media_chapters")
      .where("media_item_id", "in", chunk)
      .execute();
  }
  const rows = probed.flatMap(({ id, chapters }) =>
    chapters.map(({ startMs, title }, position) => ({
      media_item_id: id,
      position,
      start_ms: startMs,
      title,
    })),
  );
  for (const chunk of parameterChunks(rows)) {
    await yieldToEventLoop();
    await trx.insertInto("media_chapters").values(chunk).execute();
  }
}
