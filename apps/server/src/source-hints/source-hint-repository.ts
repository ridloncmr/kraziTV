import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import {
  jsonIdList,
  parameterChunks,
} from "../database/writes/parameter-chunks.js";
import type { RecordSources } from "../database/writes/record-sources.js";
import {
  groupFallbackName,
  listCatalogGroups,
} from "../media-collections/criteria/catalog-groups.js";
import { matchedIdentity } from "../media-collections/criteria/match-criterion.js";
import { readMatchableItems } from "../media-collections/criteria/matchable-items.js";
import type { MatchableItem } from "../media-collections/contracts.js";
import { compareNames } from "../media-collections/name-order.js";
import { collectionExists } from "../media-collections/persistence/collection-rows.js";
import { findUnknownMediaItemIds } from "../media-items/persistence/media-item-repository.js";
import type {
  SourceHints,
  SourceHintTarget,
  SourceHintTargets,
} from "./contracts.js";
import { toSourceHintColumns } from "./source-hint-columns.js";

/**
 * Stores the owner's source hints, always on single items: a series or
 * collection only names which items one save reaches, so a file added to it
 * later has none. Hints never change what matches or what is scheduled.
 */
export class SourceHintRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #now: () => number;

  // The clock is injectable so tests can assert exact timestamps.
  constructor(
    db: Kysely<DatabaseSchema>,
    options: Pick<RecordSources, "now"> = {},
  ) {
    this.#db = db;
    this.#now = options.now ?? Date.now;
  }

  /**
   * Replaces one item's hints and returns whether the item is cataloged. The
   * check shares the write's transaction, so a removed item never keeps hints
   * a later scan would bring back with it.
   */
  save(mediaItemId: string, hints: SourceHints): Promise<boolean> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const unknown = await findUnknownMediaItemIds(trx, [mediaItemId]);
      if (unknown.length > 0) return false;
      await replaceHints(trx, [mediaItemId], hints, this.#now());
      return true;
    });
  }

  /**
   * Replaces the hints of every item the target reaches and returns how many
   * that is, or undefined for a target that does not exist. The items are read
   * under the write's own authority, so the count is exactly what was written.
   */
  saveToTarget(
    target: SourceHintTarget,
    hints: SourceHints,
  ): Promise<number | undefined> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const ids = await findTargetItemIds(trx, target);
      if (ids === undefined) return undefined;
      await replaceHints(trx, ids, hints, this.#now());
      return ids.length;
    });
  }

  /**
   * Lists the series and collections an item's hints can also be applied to,
   * counting what `saveToTarget` would write now, or returns undefined for an
   * item that is not cataloged.
   */
  async listTargets(
    mediaItemId: string,
  ): Promise<SourceHintTargets | undefined> {
    const items = await readMatchableItems(this.#db);
    const item = items.find(({ id }) => id === mediaItemId);
    if (item === undefined) return undefined;
    const collections = await this.#db
      .selectFrom("media_collections")
      .innerJoin(
        "media_collection_items",
        "media_collection_items.media_collection_id",
        "media_collections.id",
      )
      .where("media_collections.id", "in", (eb) =>
        eb
          .selectFrom("media_collection_items as membership")
          .select("membership.media_collection_id")
          .where("membership.media_item_id", "=", mediaItemId),
      )
      .select((eb) => [
        "media_collections.id",
        "media_collections.name",
        eb.fn.countAll<number>().as("itemCount"),
      ])
      .groupBy("media_collections.id")
      .execute();
    const tmdbId = matchedIdentity("series", item);
    return {
      series: tmdbId === null ? null : describeSeries(items, tmdbId),
      collections: collections.sort(compareNames),
    };
  }
}

/**
 * The cataloged episodes matched to a series, by the same effective identity
 * an automatic collection uses, so one corrected to another series is left
 * out. Unlike a collection it includes episodes whose TMDB data expired: they
 * are still matched, and a hint is about the file.
 */
function episodesOf(
  items: readonly MatchableItem[],
  tmdbId: number,
): MatchableItem[] {
  return items.filter((item) => matchedIdentity("series", item) === tmdbId);
}

/** Names a series as collection pickers do, with how many episodes a save reaches. */
function describeSeries(items: readonly MatchableItem[], tmdbId: number) {
  const episodes = episodesOf(items, tmdbId);
  const [group] = listCatalogGroups("series", episodes);
  return {
    tmdbId,
    name: group?.name ?? groupFallbackName("series", tmdbId),
    itemCount: episodes.length,
  };
}

/**
 * The items a target reaches, or undefined when it does not exist: a series no
 * cataloged episode is matched to, or an unknown collection.
 */
async function findTargetItemIds(
  trx: Kysely<DatabaseSchema>,
  target: SourceHintTarget,
): Promise<string[] | undefined> {
  if (target.kind === "series") {
    const episodes = episodesOf(await readMatchableItems(trx), target.tmdbId);
    return episodes.length === 0 ? undefined : episodes.map(({ id }) => id);
  }
  if (!(await collectionExists(trx, target.mediaCollectionId))) {
    return undefined;
  }
  const members = await trx
    .selectFrom("media_collection_items")
    .select("media_item_id")
    .where("media_collection_id", "=", target.mediaCollectionId)
    .execute();
  return members.map((member) => member.media_item_id);
}

/**
 * Gives every listed item exactly these hints, keeping when each was first
 * hinted. Hints that are all defaults delete the rows instead, so an item with
 * a row is always one the owner hinted.
 */
async function replaceHints(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  hints: SourceHints,
  now: number,
): Promise<void> {
  if (hints.interlaced === null && hints.shape === null && !hints.playSafe) {
    await trx
      .deleteFrom("media_item_source_hints")
      .where("media_item_id", "in", jsonIdList(mediaItemIds))
      .execute();
    return;
  }
  const columns = { ...toSourceHintColumns(hints), updated_at: now };
  for (const chunk of parameterChunks(mediaItemIds)) {
    await trx
      .insertInto("media_item_source_hints")
      .values(
        chunk.map((id) => ({ media_item_id: id, ...columns, created_at: now })),
      )
      .onConflict((conflict) =>
        conflict.column("media_item_id").doUpdateSet(columns),
      )
      .execute();
  }
}
