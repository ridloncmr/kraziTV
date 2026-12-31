import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  fitsInfomercialWindow,
  isPlayableMedia,
  isSchedulableMedia,
  type BumperClip,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";

import {
  readBreakSettings,
  toInfomercialWindow,
} from "../../break-settings/break-settings-repository.js";
import { PREPARE_LEAD_MS } from "../../channels/runtime/prepare-lead.js";
import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaItemStatus } from "../../database/schema/media-item-table.js";
import { selectMembers, toMember } from "./bucket-rows.js";
import {
  BUCKETS,
  type Bucket,
  type BucketMember,
  type ResolvedBucket,
  type ResolvedMember,
} from "../contracts.js";

type Executor = Kysely<DatabaseSchema>;
type InfomercialWindow = ReturnType<typeof toInfomercialWindow>;

/** How many collection files one read takes before the event loop gets a turn. */
const FILES_PER_READ = 4_000;

/** The columns of a media item that decide whether a bucket can air it, and which way a bumper faces. */
const FILE_COLUMNS = [
  "media_items.id",
  "media_items.status",
  "media_items.duration_ms",
  "media_items.has_audio",
  "media_items.removed_at",
  "media_items.bumper_direction",
] as const;

/** One media item as selected by `FILE_COLUMNS`. */
interface FileRow {
  id: string;
  status: MediaItemStatus;
  duration_ms: number | null;
  has_audio: number | null;
  removed_at: number | null;
  bumper_direction: BumperClip["direction"];
}

/** A file a member holds, and whether a bucket can air it. */
interface HeldFile {
  mediaItemId: string;
  durationMs: number;
  direction: BumperClip["direction"];
  verdict: "clip" | "too_short" | "unplayable";
  /** Playable, but shorter than any program may be. Only infomercials are programs. */
  isUnderFloor: boolean;
}

/** A member with the files it holds. */
interface HeldMember extends BucketMember {
  name: string;
  files: readonly HeldFile[];
}

/**
 * Works out which clips each of a channel's six buckets can air, in the
 * owner's order; an unknown channel's are simply empty. A bucket takes any
 * playable file whatever its type, the clips programming passes over in an
 * automatic collection included, so none of programming's rules apply here.
 * Run it inside a transaction: it reads in several statements, and gives the
 * event loop a turn between them so streams keep writing. A caller that needs
 * only some buckets names them, and the files of the others are never read.
 */
export async function resolveBuckets(
  trx: Executor,
  channelId: string,
  buckets: readonly Bucket[] = BUCKETS,
): Promise<ResolvedBucket[]> {
  const collections = await readCollectionFiles(trx, channelId, buckets);
  const rows = await selectMembers(trx, channelId)
    .where("bucket", "in", buckets)
    .leftJoin(
      "media_collections",
      "media_collections.id",
      "channel_bucket_members.media_collection_id",
    )
    .leftJoin(
      "media_items",
      "media_items.id",
      "channel_bucket_members.media_item_id",
    )
    .select(FILE_COLUMNS)
    // One of them exists: a member's row goes with its collection or item.
    .select((eb) =>
      eb.fn
        .coalesce("media_collections.name", "media_items.title")
        .$notNull()
        .as("name"),
    )
    .execute();

  const infomercialWindow = buckets.includes("infomercial")
    ? toInfomercialWindow(await readBreakSettings(trx, channelId))
    : null;

  return buckets.map((bucket) => {
    const members = rows
      .filter((row) => row.bucket === bucket)
      .map((row): HeldMember => {
        const { id, status } = row;
        return {
          ...toMember(row),
          name: row.name,
          files:
            id !== null && status !== null
              ? [toHeldFile({ ...row, id, status })]
              : (collections.get(row.media_collection_id ?? "") ?? []),
        };
      });
    const clips = mergeClips(members);
    if (bucket !== "infomercial" || infomercialWindow === null) {
      return { bucket, members: members.map(countFiles), clips };
    }
    const clipsInWindow = mergeClips(
      members.map((member) => ({
        ...member,
        files: member.files.filter((file) =>
          canAirInWindow(file, infomercialWindow),
        ),
      })),
    );
    return {
      bucket,
      members: members.map((member) => ({
        ...countFiles(member),
        ...countUnusable(member, infomercialWindow),
      })),
      clips,
      givesWindow: clipsInWindow.length > 0,
      clipsInWindow,
    };
  });
}

/**
 * Reads the files of every collection in the given buckets of a channel, in
 * saved order, each collection once however many buckets hold it.
 */
