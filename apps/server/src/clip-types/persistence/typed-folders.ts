import { posix, win32 } from "node:path";

import {
  currentPathPlatform,
  resolveFolderClipType,
  type ClipType,
  type PathPlatform,
  type TypedFolder,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";

/**
 * Reads the folders the owner typed, grouped by media root, as the clip type
 * resolver takes them. A root with none is absent.
 */
export async function readTypedFolders(
  executor: Kysely<DatabaseSchema>,
): Promise<Map<string, TypedFolder[]>> {
  const rows = await executor
    .selectFrom("media_folder_types")
    .select(["media_root_id", "path", "clip_type"])
    .execute();
  return new Map(
    [...Map.groupBy(rows, (row) => row.media_root_id)].map(([id, folders]) => [
      id,
      folders.map(({ path, clip_type }) => ({ path, clipType: clip_type })),
    ]),
  );
}

/** A type to store for one folder of a media root, or for the root itself. */
export interface FolderType {
  mediaRootId: string;
  path: string;
  pathKey: string;
  clipType: ClipType;
}

/**
 * Stores each folder's type in place of any it had. The caller resolves the
 * files below again in the same transaction, through `rewriteClipTypes`.
 */
export async function saveFolderTypes(
  trx: Kysely<DatabaseSchema>,
  folders: readonly FolderType[],
): Promise<void> {
  for (const chunk of parameterChunks(folders)) {
    await trx
      .insertInto("media_folder_types")
      .values(
        chunk.map(({ mediaRootId, path, pathKey, clipType }) => ({
          media_root_id: mediaRootId,
          path,
          path_key: pathKey,
          clip_type: clipType,
        })),
      )
      .onConflict((conflict) =>
        conflict
          .columns(["media_root_id", "path_key"])
          .doUpdateSet((eb) => ({ clip_type: eb.ref("excluded.clip_type") })),
      )
      .execute();
  }
}

/**
 * Answers a file's effective type: its own, else what its folders give it,
 * resolving each parent folder once. Every file in a folder shares that answer,
 * and resolving it reads every typed folder of the root, which is slow to
 * repeat for thousands of files. Kept per root, because roots can nest and each
 * has its own typed folders.
 */
export function clipTypeResolver(
  typedFolders: ReadonlyMap<string, readonly TypedFolder[]>,
  platform: PathPlatform,
): (
  mediaRootId: string,
  filePath: string,
  ownType: ClipType | null,
) => ClipType {
  const paths = platform === "win32" ? win32 : posix;
  const known = new Map<string, Map<string, ClipType>>();
  return (mediaRootId, filePath, ownType) => {
    if (ownType !== null) return ownType;
    const ofRoot = known.get(mediaRootId) ?? new Map<string, ClipType>();
    known.set(mediaRootId, ofRoot);
    const folder = paths.dirname(filePath);
    const clipType =
      ofRoot.get(folder) ??
      resolveFolderClipType(
        folder,
        typedFolders.get(mediaRootId) ?? [],
        platform,
      );
    ofRoot.set(folder, clipType);
    return clipType;
  };
}

/**
 * Reads what types a root's files as things stand, and answers for any file
 * below it, cataloged or not, so a scan knows a new file's type before it
 * writes the row. With many typed folders an answer can be slow, so ask for
 * thousands in chunks that let the event loop run.
 */
export async function readScannedClipTypes(
  executor: Kysely<DatabaseSchema>,
  mediaRootId: string,
): Promise<(file: { path: string; pathKey: string }) => ClipType> {
  const clipTypeOf = clipTypeResolver(
    await readTypedFolders(executor),
    currentPathPlatform(),
  );
  const ownTyped = await executor
    .selectFrom("media_items")
    .select(["path_key", "clip_type"])
    .where("media_root_id", "=", mediaRootId)
    .where("clip_type", "is not", null)
    .execute();
  const ownTypes = new Map(
    ownTyped.map((file) => [file.path_key, file.clip_type]),
  );
  return ({ path, pathKey }) =>
    clipTypeOf(mediaRootId, path, ownTypes.get(pathKey) ?? null);
}
