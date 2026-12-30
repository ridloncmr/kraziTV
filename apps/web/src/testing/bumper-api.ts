import type {
  Bumper,
  BumperDirection,
  BumperDirectionWrite,
} from "../http/contracts/channel-buckets.js";
import { itemWith } from "./admin-fixtures.js";
import type { BrowserApi } from "./browser-api.js";

const CLIPS = "/channels/one/buckets/bumper/clips";

/** Where the way bumpers face is saved. */
export const DIRECTIONS = "/media-items/bumper-directions/batch";

/** A 30-second bumper file whose ID is its title. */
export function bumper(
  title: string,
  bumperDirection: BumperDirection = null,
): Bumper {
  return {
    ...itemWith(title, {}),
    durationMs: 30_000,
    clipType: "bumper",
    bumperDirection,
  };
}

/**
 * Serves what channel `one`'s Bumpers bucket can air as the server does: a
 * page by offset with the whole count, and a save that names an unknown file
 * is refused whole. Returns the library by file ID, in the bucket's order, for
 * a test to change as another browser would.
 */
export function serveBumpers(
  api: BrowserApi,
  bumpers: readonly Bumper[],
): Map<string, Bumper> {
  const library = new Map(bumpers.map((each) => [each.id, each]));
  api.handle(CLIPS, ({ query }) => {
    const offset = Number(query.get("offset"));
    const end = offset + Number(query.get("limit"));
    return api.response({
      items: [...library.values()].slice(offset, end),
      total: library.size,
    });
  });
  api.handle(
    DIRECTIONS,
    ({ body }) => {
      const { mediaItemIds, bumperDirection } = body as BumperDirectionWrite;
      const unknown = mediaItemIds.filter((id) => !library.has(id));
      if (unknown.length > 0) {
        return api.response(
          {
            error: {
              code: "media_item_not_found",
              message: "Some media items are not in the catalog",
              details: { mediaItemIds: unknown },
            },
          },
          400,
        );
      }
      let changedItemCount = 0;
      for (const id of mediaItemIds) {
        const known = library.get(id);
        if (!known || known.bumperDirection === bumperDirection) continue;
        library.set(id, { ...known, bumperDirection });
        changedItemCount += 1;
      }
      return api.response({ changedItemCount });
    },
    "POST",
  );
  return library;
}
