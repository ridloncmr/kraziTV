import type {
  Bucket,
  BucketMember,
  BucketWrite,
  ChannelBucket,
  ListedBucketMember,
} from "../http/contracts/channel-buckets.js";
import { memberKey } from "../media-search/collection-or-item-search.js";
import { serveBreakSettings } from "./break-settings-api.js";
import type { BrowserApi } from "./browser-api.js";
import { serveProgrammingPreview } from "./programming-preview-api.js";

/** The six buckets in the order the server lists them. */
const BUCKETS: readonly Bucket[] = [
  "commercial",
  "filler",
  "promo",
  "bumper",
  "station_id",
  "infomercial",
];

/** A collection as a bucket lists it, giving all 12 of its files unless `overrides` say otherwise. */
export function bucketCollection(
  id: string,
  name: string,
  overrides: Partial<ListedBucketMember> = {},
): ListedBucketMember {
  return {
    source: { kind: "collection", mediaCollectionId: id },
    hours: null,
    name,
    itemCount: 12,
    clipCount: 12,
    tooShortCount: 0,
    ...overrides,
  };
}

/** One file as a bucket lists it, able to air unless `overrides` say otherwise. */
export function bucketFile(
  id: string,
  name: string,
  overrides: Partial<ListedBucketMember> = {},
): ListedBucketMember {
  return {
    source: { kind: "media_item", mediaItemId: id },
    hours: null,
    name,
    itemCount: 1,
    clipCount: 1,
    tooShortCount: 0,
    ...overrides,
  };
}

/** The server's refusal of a source it does not hold, which says which one. */
function notFound(source: BucketMember["source"]) {
  return source.kind === "collection"
    ? {
        code: "media_collection_not_found",
        message: "The media collection does not exist",
        mediaCollectionId: source.mediaCollectionId,
      }
    : {
        code: "media_item_not_found",
        message: "Some media items are not in the catalog",
        mediaItemIds: [source.mediaItemId],
      };
}

/**
 * Serves channel `one`'s buckets, empty but for `filled`. As the server does,
 * a write replaces its bucket, answers only what it saved, without counts, and
 * is refused when a member carries any field but its source and hours, when one
 * source is sent twice, when the bucket no longer holds what the write was
 * built from, or when a source is not in the library, naming the first; the next
 * read lists what it holds now with its counts. `library` is what else can be added, as a bucket would list
 * it. No two members of a bucket share a file here, so a bucket's count is its
 * members' sum without what is too long for the infomercial
 * window, which is as listed, whatever the window. The break settings the tab reads beside them are the
 * defaults, the channel has no rules, and the preview lists nothing. Returns what each bucket holds, for a test to change as another
 * browser would.
 */
export function serveBuckets(
  api: BrowserApi,
  filled: Partial<Record<Bucket, ListedBucketMember[]>>,
  library: readonly ListedBucketMember[] = [],
): Map<Bucket, ListedBucketMember[]> {
  serveBreakSettings(api);
  serveProgrammingPreview(api);
  api.reply("/channels/one/programming-rules", []);
  const held = new Map(BUCKETS.map((bucket) => [bucket, filled[bucket] ?? []]));
  const fingerprintOf = (bucket: Bucket) =>
    JSON.stringify(
      held.get(bucket)?.map(({ source, hours }) => [memberKey(source), hours]),
    );
  api.handle("/channels/one/buckets", () =>
    api.response(
      BUCKETS.map((bucket): ChannelBucket => {
        const members = held.get(bucket) ?? [];
        const clipCount = members.reduce(
          (sum, each) =>
            sum + each.clipCount - (each.tooLongForWindowCount ?? 0),
          0,
        );
        return {
          bucket,
          fingerprint: fingerprintOf(bucket),
          clipCount,
          totalDurationMs: clipCount * 30_000,
          members,
          ...(bucket === "infomercial" && {
            givesWindow: clipCount > 0,
          }),
        };
      }),
    ),
  );
  for (const bucket of BUCKETS) {
    api.handle(
      `/channels/one/buckets/${bucket}`,
      (request) => {
        const { fingerprint, members } = request.body as BucketWrite;
        const isRefused = members.some((member) =>
          Object.keys(member).some(
            (key) => key !== "source" && key !== "hours",
          ),
        );
        const keys = members.map(({ source }) => memberKey(source));
        if (isRefused || new Set(keys).size < keys.length) {
          return api.response(
            { error: { code: "invalid_request", message: "Invalid request" } },
            400,
          );
        }
        if (fingerprint !== fingerprintOf(bucket)) {
          return api.response(
            { error: { code: "bucket_out_of_date", message: "Changed" } },
            409,
          );
        }
        const known = [...(held.get(bucket) ?? []), ...library];
        const kept: ListedBucketMember[] = [];
        for (const { source, hours } of members) {
          const found = known.find(
            (each) => memberKey(each.source) === memberKey(source),
          );
          if (!found) return api.response({ error: notFound(source) }, 400);
          kept.push({ ...found, hours });
        }
        held.set(bucket, kept);
        return api.response({ bucket, members });
      },
      "PUT",
    );
  }
  return held;
}