async function readCollectionFiles(
  trx: Executor,
  channelId: string,
  buckets: readonly Bucket[],
): Promise<Map<string, HeldFile[]>> {
  const byCollection = new Map<string, HeldFile[]>();
  // Before the first place, because every ID sorts after an empty one.
  let last = { collectionId: "", position: -1 };
  for (;;) {
    const rows = await trx
      .selectFrom("media_collection_items as held")
      .innerJoin("media_items", "media_items.id", "held.media_item_id")
      .select(["held.media_collection_id", "held.position"])
      .select(FILE_COLUMNS)
      .where("held.media_collection_id", "in", (eb) =>
        eb
          .selectFrom("channel_bucket_members")
          .select("channel_bucket_members.media_collection_id")
          .where("channel_bucket_members.channel_id", "=", channelId)
          .where("channel_bucket_members.bucket", "in", buckets)
          .where("channel_bucket_members.media_collection_id", "is not", null)
          .$narrowType<{ media_collection_id: string }>(),
      )
      .where((eb) =>
        eb(
          eb.refTuple("held.media_collection_id", "held.position"),
          ">",
          eb.tuple(last.collectionId, last.position),
        ),
      )
      .orderBy("held.media_collection_id")
      .orderBy("held.position")
      .limit(FILES_PER_READ)
      .execute();
    for (const row of rows) {
      const files = byCollection.get(row.media_collection_id) ?? [];
      byCollection.set(row.media_collection_id, files);
      files.push(toHeldFile(row));
      last = { collectionId: row.media_collection_id, position: row.position };
    }
    if (rows.length < FILES_PER_READ) return byCollection;
    await yieldToEventLoop();
  }
}

/**
 * Decides whether a bucket can air a file. One shorter than the prepare lead
 * cannot, because the item after it could not be ready in time (ADR 0025).
 */
function toHeldFile(row: FileRow): HeldFile {
  const media = {
    status: row.status,
    durationMs: row.duration_ms,
    hasAudio: fromNullableSqliteBoolean(row.has_audio),
  };
  const file = { mediaItemId: row.id, direction: row.bumper_direction };
  if (row.removed_at !== null || !isPlayableMedia(media)) {
    return {
      ...file,
      durationMs: 0,
      verdict: "unplayable",
      isUnderFloor: false,
    };
  }
  return {
    ...file,
    durationMs: media.durationMs,
    verdict: media.durationMs < PREPARE_LEAD_MS ? "too_short" : "clip",
    isUnderFloor: !isSchedulableMedia(media),
  };
}

/** Counts what a member holds, gives, and leaves out only for being too short. */
function countFiles({ files, ...member }: HeldMember): ResolvedMember {
  const count = (verdict: HeldFile["verdict"]) =>
    files.filter((file) => file.verdict === verdict).length;
  return {
    ...member,
    itemCount: files.length,
    clipCount: count("clip"),
    tooShortCount: count("too_short"),
  };
}

/**
 * Whether the infomercial window could ever air a file a bucket holds. Its
 * member's hours are left out, as kraziBrain leaves them out: they decide when
 * a program airs, not whether there is a window.
 */
function canAirInWindow(file: HeldFile, window: InfomercialWindow): boolean {
  return (
    file.verdict === "clip" &&
    !file.isUnderFloor &&
    fitsInfomercialWindow(file.durationMs, window)
  );
}

/** Counts what a member holds that is too long or too short to be an infomercial. */
function countUnusable({ files }: HeldMember, window: InfomercialWindow) {
  return {
    tooLongForWindowCount: files.filter(
      ({ verdict, durationMs }) =>
        verdict === "clip" && !fitsInfomercialWindow(durationMs, window),
    ).length,
    underDurationFloorCount: files.filter((file) => file.isUnderFloor).length,
  };
}

/**
 * Lists a bucket's clips, each once however many members hold it. It may air in
 * any of their hours, so a single member without hours means any time.
 */
function mergeClips(members: readonly HeldMember[]): BumperClip[] {
  const clips = new Map<string, BumperClip>();
  for (const { hours, files } of members) {
    for (const { mediaItemId, durationMs, direction, verdict } of files) {
      if (verdict !== "clip") continue;
      const earlier = clips.get(mediaItemId);
      clips.set(mediaItemId, {
        mediaItemId,
        durationMs,
        direction,
        hours:
          hours === null || earlier?.hours === null
            ? null
            : [...(earlier?.hours ?? []), hours],
      });
    }
  }
  return [...clips.values()];
}
