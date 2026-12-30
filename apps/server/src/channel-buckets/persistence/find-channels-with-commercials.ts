import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";

/**
 * Lists the channels whose Commercials bucket holds something, whether or not it
 * can air now: ads on an unplugged drive come back, and the shows had better be
 * ready. Asked before every check for breaks, so it looks for one member of each
 * channel and never works out what a bucket gives.
 */
export async function findChannelsWithCommercials(
  db: Kysely<DatabaseSchema>,
): Promise<string[]> {
  const rows = await db
    .selectFrom("channels")
    .select("id")
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("channel_bucket_members as member")
          .select("member.channel_id")
          .whereRef("member.channel_id", "=", "channels.id")
          .where("member.bucket", "=", "commercial"),
      ),
    )
    .orderBy("id")
    .execute();
  return rows.map(({ id }) => id);
}
