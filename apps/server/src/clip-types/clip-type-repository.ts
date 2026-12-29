import {
  currentPathPlatform,
  resolveFolderClipType,
  type ClipType,
  type PathPlatform,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import type { MediaFolderRef } from "../media-items/contracts.js";
import { isBelowFolder } from "../media-items/persistence/item-conditions.js";
import { findMediaFolder } from "../media-items/persistence/media-folders.js";
import { findUnknownMediaItemIds } from "../media-items/persistence/media-item-repository.js";
import { replaceOwnClipTypes, rewriteClipTypes } from "./rewrite-clip-types.js";
import { readTypedFolders } from "./typed-folders.js";

/**
 * Stores what the owner says folders and files are for. Each write also
 * rewrites the effective type of every file it reaches, in one transaction, so
 * a crash leaves both as they were. A type never changes what a collection or
 * an assignment holds.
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
   * Sets a folder's type and returns how many cataloged files changed type. A
   * folder exists only while it holds a cataloged file, but a media root can be
   * typed before its first scan, which would otherwise look its files up.
   */
  setFolderType(
    ref: MediaFolderRef,
    clipType: ClipType,
  ): Promise<
    | { kind: "saved"; changedItemCount: number }
    | { kind: "root_not_found" }
    | { kind: "folder_not_found" }
  > {
    return runImmediateTransaction(this.#db, async (trx) => {
      const folder = await findMediaFolder(trx, ref, this.#platform);
      if (folder.kind !== "found") return folder;
      if (!folder.isRoot && !(await holdsCatalogedFile(trx, folder))) {
        return { kind: "folder_not_found" };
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
      const changedItemCount = await rewriteClipTypes(
        trx,
        (eb) => isBelowFolder(eb, folder),
        this.#platform,
      );
      return { kind: "saved", changedItemCount };
    });
  }

  /**
   * Sets the own type of every listed file, or clears it for null, and returns
   * how many files changed type. Writes nothing when any ID is unknown.
   */
  setOwnTypes(
    mediaItemIds: readonly string[],
    clipType: ClipType | null,
  ): Promise<
    | { kind: "saved"; changedItemCount: number }
    | { kind: "media_items_not_found"; mediaItemIds: string[] }
  > {
    return runImmediateTransaction(this.#db, async (trx) => {
      const unknown = await findUnknownMediaItemIds(trx, mediaItemIds);
      if (unknown.length > 0) {
        return { kind: "media_items_not_found", mediaItemIds: unknown };
      }
      const changedItemCount = await replaceOwnClipTypes(
        trx,
        mediaItemIds,
        clipType,
        this.#platform,
      );
      return { kind: "saved", changedItemCount };
    });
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
