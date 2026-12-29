import {
  currentPathPlatform,
  resolveFolderClipType,
  type ClipType,
  type PathPlatform,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { findChannelsPassingOver } from "../media-collections/persistence/passed-over-members.js";
import type { MediaFolderRef } from "../media-items/contracts.js";
import { isBelowFolder } from "../media-items/persistence/item-conditions.js";
import { findMediaFolder } from "../media-items/persistence/media-folders.js";
import { findUnknownMediaItemIds } from "../media-items/persistence/media-item-repository.js";
import type { ScheduleInputChange } from "../schedules/contracts.js";
import {
  replaceOwnClipTypes,
  rewriteClipTypes,
  type ClipTypeRewrite,
} from "./rewrite-clip-types.js";
import { readTypedFolders } from "./typed-folders.js";

type FolderTypeResult =
  | { kind: "saved"; changedItemCount: number }
  | { kind: "root_not_found" }
  | { kind: "folder_not_found" };

type OwnTypesResult =
  | { kind: "saved"; changedItemCount: number }
  | { kind: "media_items_not_found"; mediaItemIds: string[] };

/**
 * Stores what the owner says folders and files are for. Each write also
 * rewrites the effective type of every file it reaches. A type never changes
 * what a collection or an assignment holds, but programming passes over a clip
 * an automatic collection picked up, so a write is a schedule input change: it
 * commits with the schedules it affects, and a crash leaves all as they were.
 */
export class ClipTypeRepository {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #platform: PathPlatform;

  // The platform is injectable so tests cover Windows folder identity on any host.
  constructor(
    db: Kysely<DatabaseSchema>,
    platform: PathPlatform = currentPathPlatform(),
  ) {
    this.#db = db;
    this.#platform = platform;
  }

  /**
   * Builds the change that sets a folder's type; its value counts the cataloged
   * files that changed type. A folder exists only while it holds a cataloged
   * file, but a media root can be typed before its first scan, which would
   * otherwise look its files up.
   */
  folderTypeChange(
    ref: MediaFolderRef,
    clipType: ClipType,
  ): ScheduleInputChange<FolderTypeResult> {
    return async (trx, now) => {
      const folder = await findMediaFolder(trx, ref, this.#platform);
      if (folder.kind !== "found") {
        return { value: folder, affectedChannelIds: [] };
      }
      if (!folder.isRoot && !(await holdsCatalogedFile(trx, folder))) {
        return { value: { kind: "folder_not_found" }, affectedChannelIds: [] };
      }
      await trx
        .insertInto("media_folder_types")
        .values({
          media_root_id: folder.mediaRootId,
          path: folder.path,
          path_key: folder.pathKey,
          clip_type: clipType,
        })
        .onConflict((conflict) =>
          conflict
            .columns(["media_root_id", "path_key"])
            .doUpdateSet({ clip_type: clipType }),
        )
        .execute();
      const rewrite = await rewriteClipTypes(
        trx,
        (eb) => isBelowFolder(eb, folder),
        this.#platform,
      );
      return savedChange(trx, rewrite, now);
    };
  }

  /**
   * Builds the change that sets the own type of every listed file, or clears it
   * for null; its value counts the files that changed type. Writes nothing when
   * any ID is unknown.
   */
  ownTypesChange(
    mediaItemIds: readonly string[],
    clipType: ClipType | null,
  ): ScheduleInputChange<OwnTypesResult> {
    return async (trx, now) => {
      const unknown = await findUnknownMediaItemIds(trx, mediaItemIds);
      if (unknown.length > 0) {
        return {
          value: { kind: "media_items_not_found", mediaItemIds: unknown },
          affectedChannelIds: [],
        };
      }
      const rewrite = await replaceOwnClipTypes(
        trx,
        mediaItemIds,
        clipType,
        this.#platform,
      );
      return savedChange(trx, rewrite, now);
    };
  }

  /** Every cataloged media root's own type by its ID, for the root list. */
  async listRootTypes(): Promise<Map<string, ClipType>> {
    const typedFolders = await readTypedFolders(this.#db);
    const roots = await this.#db
      .selectFrom("media_roots")
      .select(["id", "path"])
      .where("removed_at", "is", null)
      .execute();
    return new Map(
      roots.map(({ id, path }) => [
        id,
        resolveFolderClipType(path, typedFolders.get(id) ?? [], this.#platform),
      ]),
    );
  }
}

// Reports a saved type write, naming the channels whose programming it changes.
async function savedChange(
  trx: Kysely<DatabaseSchema>,
  { changedCount, clipChangedIds }: ClipTypeRewrite,
  now: number,
) {
  return {
    value: { kind: "saved" as const, changedItemCount: changedCount },
    affectedChannelIds: await findChannelsPassingOver(trx, clipChangedIds, now),
  };
}

// True while a file not removed is at any level below the folder.
async function holdsCatalogedFile(
  trx: Kysely<DatabaseSchema>,
  folder: { mediaRootId: string; keyPrefix: string },
): Promise<boolean> {
  const file = await trx
    .selectFrom("media_items")
    .select("id")
    .where((eb) => isBelowFolder(eb, folder))
    .where("removed_at", "is", null)
    .limit(1)
    .executeTakeFirst();
  return file !== undefined;
}
