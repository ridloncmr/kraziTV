import { sql, type Kysely, type RawBuilder, type SqlBool } from "kysely";

import type { DatabaseSchema } from "../schema/database-schema.js";

/**
 * Renumbers the ordered lists that `rows` selects 0..n-1 in their present
 * order. `listKey` names the columns that tell one list of the table from
 * another. SQLite checks the (list, position) key row by row, so renumbering in
 * place could collide with a row not yet moved. Rows first move past every
 * position the lists hold, where nothing can collide, then take their ranks,
 * all below where they now sit.
 */
export async function compactPositions(
  trx: Kysely<DatabaseSchema>,
  table: "media_collection_items" | "channel_bucket_members",
  listKey: readonly string[],
  rows: RawBuilder<SqlBool>,
): Promise<void> {
  await sql`
    update ${sql.table(table)}
    set position = position
      + (select max(position) + 1 from ${sql.table(table)} where ${rows})
    where ${rows}
  `.execute(trx);
  await sql`
    update ${sql.table(table)}
    set position = ranked.new_position
    from (
      select
        rowid as row_id,
        row_number() over (
          partition by ${sql.join(listKey.map((column) => sql.ref(column)))}
          order by position
        ) - 1 as new_position
      from ${sql.table(table)}
      where ${rows}
    ) as ranked
    where ${sql.table(table)}.rowid = ranked.row_id
  `.execute(trx);
}
