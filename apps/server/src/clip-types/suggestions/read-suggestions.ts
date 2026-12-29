import { createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  derivePathHints,
  mediaPathSegments,
  normalizeMediaPath,
  pathsOf,
  seriesEpisode,
  suggestClipType,
  type PathHints,
  type PathPlatform,
} from "@krazitv/media";
import { sql, type Kysely } from "kysely";

import { rememberedPathHints } from "../../path-hints/remembered-path-hints.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { SuggestionGroup, SuggestionGroupRef } from "../contracts.js";

const FILES_PER_READ = 2_000;

/** One file of the catalog as the suggestions and an acceptance read it. */
export type CatalogedFile = Awaited<
  ReturnType<typeof readCatalogedFiles>
>[number];

/**
 * Works out every suggestion from the catalog's files; nothing stores them.
 * Only a show without a type of its own is asked about, so a file the owner
 * typed, itself or by its folder as anything but a show, is never
 * second-guessed, and neither is one whose suggestion was declined. Groups are
 * keyed by `suggestionGroupKeys` and come shortest file first, as their files
 * do. The event loop gets a turn between chunks of files.
 */
export async function groupSuggestions(
  files: readonly CatalogedFile[],
  platform: PathPlatform,
): Promise<Map<string, SuggestionGroup>> {
  // Another type's episode number says nothing about the folder it is in.
  const shows = files.filter((file) => file.effective_clip_type === "show");
  const hintsOf = new Map<string, PathHints>();
  const series = new Set<string>();
  for (const chunk of parameterChunks(shows)) {
    await yieldToEventLoop();
    for (const file of chunk) {
      const hints = fileHints(file, platform);
      hintsOf.set(file.id, hints);
      const key = seriesKey(file, hints, platform);
      if (key !== undefined) series.add(key);
    }
  }

  const inShowFolder = showFolderCheck(series, platform);
  const keyOf = suggestionGroupKeys(platform);
  const groups = new Map<string, SuggestionGroup>();
  for (const chunk of parameterChunks(shows)) {
    await yieldToEventLoop();
    for (const file of chunk) {
      const hints = hintsOf.get(file.id);
      if (!isAskedAbout(file) || hints === undefined) continue;
      const suggestion = suggestClipType(
        {
          rootPath: file.root_path,
          path: file.path,
          hints,
          durationMs: file.duration_ms,
          extra: hints.extra || file.extra === 1,
          hasAcceptedMatch: file.match_state === "matched",
          inShowFolder: inShowFolder(file),
        },
        platform,
      );
      if (suggestion === undefined) continue;
      const { clipType, evidence, startsTicked } = suggestion;
      const ref = {
        mediaRootId: file.media_root_id,
        evidence: evidence.kind,
        folder:
          evidence.kind === "folder_name"
            ? evidence.folder
            : pathsOf(platform).dirname(file.path),
        startsTicked,
      };
      const key = keyOf(ref);
      const group = groups.get(key) ?? { ...ref, clipType, files: [] };
      groups.set(key, group);
      group.files.push({
        mediaItemId: file.id,
        title: file.title,
        path: file.path,
        durationMs: file.duration_ms,
      });
    }
  }
  return shortestFirst(groups);
}

/**
 * Names a group the same way for a suggestion and for a request about it, so
 * two spellings of one Windows folder are one group. Remembers each folder's
 * identity, since thousands of files share a few folders.
 */
export function suggestionGroupKeys(
  platform: PathPlatform,
): (ref: SuggestionGroupRef) => string {
  const folderKeys = new Map<string, string>();
  return ({ mediaRootId, evidence, folder, startsTicked }) => {
    const folderKey =
      folderKeys.get(folder) ??
      normalizeMediaPath(folder, platform)?.pathKey ??
      folder;
    folderKeys.set(folder, folderKey);
    return [mediaRootId, evidence, startsTicked, folderKey].join("\u0000");
  };
}

/**
 * Identifies which files are suggested, in which groups and order, so an answer
 * can prove which list its owner was looking at without naming every file. A
 * folder counts by its spelling as well as its key: a page names a group by the
 * spelling, so on Windows a respelled folder is a new group to whoever holds an
 * older page.
 */
export function suggestionsFingerprint(
  groups: ReadonlyMap<string, SuggestionGroup>,
): string {
  const hash = createHash("sha256");
  for (const [key, { folder, files }] of groups) {
    const ids = files.map((file) => file.mediaItemId);
    hash.update(JSON.stringify([key, folder, ids]));
  }
  return hash.digest("base64url");
}

/**
 * Reads every file not removed. Missing files are asked about too, since their
 * type matters as soon as they return. Pages by row ID, the order the table
 * stores them in, because one read of 20,000 files with their matches would
 * hold the event loop for most of its time. It must run in a transaction, or a
 * write between two pages would mix the catalog before it with the one after.
 */
