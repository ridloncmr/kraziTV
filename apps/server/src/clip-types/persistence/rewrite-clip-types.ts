import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  currentPathPlatform,
  isClip,
  type ClipType,
  type PathPlatform,
} from "@krazitv/media";
import {
  sql,
  type Expression,
  type ExpressionBuilder,
  type Kysely,
  type SqlBool,
} from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { clipTypeResolver, readTypedFolders } from "./typed-folders.js";

/** What a type write changed among cataloged files. */
export interface ClipTypeRewrite {
  /** How many now have another effective type. */
  changedCount: number;
  /** Those that became a clip or stopped being one, which programming may pass over. */
  clipChangedIds: string[];
}

/**
 * Gives each listed file `clipType` as its own type, or its folder's again
 * for null, and returns what that changed. Runs in the caller's transaction,
 * which must hold write authority.
 */
export async function replaceOwnClipTypes(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  clipType: ClipType | null,
  platform: PathPlatform = currentPathPlatform(),
): Promise<ClipTypeRewrite> {
  return rewriteClipTypes(
    trx,
    (eb) => eb("media_items.id", "in", jsonIdList(mediaItemIds)),
    platform,
    { ownType: clipType },
  );
}

/**
 * Resolves again the type of every file `isAffected` selects, after giving each
 * a new own type if `ownType` is set, and returns what that changed. Every type
 * write to cataloged files goes through here, except a scan's commit, which
 * types the files it writes. It must share
 * the transaction that changed a folder's type, so a stored type never
 * disagrees with what it came from. A removed file is kept right too, since a
 * scan can bring it back.
 *
 * The event loop gets a turn before each chunk of files, so streams keep
 * writing while a folder of thousands is typed. Every other database read,
 * playout's included, still waits for the whole transaction, because the
 * server has one connection, so the total time matters too. Files are taken in
 * the order the table stores them, because writing 20,000 in random order
 * fills the write-ahead log with repeated pages, which makes the commit itself
 * slow.
 */
export async function rewriteClipTypes(
  trx: Kysely<DatabaseSchema>,
  isAffected: (
    eb: ExpressionBuilder<DatabaseSchema, "media_items">,
  ) => Expression<SqlBool>,
  platform: PathPlatform,
  { ownType }: { ownType?: ClipType | null } = {},
): Promise<ClipTypeRewrite> {
  const clipTypeOf = clipTypeResolver(await readTypedFolders(trx), platform);
  const affected = await trx
    .selectFrom("media_items")
    .select("id")
    .where(isAffected)
    .orderBy(sql`media_items.rowid`)
    .execute();

  let changedCount = 0;
  const clipChangedIds: string[] = [];
  for (const chunk of parameterChunks(affected.map(({ id }) => id))) {
    await yieldToEventLoop();
    const files = await trx
      .selectFrom("media_items")
      .select([
        "id",
        "media_root_id",
        "path",
        "clip_type",
        "effective_clip_type",
        "removed_at",
      ])
      .where("id", "in", jsonIdList(chunk))
      .execute();
    const changedIds = new Map<ClipType, string[]>();
    for (const file of files) {
      const own = ownType === undefined ? file.clip_type : ownType;
      const effective = clipTypeOf(file.media_root_id, file.path, own);
      const isRetyped = effective !== file.effective_clip_type;
      if (isRetyped && file.removed_at === null) {
        changedCount += 1;
        if (isClip(effective) !== isClip(file.effective_clip_type)) {
          clipChangedIds.push(file.id);
        }
      }
      if (!isRetyped && own === file.clip_type) continue;
      const ids = changedIds.get(effective) ?? [];
      ids.push(file.id);
      changedIds.set(effective, ids);
    }
    for (const [effective, ids] of changedIds) {
      await trx
        .updateTable("media_items")
        .set({
          effective_clip_type: effective,
          ...(ownType === undefined ? {} : { clip_type: ownType }),
        })
        .where("id", "in", jsonIdList(ids))
        .execute();
    }
  }
  return { changedCount, clipChangedIds };
}
