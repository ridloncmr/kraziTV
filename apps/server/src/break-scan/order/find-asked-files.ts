import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { currentPathPlatform } from "@krazitv/media";
import type { Expression, ExpressionBuilder, Kysely, SqlBool } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import {
  collectionExists,
  selectMemberIds,
} from "../../media-collections/persistence/collection-rows.js";
import {
  isBelowFolder,
  isShow,
} from "../../media-items/persistence/item-conditions.js";
import { CHAPTERS_VERSION } from "../../media-items/persistence/media-chapters.js";
import { findMediaFolder } from "../../media-items/persistence/media-folders.js";
import { findUnknownMediaItemIds } from "../../media-items/persistence/media-item-repository.js";
import type { AskedFiles, AskedFilesRefusal } from "../contracts.js";
import { summarizeBreaksWithin } from "../persistence/read-item-breaks.js";

/**
 * Lists every file the owner named, whether or not it needs a check, or says
 * what does not exist. Reads only IDs, since it may be the whole library, and
 * yields between the statements that thousands of picked files take.
 */
export async function findAskedFiles(
  db: Kysely<DatabaseSchema>,
  files: AskedFiles,
): Promise<string[] | AskedFilesRefusal> {
  switch (files.kind) {
    case "items": {
      const { mediaItemIds } = files;
      const unknown: string[] = [];
      for (const chunk of parameterChunks(mediaItemIds)) {
        await yieldToEventLoop();
        unknown.push(...(await findUnknownMediaItemIds(db, chunk)));
      }
      return unknown.length === 0
        ? [...mediaItemIds]
        : { kind: "unknown_media_items", mediaItemIds: unknown };
    }
    case "media_root": {
      const { mediaRootId } = files;
      const root = await db
        .selectFrom("media_roots")
        .select("id")
        .where("id", "=", mediaRootId)
        .where("removed_at", "is", null)
        .executeTakeFirst();
      return root === undefined
        ? { kind: "media_root_not_found", mediaRootId }
        : findCatalogedIds(db, (eb) =>
            eb("media_items.media_root_id", "=", mediaRootId),
          );
    }
    case "folder": {
      const { folderRootId: mediaRootId, folderPath: path } = files;
      const folder = await findMediaFolder(
        db,
        { mediaRootId, path },
        currentPathPlatform(),
      );
      if (folder.kind === "root_not_found") {
        return { kind: "media_root_not_found", mediaRootId };
      }
      const ids =
        folder.kind === "found"
          ? await findCatalogedIds(db, (eb) => isBelowFolder(eb, folder))
          : [];
      // A folder is known only by its files, so one without any does not exist.
      return ids.length === 0
        ? { kind: "folder_not_found", mediaRootId, path }
        : ids;
    }
    case "collection": {
      const { mediaCollectionId } = files;
      return (await collectionExists(db, mediaCollectionId))
        ? selectMemberIds(db, mediaCollectionId)
        : { kind: "collection_not_found", mediaCollectionId };
    }
    case "library":
      return findCatalogedIds(db);
  }
}

/** Reads the ID of every cataloged file, or of those a condition keeps. */
async function findCatalogedIds(
  db: Kysely<DatabaseSchema>,
  isNamed: (
    eb: ExpressionBuilder<DatabaseSchema, "media_items">,
  ) => Expression<SqlBool> = (eb) => eb.lit(true),
): Promise<string[]> {
  const rows = await db
    .selectFrom("media_items")
    .select("id")
    .where("removed_at", "is", null)
    .where(isNamed)
    .execute();
  return rows.map(({ id }) => id);
}

/** What asking for some of the files the owner named comes to. */
interface ChosenAskedFiles {
  /** Asked for whether or not files whose own marks are enough are included. */
  needed: string[];
  /** Asked for only if those are included. */
  usingMarks: string[];
  /** How many of `needed` have chapters nobody has read, so may turn out to use them. */
  unreadCount: number;
}

/**
 * Decides which of the files named to ask for, in the caller's transaction, so
 * that no check ends between this and storing the requests. A file the last scan
 * could not read is left out, as is a clip or an infomercial, however it was
 * named. Any other file picked by itself is asked for; of a media root, a
 * folder, a collection or the library, those a check of their current
 * version has succeeded on are left out, even if a later one failed. A disabled
 * media root's files are asked for too, as the owner named them.
 */
export async function chooseAskedFiles(
  trx: Kysely<DatabaseSchema>,
  kind: AskedFiles["kind"],
  mediaItemIds: readonly string[],
): Promise<ChosenAskedFiles> {
  const rows = await trx
    .selectFrom("media_items")
    .select(["id", "chapters_version"])
    .where("id", "in", jsonIdList(mediaItemIds))
    .where("status", "=", "available")
    .where("removed_at", "is", null)
    .where(isShow)
    .execute();
  const breaks = await summarizeBreaksWithin(
    trx,
    rows.map(({ id }) => id),
  );
  const isPicked = kind === "items";
  const unchecked = rows.filter(
    ({ id }) => isPicked || breaks.get(id)?.isChecked === false,
  );
  const usesMarks = ({ id }: { id: string }) =>
    !isPicked && breaks.get(id)?.usesChapterMarks === true;
  const needed = unchecked.filter((row) => !usesMarks(row));
  return {
    needed: needed.map(({ id }) => id),
    usingMarks: unchecked.filter(usesMarks).map(({ id }) => id),
    unreadCount: needed.filter(
      (row) => row.chapters_version !== CHAPTERS_VERSION,
    ).length,
  };
}
