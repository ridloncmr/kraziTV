import {
  normalizeMediaPath,
  type ClipType,
  type PathPlatform,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import type { SuggestionGroup, SuggestionSelection } from "../contracts.js";
import {
  replaceOwnClipTypes,
  rewriteClipTypes,
  type ClipTypeRewrite,
} from "../persistence/rewrite-clip-types.js";
import {
  saveFolderTypes,
  type FolderType,
} from "../persistence/typed-folders.js";
import {
  pathsOf,
  readSuggestions,
  suggestionGroupKeys,
  type CatalogedFile,
} from "./read-suggestions.js";

/** A selected group, holding only its selected files. */
interface SelectedGroup extends SuggestionGroup {
  /** Whether that is every file of the group. */
  isWhole: boolean;
}

/**
 * Finds the files the selections name among today's suggestions. One that is no
 * longer suggested, or now for another reason, is left out: the owner never saw
 * what kraziTV would say about it now.
 */
export function selectSuggestions(
  groups: ReadonlyMap<string, SuggestionGroup>,
  selections: readonly SuggestionSelection[],
  platform: PathPlatform,
): SelectedGroup[] {
  const keyOf = suggestionGroupKeys(platform);
  const selected = new Map<string, Set<string>>();
  for (const selection of selections) {
    const key = keyOf(selection);
    const group = groups.get(key);
    if (group === undefined) continue;
    const { mediaItemIds, exceptMediaItemIds } = selection;
    const listed = mediaItemIds && new Set(mediaItemIds);
    const excepted = new Set(exceptMediaItemIds);
    const ids = selected.get(key) ?? new Set();
    selected.set(key, ids);
    for (const { mediaItemId: id } of group.files) {
      if ((listed?.has(id) ?? true) && !excepted.has(id)) ids.add(id);
    }
  }
  return [...selected].flatMap(([key, ids]) => {
    const group = groups.get(key);
    if (group === undefined || ids.size === 0) return [];
    const files = group.files.filter((file) => ids.has(file.mediaItemId));
    return [{ ...group, files, isWhole: files.length === group.files.length }];
  });
}

/**
 * Gives every selected file its suggested type, and returns how many there were
 * and which became clips, since programming may pass those over.
 * A whole group suggested by its folder's name types the folder, so files added
 * later follow, but only when that retypes no file outside the selection, such
 * as a declined one. Every other file gets a type of its own. Runs in the
 * caller's transaction, which must hold write authority.
 */
export async function acceptSuggestions(
  trx: Kysely<DatabaseSchema>,
  selections: readonly SuggestionSelection[],
  platform: PathPlatform,
): Promise<Pick<ClipTypeRewrite, "clipChangedIds"> & { acceptedCount: number }> {
  const { groups, files } = await readSuggestions(trx, platform);
  const selected = selectSuggestions(groups, selections, platform);
  const accepted = new Set(
    selected.flatMap((group) => group.files.map((file) => file.mediaItemId)),
  );
  const typed = await readTypedFolderIds(trx);
  const reachesOthers = foldersReaching(
    files.filter((file) => file.clip_type === null && !accepted.has(file.id)),
    typed,
    platform,
  );

  const byId = new Map(files.map((file) => [file.id, file]));
  const folders: FolderType[] = [];
  const followers: string[] = [];
  const ownTyped = new Map<ClipType, string[]>();
  for (const { mediaRootId, clipType, ...group } of selected) {
    const folder = normalizeMediaPath(group.folder, platform);
    if (folder === undefined) continue;
    const id = folderId(mediaRootId, folder.pathKey);
    const typesFolder =
      group.evidence === "folder_name" &&
      group.isWhole &&
      !reachesOthers.has(id);
    if (typesFolder) folders.push({ mediaRootId, ...folder, clipType });
    const own = ownTyped.get(clipType) ?? [];
    ownTyped.set(clipType, own);
    for (const { mediaItemId } of group.files) {
      const file = byId.get(mediaItemId);
      const follows =
        typesFolder &&
        file !== undefined &&
        // A folder the owner typed in between would keep its files as they are.
        foldersDeciding(file, typed, platform).includes(id);
      (follows ? followers : own).push(mediaItemId);
    }
  }

  await saveFolderTypes(trx, folders);
  const rewrites = [await rewriteFollowers(trx, followers, folders, platform)];
  for (const [clipType, ids] of ownTyped) {
    if (ids.length === 0) continue;
    rewrites.push(await replaceOwnClipTypes(trx, ids, clipType, platform));
  }
  return {
    acceptedCount: accepted.size,
    clipChangedIds: rewrites.flatMap(({ clipChangedIds }) => clipChangedIds),
  };
}

// Resolves again the files that take a newly typed folder's type, and every
// removed one that might, which a scan can bring back.
async function rewriteFollowers(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  folders: readonly FolderType[],
  platform: PathPlatform,
): Promise<ClipTypeRewrite> {
  if (folders.length === 0) return { changedCount: 0, clipChangedIds: [] };
  const rootIds = [...new Set(folders.map((folder) => folder.mediaRootId))];
  return rewriteClipTypes(
    trx,
    (eb) =>
      eb.or([
        eb("media_items.id", "in", jsonIdList(mediaItemIds)),
        eb.and([
          eb("media_items.removed_at", "is not", null),
          eb("media_items.media_root_id", "in", jsonIdList(rootIds)),
        ]),
      ]),
    platform,
  );
}

type FileInFolders = Pick<
  CatalogedFile,
  "media_root_id" | "path_key" | "root_path_key"
>;

// Collects every folder whose type, if set now, would change what one of these
// files is, given that none has a type of its own.
function foldersReaching(
  files: readonly FileInFolders[],
  typed: ReadonlySet<string>,
  platform: PathPlatform,
): Set<string> {
  const reaching = new Set<string>();
  for (const file of files) {
    for (const id of foldersDeciding(file, typed, platform)) reaching.add(id);
  }
  return reaching;
}

// Lists the folders that decide, or would if typed, what a file without a type
// of its own is: its own folder and each above it, up to the closest one
// already typed, or else the media root.
function foldersDeciding(
  file: FileInFolders,
  typed: ReadonlySet<string>,
  platform: PathPlatform,
): string[] {
  const paths = pathsOf(platform);
  const deciding: string[] = [];
  let key = file.path_key;
  while (key !== file.root_path_key) {
    const parent = paths.dirname(key);
    if (parent === key) break;
    key = parent;
    const id = folderId(file.media_root_id, key);
    deciding.push(id);
    if (typed.has(id)) break;
  }
  return deciding;
}

// Reads which folders the owner typed, as `folderId` names them.
async function readTypedFolderIds(
  executor: Kysely<DatabaseSchema>,
): Promise<Set<string>> {
  const rows = await executor
    .selectFrom("media_folder_types")
    .select(["media_root_id", "path_key"])
    .execute();
  return new Set(rows.map((row) => folderId(row.media_root_id, row.path_key)));
}

// Media roots can nest, so the same folder in two of them is two folders.
function folderId(mediaRootId: string, pathKey: string): string {
  return `${mediaRootId}\u0000${pathKey}`;
}
