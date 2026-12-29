import { type Kysely, sql } from "kysely";
import type { Migration } from "kysely/migration";

// Inlined as SQL text because SQLite DDL cannot take bound parameters.
const MAX_SAFE_INTEGER = sql.raw(String(Number.MAX_SAFE_INTEGER));

export const channelBucketsMigration: Migration = {
  // Stores what each channel may air of each clip type (breaks and branding
  // spec 0003). A channel without rows has six empty buckets, so existing
  // channels need no backfill. The check already allows a generated source,
  // which nothing writes yet, because widening it later would rebuild the
  // table. A row goes with its channel, collection, or item, so a bucket
  // never stands in the way of deleting one.
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table channel_bucket_members (
        channel_id text not null references channels(id) on delete cascade,
        bucket text not null,
        position integer not null,
        source_kind text not null,
        media_collection_id text
          references media_collections(id) on delete cascade,
        media_item_id text references media_items(id) on delete cascade,
        start_minute integer,
        end_minute integer,
        created_at integer not null,
        constraint channel_bucket_members_primary_key
          primary key (channel_id, bucket, position),
        constraint channel_bucket_members_bucket_known
          check (bucket in ('commercial', 'filler', 'promo', 'bumper',
            'station_id', 'infomercial')),
        constraint channel_bucket_members_source check (
          (source_kind = 'collection'
            and media_collection_id is not null and media_item_id is null)
          or (source_kind = 'media_item'
            and media_item_id is not null and media_collection_id is null)
          or (source_kind = 'generated'
            and media_collection_id is null and media_item_id is null)),
        constraint channel_bucket_members_hours check (
          (start_minute is null and end_minute is null)
          or (typeof(start_minute) = 'integer'
            and typeof(end_minute) = 'integer'
            and start_minute between 0 and 1439
            and end_minute between 0 and 1439
            and start_minute <> end_minute)),
        constraint channel_bucket_members_position_safe_integer
          check (typeof(position) = 'integer'
            and position between 0 and ${MAX_SAFE_INTEGER}),
        constraint channel_bucket_members_created_at_safe_integer
          check (typeof(created_at) = 'integer'
            and created_at between 0 and ${MAX_SAFE_INTEGER})
      )`.execute(db);
    // Once per bucket; SQLite treats the other kinds' nulls as distinct, so
    // a generated source, which is all nulls, needs an index of its own.
    await sql`create unique index channel_bucket_members_bucket_collection
      on channel_bucket_members (channel_id, bucket, media_collection_id)`.execute(
      db,
    );
    await sql`create unique index channel_bucket_members_bucket_item
      on channel_bucket_members (channel_id, bucket, media_item_id)`.execute(
      db,
    );
    await sql`create unique index channel_bucket_members_bucket_generated
      on channel_bucket_members (channel_id, bucket)
      where source_kind = 'generated'`.execute(db);
    // Serve the cascades when a collection or item row is deleted.
    await sql`create index channel_bucket_members_media_collection_id
      on channel_bucket_members (media_collection_id)`.execute(db);
    await sql`create index channel_bucket_members_media_item_id
      on channel_bucket_members (media_item_id)`.execute(db);
  },

  // Drops the table with its indexes; every bucket is empty again.
  async down(db: Kysely<unknown>): Promise<void> {
    await db.schema.dropTable("channel_bucket_members").execute();
  },
};
