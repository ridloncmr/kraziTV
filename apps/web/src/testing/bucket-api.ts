import type {
  Bucket,
  BucketMember,
  ChannelBucket,
  ListedBucketMember,
} from "../http/contracts/channel-buckets.js";
import { memberKey } from "../media-search/collection-or-item-search.js";
import type { BrowserApi } from "./browser-api.js";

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

/**
 * Serves channel `one`'s buckets, empty but for `filled`. As the server does,
 * a write replaces its bucket, answers only what it saved, without counts, and
 * is refused when a member carries any field but its source and hours; the
 * next read lists what is left with its counts. No two members of a bucket
 * share a file here, so a bucket's count is its members' sum.
 */
export function serveBuckets(
  api: BrowserApi,
  filled: Partial<Record<Bucket, ListedBucketMember[]>>,
): void {
  const held = new Map(BUCKETS.map((bucket) => [bucket, filled[bucket] ?? []]));
  api.handle("/channels/one/buckets", () =>
    api.response(
      BUCKETS.map((bucket): ChannelBucket & { totalDurationMs: number } => {
        const members = held.get(bucket) ?? [];
        const clipCount = members.reduce(
          (sum, each) => sum + each.clipCount,
          0,
        );
        return {
          bucket,
          clipCount,
          totalDurationMs: clipCount * 30_000,
          members,
        };
      }),
    ),
  );
  for (const bucket of BUCKETS) {
    api.handle(
      `/channels/one/buckets/${bucket}`,
      (request) => {
        const { members } = request.body as { members: BucketMember[] };
        const isRefused = members.some((member) =>
          Object.keys(member).some(
            (key) => key !== "source" && key !== "hours",
          ),
        );
        if (isRefused) {
          return api.response(
            { error: { code: "invalid_request", message: "Unknown field" } },
            400,
          );
        }
        const known = held.get(bucket) ?? [];
        held.set(
          bucket,
          members.flatMap(({ source }) =>
            known.filter(
              (each) => memberKey(each.source) === memberKey(source),
            ),
          ),
        );
        return api.response({ bucket, members });
      },
      "PUT",
    );
  }
}
