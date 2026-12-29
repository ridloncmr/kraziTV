import {
  normalizeMediaPath,
  pathsOf,
  type ClipType,
  type PathPlatform,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import type {
  ClipTypeRewrite,
  FolderType,
  SuggestionAnswer,
  SuggestionGroup,
} from "../contracts.js";
import {
  replaceOwnClipTypes,
  rewriteClipTypes,
} from "../persistence/rewrite-clip-types.js";
import { saveFolderTypes } from "../persistence/typed-folders.js";
import {
  groupSuggestions,
  readCatalogedFiles,
  suggestionGroupKeys,
  suggestionsFingerprint,
  type CatalogedFile,
} from "./read-suggestions.js";

/** A selected group, holding only its selected files. */
interface SelectedGroup extends SuggestionGroup {
  /**
   * Whether the owner answered for the group itself. Listing files, or leaving
   * any out, answers for files only, even when they are all the group has now.
   */
  isWhole: boolean;
}

/**
 * Finds the files an answer names among today's suggestions. One that is no
 * longer suggested, or now for another reason, is left out: the owner never saw
 * what kraziTV would say about it now. For the same reason a group not named
 * file by file is left out once the list has changed, since it may hold files
 * the owner never saw.
 */
export function selectSuggestions(
  groups: ReadonlyMap<string, SuggestionGroup>,
  { fingerprint, selections }: SuggestionAnswer,
  platform: PathPlatform,
): SelectedGroup[] {
  const isUnchanged = fingerprint === suggestionsFingerprint(groups);
  const keyOf = suggestionGroupKeys(platform);
  const selected = new Map<string, { ids: Set<string>; isWhole: boolean }>();
  for (const selection of selections) {
    const key = keyOf(selection);
    const group = groups.get(key);
    const { mediaItemIds, exceptMediaItemIds } = selection;
    if (group === undefined || (!isUnchanged && !mediaItemIds)) continue;
    const listed = mediaItemIds && new Set(mediaItemIds);
    const excepted = new Set(exceptMediaItemIds);
    const entry = selected.get(key) ?? { ids: new Set(), isWhole: false };
    selected.set(key, entry);
    entry.isWhole ||= listed === undefined && excepted.size === 0;
    for (const { mediaItemId: id } of group.files) {
      if ((listed?.has(id) ?? true) && !excepted.has(id)) entry.ids.add(id);
    }
  }
  return [...selected].flatMap(([key, { ids, isWhole }]) => {
    const group = groups.get(key);
    if (group === undefined || ids.size === 0) return [];
    const files = group.files.filter((file) => ids.has(file.mediaItemId));
    return [{ ...group, files, isWhole }];
  });
}

/**
 * Gives every selected file its suggested type, and returns how many there were
 * and which became clips, since programming may pass those over.
 * A whole group suggested by its folder's name types the folder, so files added
 * later follow, but only when an accepted file then does, when the owner gave
 * the folder no type, and when it retypes no file outside the selection, such
 * as a declined one. Every other file gets a type of its own. Runs in the
 * caller's transaction, which must hold write authority.
 */
export async function acceptSuggestions(
  trx: Kysely<DatabaseSchema>,
  answer: SuggestionAnswer,
  platform: PathPlatform,
): Promise<
  Pick<ClipTypeRewrite, "clipChangedIds"> & { acceptedCount: number }
> {
  const files = await readCatalogedFiles(trx);
  const groups = await groupSuggestions(files, platform);
  const selected = selectSuggestions(groups, answer, platform);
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
    const mayTypeFolder =
      group.evidence === "folder_name" &&
      group.isWhole &&
      !typed.has(id) &&
      !reachesOthers.has(id);
    const followersBefore = followers.length;
    const own = ownTyped.get(clipType) ?? [];
    ownTyped.set(clipType, own);
    for (const { mediaItemId } of group.files) {
      const file = byId.get(mediaItemId);
      const follows =
        mayTypeFolder &&
        file !== undefined &&
        // A folder the owner typed in between would keep its files as they are.
        foldersDeciding(file, typed, platform).includes(id);
      (follows ? followers : own).push(mediaItemId);
    }
    // With no follower, typing it would only undo what a folder above gives.
    if (followers.length > followersBefore) {
      folders.push({ mediaRootId, ...folder, clipType });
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
