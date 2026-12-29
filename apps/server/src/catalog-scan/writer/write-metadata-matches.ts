import type { Transaction } from "kysely";

import type { MetadataMatchRecord } from "../../content-metadata/contracts.js";
import {
  deleteMatchRows,
  replaceMatchRows,
} from "../../content-metadata/persistence/match-rows.js";
import { isSettledMatch } from "../../content-metadata/persistence/settled-match.js";
import { isShow } from "../../media-items/persistence/item-conditions.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";

/**
 * Writes each record's metadata rows inside the scan's commit. A removed item
 * the scan rediscovered returns as newly discovered (spec 0010), so its old
 * decision, corrections, and tags are cleared first. Otherwise only an unsettled
 * show takes a record: the scan read what to skip before its lookups, so this
 * re-check inside the transaction keeps a choice, match, or correction made
 * meanwhile from being overwritten, and a file typed as a clip meanwhile from
 * being recorded. The items' types must already be written.
 */
export async function writeMetadataMatches(
  trx: Transaction<DatabaseSchema>,
  itemIds: ReadonlyMap<string, string>,
  records: readonly MetadataMatchRecord[],
  rediscoveredIds: readonly string[],
): Promise<void> {
  await deleteMatchRows(trx, rediscoveredIds);
  if (rediscoveredIds.length > 0) {
    for (const table of ["metadata_corrections", "media_item_tags"] as const) {
      await trx
        .deleteFrom(table)
        .where("media_item_id", "in", jsonIdList(rediscoveredIds))
        .execute();
    }
  }
  const staged = records.flatMap((record) => {
    const id = itemIds.get(record.pathKey);
    return id === undefined ? [] : [{ id, record }];
  });
  if (staged.length === 0) return;

  const skipped = new Set(
    (
      await trx
        .selectFrom("media_items")
        .leftJoin(
          "metadata_matches",
          "metadata_matches.media_item_id",
          "media_items.id",
        )
        .select("media_items.id")
        .where("media_items.id", "in", jsonIdList(staged.map(({ id }) => id)))
        .where((eb) => eb.or([isSettledMatch(eb), eb.not(isShow(eb))]))
        .execute()
    ).map((row) => row.id),
  );
  await replaceMatchRows(
    trx,
    staged.filter(({ id }) => !skipped.has(id)),
  );
}