export async function readCatalogedFiles(trx: Kysely<DatabaseSchema>) {
  const files: Awaited<ReturnType<typeof readFilePage>> = [];
  for (let after = 0; ;) {
    const page = await readFilePage(trx, after);
    for (const file of page) files.push(file);
    if (page.length < FILES_PER_READ) return files;
    after = page.at(-1)?.row_id ?? after;
    await yieldToEventLoop();
  }
}

// Reads the next page of files stored after a row ID.
function readFilePage(executor: Kysely<DatabaseSchema>, after: number) {
  return executor
    .selectFrom("media_items")
    .innerJoin("media_roots", "media_roots.id", "media_items.media_root_id")
    .leftJoin(
      "metadata_matches",
      "metadata_matches.media_item_id",
      "media_items.id",
    )
    .leftJoin(
      "metadata_corrections",
      "metadata_corrections.media_item_id",
      "media_items.id",
    )
    .leftJoin(
      "clip_type_suggestion_decisions",
      "clip_type_suggestion_decisions.media_item_id",
      "media_items.id",
    )
    .where(sql<number>`media_items.rowid`, ">", after)
    .where("media_items.removed_at", "is", null)
    .orderBy(sql`media_items.rowid`)
    .limit(FILES_PER_READ)
    .select([
      sql<number>`media_items.rowid`.as("row_id"),
      "media_items.id",
      "media_items.media_root_id",
      "media_items.path",
      "media_items.path_key",
      "media_items.title",
      "media_items.duration_ms",
      "media_items.clip_type",
      "media_items.effective_clip_type",
      "media_roots.path as root_path",
      "media_roots.path_key as root_path_key",
      "metadata_matches.state as match_state",
      "metadata_matches.extra",
      "metadata_corrections.season_number as corrected_season",
      "metadata_corrections.episode_number as corrected_episode",
      "clip_type_suggestion_decisions.declined_at",
    ])
    .execute();
}

// A type of its own, even show, is the owner's answer, and so is a decline.
function isAskedAbout(file: CatalogedFile): boolean {
  return file.clip_type === null && file.declined_at === null;
}

// What a file's path says, with a season or episode the owner corrected in
// place of the path's, as a correction wins everywhere else.
function fileHints(file: CatalogedFile, platform: PathPlatform): PathHints {
  const hints = rememberedPathHints(file.root_path, file.path, platform) ?? {
    extra: false,
    strength: "weak",
  };
  const { corrected_season: season, corrected_episode: episode } = file;
  if (season === null && episode === null) return hints;
  return {
    ...hints,
    ...(season === null ? {} : { season }),
    ...(episode === null ? {} : { episode: { first: episode, last: episode } }),
  };
}

// Identifies the series an episode's hints place it in, within its media root.
function seriesKey(
  file: CatalogedFile,
  hints: PathHints,
  platform: PathPlatform,
): string | undefined {
  const key = seriesEpisode(hints, platform)?.key;
  return key && `${file.media_root_id}\u0000${key}`;
}

// Answers whether a file's folder is, or is in, a show's own: one an episode
// takes its series from. It asks which series an episode put beside the file
// would join, so a folder of loose downloads, whose episodes name series of
// their own, is never taken for a show's. Each folder is worked out once.
function showFolderCheck(
  series: ReadonlySet<string>,
  platform: PathPlatform,
): (file: CatalogedFile) => boolean {
  const paths = pathsOf(platform);
  const known = new Map<string, boolean>();
  return (file) => {
    const folder = paths.dirname(file.path);
    const folderId = `${file.media_root_id}\u0000${folder}`;
    const answered = known.get(folderId);
    if (answered !== undefined) return answered;
    const beside = paths.join(folder, "s01e01.mkv");
    const hints = derivePathHints(
      mediaPathSegments(file.root_path, beside, platform) ?? [],
    );
    const key = seriesKey(file, hints, platform);
    const answer = key !== undefined && series.has(key);
    known.set(folderId, answer);
    return answer;
  };
}

// Sorts each group's files by length, then the groups by their shortest file.
// Paths settle ties, so pages never repeat or skip a file.
function shortestFirst(
  groups: ReadonlyMap<string, SuggestionGroup>,
): Map<string, SuggestionGroup> {
  for (const { files } of groups.values()) {
    files.sort(
      (a, b) =>
        compareLengths(a.durationMs, b.durationMs) ||
        compareText(a.path, b.path),
    );
  }
  return new Map(
    [...groups].sort(
      ([keyA, a], [keyB, b]) =>
        compareLengths(
          a.files[0]?.durationMs ?? null,
          b.files[0]?.durationMs ?? null,
        ) ||
        compareText(a.folder, b.folder) ||
        compareText(keyA, keyB),
    ),
  );
}

// Puts an unknown length last, where it is not taken for a short one.
function compareLengths(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  return b === null ? -1 : a - b;
}

// Plain code unit order: fast, and the same on every machine.
function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}
