import { randomUUID } from "node:crypto";

import { currentPathPlatform } from "@krazitv/media";
import { sql, type Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import type { RecordSources } from "../../database/writes/record-sources.js";
import type { MediaFolderRef } from "../../media-items/contracts.js";
import { findMediaFolder } from "../../media-items/persistence/media-folders.js";
import { findUnknownMediaItemIds } from "../../media-items/persistence/media-item-repository.js";
import {
  listCatalogGenres,
  listCatalogGroups,
  listCatalogTags,
} from "../criteria/catalog-groups.js";
import { knownMatch, matchMembership } from "../criteria/match-criterion.js";
import { readMatchableItems } from "../criteria/matchable-items.js";
import { compareNames } from "../name-order.js";
import {
  acceptRecommendation,
  decideRecommendation,
} from "../recommendations/recommendation-decisions.js";
import { readRecommendations } from "../recommendations/recommendations.js";
import {
  deleteEndedReservations,
  listBlockingReservations,
} from "../../reservations/persistence/reservation-rows.js";
import { findChannelsUsingCollection } from "./channels-using-collection.js";
import {
  collectionExists,
  findByCriterion,
  insertCollection,
  selectMembers,
  toMediaCollections,
} from "./collection-rows.js";
import {
  readExcludedIds,
  readExcludedItems,
} from "../exclusions/excluded-items.js";
import type {
  AcceptRecommendationResult,
  CatalogGenre,
  CatalogGroup,
  CatalogTag,
  TmdbKind,
  CollectionCriterion,
  CreateFolderCollectionResult,
  CreateMediaCollectionResult,
  DeleteMediaCollectionResult,
  ExcludedItem,
  MatchableItem,
  MediaCollection,
  MediaCollectionMember,
  MediaCollectionSummary,
  Recommendation,
  RecommendationAcceptance,
} from "../contracts.js";

/**
 * Persists media collections and their explicit item order. Duplicate member
 * IDs are a caller error: the unique constraint throws and the write rolls back.
 */
export class MediaCollectionRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #createId: () => string;
  readonly #now: () => number;

  // Clock and ID sources are injectable so tests can assert exact timestamps and IDs.
  constructor(db: Kysely<DatabaseSchema>, options: RecordSources = {}) {
    this.#db = db;
    this.#createId = options.createId ?? randomUUID;
    this.#now = options.now ?? Date.now;
  }

  /** Creates a manual collection and its ordered members atomically, or nothing if any item is unknown. */
  async create(
    name: string,
    mediaItemIds: readonly string[] = [],
  ): Promise<CreateMediaCollectionResult> {
    return this.#db.transaction().execute(async (trx) => {
      const unknown = await findUnknownMediaItemIds(trx, mediaItemIds);
      if (unknown.length > 0) {
        return { kind: "unknown_media_items", mediaItemIds: unknown };
      }

      const collection = await insertCollection(trx, {
        id: this.#createId(),
        name,
        now: this.#now(),
        memberIds: mediaItemIds,
      });
      return { kind: "created", collection };
    });
  }

  /**
   * Creates an automatic collection holding what its criterion matches now.
   * Matching and the insert share one immediate transaction, so the
   * membership comes from the facts committed when the collection appears
   * and no fact write can land between the two. A new collection feeds no
   * programming block yet, so no schedule changes with it.
   */
  async createAutomatic(
    name: string,
    criterion: CollectionCriterion,
  ): Promise<MediaCollection> {
    return runImmediateTransaction(this.#db, async (pinned) => {
      const items = await readMatchableItems(pinned);
      return this.#insertAutomatic(pinned, name, criterion, items);
    });
  }

  /**
   * Creates an automatic collection of every cataloged file below a folder,
   * or returns the one already kept for it, so adding a folder twice never
   * makes two. Stores the folder's path and not its media root, so a root
   * removed and added again fills the collection after its scan.
   */
  async createFromFolder(
    name: string,
    ref: MediaFolderRef,
  ): Promise<CreateFolderCollectionResult> {
    return runImmediateTransaction(this.#db, async (pinned) => {
      const folder = await findMediaFolder(pinned, ref, currentPathPlatform());
      if (folder.kind !== "found") return folder;
      const criterion = { kind: "folder", path: folder.path } as const;
      const items = await readMatchableItems(pinned);
      if (!items.some((item) => knownMatch(criterion, item))) {
        return { kind: "folder_not_found" };
      }
      const existing = await findByCriterion(pinned, criterion);
      if (existing !== undefined) {
        return { kind: "existing", collection: existing };
      }
      return {
        kind: "created",
        collection: await this.#insertAutomatic(pinned, name, criterion, items),
      };
    });
  }

  /** Saves a new automatic collection holding what its criterion matches in `items`. */
  #insertAutomatic(
    pinned: Kysely<DatabaseSchema>,
    name: string,
    criterion: CollectionCriterion,
    items: readonly MatchableItem[],
  ): Promise<MediaCollection> {
    const { members, incomplete } = matchMembership(criterion, items, [], []);
    return insertCollection(pinned, {
      id: this.#createId(),
      name,
      now: this.#now(),
      memberIds: members.map((member) => member.id),
      automatic: { criterion, incomplete },
    });
  }

  /**
   * Returns the ordered members a criterion would give a collection now,
   * writing nothing. Given a collection, its exclusions apply, so the
   * preview equals what changing that collection's criterion applies;
   * undefined when that collection is unknown.
   */
  async previewCriterion(
    criterion: CollectionCriterion,
    mediaCollectionId?: string,
  ): Promise<MediaCollectionMember[] | undefined> {
    if (
      mediaCollectionId !== undefined &&
      !(await collectionExists(this.#db, mediaCollectionId))
    ) {
      return undefined;
    }
    const { members } = matchMembership(
      criterion,
      await readMatchableItems(this.#db),
      [],
      mediaCollectionId === undefined
        ? []
        : await readExcludedIds(this.#db, mediaCollectionId),
    );
    return members.map((item, position) => ({
      position,
      mediaItemId: item.id,
      title: item.title,
      path: item.path,
      status: item.status,
      durationMs: item.durationMs,
    }));
  }

  /** Lists the TMDB series or franchises cataloged items belong to, for choosing a criterion of `kind`. */
  async listCatalogGroups(kind: TmdbKind): Promise<CatalogGroup[]> {
    return listCatalogGroups(kind, await readMatchableItems(this.#db));
  }

  /** Lists the accepted genres on cataloged items, for choosing a genre criterion. */
  async listCatalogGenres(): Promise<CatalogGenre[]> {
    return listCatalogGenres(await readMatchableItems(this.#db));
  }

  /** Lists the tags on cataloged items, for choosing a tag criterion. */
  async listCatalogTags(): Promise<CatalogTag[]> {
    return listCatalogTags(await readMatchableItems(this.#db));
  }

  /**
   * Lists every collection with its member and missing-member counts, by
   * case-folded name with ID as a stable tie-breaker. One grouped query, so
   * the counts never need a read per collection.
   */
  async list(): Promise<MediaCollectionSummary[]> {
    const rows = await this.#db
      .selectFrom("media_collections")
      .leftJoin(
        "media_collection_items",
        "media_collection_items.media_collection_id",
        "media_collections.id",
      )
      .leftJoin(
        "media_items",
        "media_items.id",
        "media_collection_items.media_item_id",
      )
      .selectAll("media_collections")
      .select((eb) => [
        eb.fn
          .count<number>("media_collection_items.media_item_id")
          .as("member_count"),
        sql<number>`count(case when ${eb.ref("media_items.status")} = 'missing' then 1 end)`.as(
          "missing_count",
        ),
      ])
      .groupBy("media_collections.id")
      .execute();
    const collections = await toMediaCollections(this.#db, rows);
    return rows
      .map((row, index) => ({
        ...collections[index],
        memberCount: row.member_count,
        missingCount: row.missing_count,
      }))
      .sort(compareNames);
  }

  /** Loads one collection; returns undefined when the ID is unknown. */
  async findById(id: string): Promise<MediaCollection | undefined> {
    const row = await this.#db
      .selectFrom("media_collections")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : (await toMediaCollections(this.#db, [row]))[0];
  }

  /** Renames a collection, leaving any criterion alone; returns undefined when it does not exist. */
  async rename(id: string, name: string): Promise<MediaCollection | undefined> {
    const row = await this.#db
      .updateTable("media_collections")
      .set({ name, updated_at: this.#now() })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst();
    return row === undefined
      ? undefined
      : (await toMediaCollections(this.#db, [row]))[0];
  }

  /**
   * Turns a collection manual, keeping its members and their order: its
   * criterion, exclusions, and maintenance diagnostics go, so maintenance
   * never reads it again. Membership is unchanged, so no schedule changes.
   * Read and written under write authority, so a pass that commits first
   * has already finished with it and one that commits later skips it.
   * Converting a manual collection changes nothing.
   */
  async convertToManual(id: string): Promise<MediaCollection | undefined> {
    return runImmediateTransaction(this.#db, async (pinned) => {
      const row = await pinned
        .updateTable("media_collections")
        .set({
          maintenance_mode: "manual",
          criterion: null,
          maintained_at: null,
          maintenance_error: null,
          maintenance_incomplete: null,
        })
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirst();
      if (row === undefined) return undefined;
      await pinned
        .deleteFrom("media_collection_exclusions")
        .where("media_collection_id", "=", id)
        .execute();
      const [collection] = await toMediaCollections(pinned, [row]);
      return collection;
    });
  }

  /**
   * Deletes a collection no assignment or unended reservation plays; its
   * membership and the ended reservations that played it go with it, and
   * its media items remain. The block check shares the delete's
   * transaction, so its snapshot is the one the delete writes against. If
   * another connection commits a block in between, SQLite refuses the stale
   * write with `SQLITE_BUSY`, which propagates; the foreign key still
   * guarantees no block is ever left dangling.
   */
  async delete(id: string): Promise<DeleteMediaCollectionResult> {
    return this.#db.transaction().execute(async (trx) => {
      if (!(await collectionExists(trx, id))) {
        return { kind: "not_found" };
      }
      const now = this.#now();
      const channelIds = await findChannelsUsingCollection(trx, id, now);
      if (channelIds.length > 0) {
        return {
          kind: "in_use",
          channelIds,
          reservations: await listBlockingReservations(
            trx,
            { mediaCollectionId: id },
            now,
          ),
        };
      }
      await deleteEndedReservations(trx, { mediaCollectionId: id }, now);
      await trx.deleteFrom("media_collections").where("id", "=", id).execute();
      return { kind: "deleted" };
    });
  }

  /** Lists a collection's excluded items; undefined for an unknown collection. */
  async listExclusions(id: string): Promise<ExcludedItem[] | undefined> {
    return readExcludedItems(this.#db, id);
  }

  /**
   * Lists collection recommendations: by default those still undecided and
   * those already created; with `dismissed`, those dismissed or whose
   * accepted collection was deleted.
   */
  async listRecommendations(dismissed: boolean): Promise<Recommendation[]> {
    return readRecommendations(this.#db, dismissed);
  }

  /** Accepts a recommendation as an automatic or manual collection; see `acceptRecommendation`. */
  async acceptRecommendation(
    acceptance: RecommendationAcceptance,
  ): Promise<AcceptRecommendationResult> {
    return acceptRecommendation(
      this.#db,
      { id: this.#createId(), now: this.#now() },
      acceptance,
    );
  }

  /** Records or clears the owner's dismissal of a recommendation; see `decideRecommendation`. */
  async decideRecommendation(
    criterion: CollectionCriterion,
    decision: "dismissed" | undefined,
  ): Promise<void> {
    await decideRecommendation(this.#db, criterion, decision, this.#now());
  }

  /** Lists members in position order; undefined distinguishes an unknown collection from an empty one. */
  async listMembers(id: string): Promise<MediaCollectionMember[] | undefined> {
    return this.#db
      .transaction()
      .execute(async (trx) =>
        (await collectionExists(trx, id)) ? selectMembers(trx, id) : undefined,
      );
  }
}
