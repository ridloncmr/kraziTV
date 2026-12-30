import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";

/**
 * Selects every file any channel's bucket holds, by itself or in a collection,
 * for use inside another query. Like a bucket's own counts it includes what
 * cannot air now, and never works out what each bucket gives.
 */
export function selectHeldItems(db: Kysely<DatabaseSchema>) {
  return db
    .selectFrom("channel_bucket_members as member")
    .select("member.media_item_id")
    .where("member.media_item_id", "is not", null)
    .$narrowType<{ media_item_id: string }>()
    .union(
      db
        .selectFrom("media_collection_items as held")
        .select("held.media_item_id")
        .where("held.media_collection_id", "in", (eb) =>
          eb
            .selectFrom("channel_bucket_members as member")
            .select("member.media_collection_id")
            .where("member.media_collection_id", "is not", null)
            .$narrowType<{ media_collection_id: string }>(),
        ),
    );
}
