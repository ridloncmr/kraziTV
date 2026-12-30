import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

// Inlined as SQL text because SQLite DDL cannot take bound parameters.
const MAX_SAFE_INTEGER = sql.raw(String(Number.MAX_SAFE_INTEGER));

// What `schedule_entries_times` says of an entry's end: as 005 wrote it, and as
// breaks need it. Only the old equality kept the end a whole number.
const ENDS_WITH_ITS_MEDIA = "ends_at = starts_at + duration_ms";
const ENDS_AFTER_ITS_START = `typeof(ends_at) = 'integer'
            and ends_at between 1 and ${Number.MAX_SAFE_INTEGER}
            and ends_at > starts_at`;

export const entryBreaksMigration: Migration = {
  // Stores what generation decided about each entry's breaks (ADR 0025). An
  // entry may now end after its media does, or before it at a cut written into
  // one with breaks. Existing entries have no breaks and keep their times. No
  // table refers to schedule_entries before this, so it is rebuilt first, and
  // only then can the tables that do be created.
  async up(db: Kysely<unknown>): Promise<void> {
    await rebuildEntries(db, ENDS_WITH_ITS_MEDIA, ENDS_AFTER_ITS_START);
    await sql`alter table schedule_entries
      add column last_break_media_item_ids text`.execute(db);

    // Breaks and clips go with their entry.
    await sql`create table schedule_entry_breaks (
        schedule_entry_id text not null
          references schedule_entries(id) on delete cascade,
        position integer not null,
        offset_ms integer,
        constraint schedule_entry_breaks_pk
          primary key (schedule_entry_id, position),
        constraint schedule_entry_breaks_position_safe_integer
          check (typeof(position) = 'integer'
            and position between 0 and ${MAX_SAFE_INTEGER}),
        constraint schedule_entry_breaks_offset_ms_safe_integer
          check (offset_ms is null or (typeof(offset_ms) = 'integer'
            and offset_ms between 0 and ${MAX_SAFE_INTEGER}))
      )`.execute(db);
    // A clip's media item has no delete action, so an entry's clips hold it as
    // the entry holds its own. A purge clears it once the entry has ended and
    // keeps the clip's place, so the source says which clips were generated.
    // Following a clip of no length would never get past it.
    await sql`create table schedule_break_clips (
        schedule_entry_id text not null,
        break_position integer not null,
        position integer not null,
        source_kind text not null,
        media_item_id text references media_items(id),
        kind text not null,
        duration_ms integer not null,
        constraint schedule_break_clips_pk
          primary key (schedule_entry_id, break_position, position),
        constraint schedule_break_clips_break
          foreign key (schedule_entry_id, break_position)
          references schedule_entry_breaks(schedule_entry_id, position)
          on delete cascade,
        constraint schedule_break_clips_position_safe_integer
          check (typeof(position) = 'integer'
            and position between 0 and ${MAX_SAFE_INTEGER}),
        constraint schedule_break_clips_source
          check (source_kind = 'media_item'
            or (source_kind = 'generated' and media_item_id is null)),
        constraint schedule_break_clips_kind_known
          check (kind in ('commercial', 'filler', 'promo', 'bumper',
            'station_id')),
        constraint schedule_break_clips_duration_ms_safe_integer
          check (typeof(duration_ms) = 'integer'
            and duration_ms between 1 and ${MAX_SAFE_INTEGER})
      )`.execute(db);
    // Serves the media item foreign-key check and purge.
    await sql`create index schedule_break_clips_media_item_id
      on schedule_break_clips (media_item_id)`.execute(db);

    // Names its entry by number and not by reference: an ended entry a purge
    // deletes may hold a shuffle's newest row.
    await sql`create table channel_clip_progress (
        channel_id text not null references channels(id) on delete cascade,
        cycle_key text not null,
        sequence_number integer not null,
        progress text not null,
        constraint channel_clip_progress_pk
          primary key (channel_id, cycle_key, sequence_number),
        constraint channel_clip_progress_sequence_number_safe_integer
          check (typeof(sequence_number) = 'integer'
            and sequence_number between 0 and ${MAX_SAFE_INTEGER})
      )`.execute(db);
  },

  // Drops every break. Fails on the check if an entry still ends at another
  // time than its media, rather than silently moving it.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("channel_clip_progress").execute();
    await db.schema.dropTable("schedule_break_clips").execute();
    await db.schema.dropTable("schedule_entry_breaks").execute();
    await db.schema
      .alterTable("schedule_entries")
      .dropColumn("last_break_media_item_ids")
      .execute();
    await rebuildEntries(db, ENDS_AFTER_ITS_START, ENDS_WITH_ITS_MEDIA);
  },
};

/**
 * Recreates `schedule_entries` from its stored SQL with one part of a check
 * replaced, because SQLite cannot alter one, then copies every row and creates
 * its indexes again. Refuses a table without exactly that part, so it never
 * rebuilds the wrong thing.
 */
async function rebuildEntries(
  db: Kysely<unknown>,
  from: string,
  to: string,
): Promise<void> {
  const { rows } = await sql<{ type: string; sql: string }>`
    select type, sql from sqlite_master
    where tbl_name = 'schedule_entries' and sql is not null`.execute(db);
  const [head, tail, ...rest] =
    rows.find(({ type }) => type === "table")?.sql.split(from) ?? [];
  const name = '"schedule_entries"';
  if (tail === undefined || rest.length > 0 || !head?.includes(name)) {
    throw new Error("schedule_entries does not hold the expected end check");
  }
  await sql
    .raw(`${head.replace(name, '"schedule_entries_rebuilt"')}${to}${tail}`)
    .execute(db);
  await sql`insert into schedule_entries_rebuilt
    select * from schedule_entries`.execute(db);
  await db.schema.dropTable("schedule_entries").execute();
  await sql`alter table schedule_entries_rebuilt
    rename to schedule_entries`.execute(db);
  for (const index of rows.filter(({ type }) => type === "index")) {
    await sql.raw(index.sql).execute(db);
  }
}
