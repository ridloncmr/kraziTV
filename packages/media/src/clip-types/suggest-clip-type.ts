import { posix, win32 } from "node:path";

import type { PathHints } from "../path-hints/contracts.js";
import { mediaPathSegments, type PathPlatform } from "../paths/media-path.js";
import type { ClipType } from "./clip-type.js";
import { clipTypeOfFolderName } from "./type-folder-names.js";

/** The longest file taken for a commercial by its length alone. */
const LONGEST_COMMERCIAL_MS = 3 * 60_000;

// A number that could be an episode's in a name path hints read none from:
// `E01`, `Part 1`, or a bare one that leads the name or follows a dash, as in
// `01 - Pilot` and `[Group] Show - 01`. Three digits at most, so a year is none.
const POSSIBLE_EPISODE_NUMBER =
  /(?:^(?:\[[^\]]*\][\s._-]*)*|[\s._][-–][\s._]*|(?<![\p{L}\p{N}])(?:e|(?:ep|episode|part|pt)[\s._-]*))\d{1,3}[a-d]?(?![\p{L}\p{N}])/iu;

/** What the catalog knows about a file that hints at what it is for. */
interface SuggestibleFile {
  /** The file's media root, normalized as `path` is. */
  rootPath: string;
  path: string;
  hints: PathHints;
  /** Null when unknown, which is never taken for short. */
  durationMs: number | null;
  /**
   * An extra by its folder, or a disc track the owner skipped, which path
   * hints alone cannot tell.
   */
  extra: boolean;
  hasAcceptedMatch: boolean;
  /**
   * Whether the catalog's other files show that this one sits in a show's own
   * folder. Its path alone cannot: loose beside the season folders, it reads
   * as a movie.
   */
  inShowFolder: boolean;
}

/** Why a type was suggested, for the owner to judge it by. */
export type ClipTypeEvidence =
  /** `folder` is the path of the closest folder named for the type. */
  | { kind: "folder_name"; folder: string }
  | { kind: "extra" }
  | { kind: "short" }
  | { kind: "season_zero" }
  | { kind: "no_episode_number" };

/** A type the owner may accept for a file; never applied by itself. */
interface ClipTypeSuggestion {
  clipType: ClipType;
  evidence: ClipTypeEvidence;
  /** False where the file may well be a real episode, so the owner opts in. */
  startsTicked: boolean;
}

/**
 * Says what a file probably is, or undefined when nothing suggests it is
 * anything but a show. The strongest evidence wins: a folder's name, then
 * being an extra, then length, then its place in a series. Whether to ask the
 * owner about the file at all is the caller's decision.
 */
export function suggestClipType(
  file: SuggestibleFile,
  platform: PathPlatform,
): ClipTypeSuggestion | undefined {
  const named = closestTypeFolder(file.rootPath, file.path, platform);
  if (named !== undefined) {
    return {
      clipType: named.clipType,
      evidence: { kind: "folder_name", folder: named.folder },
      startsTicked: true,
    };
  }
  if (file.extra) {
    return {
      clipType: "filler",
      evidence: { kind: "extra" },
      startsTicked: true,
    };
  }

  const unnumbered = unnumberedEvidence(file);
  if (isShortAndUnidentified(file, platform)) {
    return {
      clipType: "commercial",
      evidence: { kind: "short" },
      startsTicked: unnumbered === undefined,
    };
  }
  return (
    unnumbered && {
      clipType: "filler",
      evidence: unnumbered,
      startsTicked: false,
    }
  );
}

// The path rules of the platform the file's path was written on.
function pathsOf(platform: PathPlatform) {
  return platform === "win32" ? win32 : posix;
}

// Walks up from the file to its media root, whose own name counts because the
// owner can type a root too. Folders above the root are not kraziTV's to read.
function closestTypeFolder(
  rootPath: string,
  path: string,
  platform: PathPlatform,
): { clipType: ClipType; folder: string } | undefined {
  const paths = pathsOf(platform);
  const segments = mediaPathSegments(rootPath, path, platform) ?? [];
  let folder = path;
  for (let level = 0; level < segments.length; level += 1) {
    folder = paths.dirname(folder);
    const clipType = clipTypeOfFolderName(paths.basename(folder));
    if (clipType !== undefined) return { clipType, folder };
  }
  return undefined;
}

// Length alone would call every short cartoon an ad, so an episode number or an
// accepted match, either of which says the file is a program, rules it out. So
// does a name that could hold an episode number, though an ad can be numbered
// too: missing an ad costs less than taking a show's episodes off the air.
function isShortAndUnidentified(
  file: SuggestibleFile,
  platform: PathPlatform,
): boolean {
  return (
    file.durationMs !== null &&
    file.durationMs <= LONGEST_COMMERCIAL_MS &&
    file.hints.episode === undefined &&
    !file.hasAcceptedMatch &&
    !POSSIBLE_EPISODE_NUMBER.test(pathsOf(platform).parse(file.path).name)
  );
}

// Finds a series' file that is none of its regular episodes. Only episodic
// files have a season or series hint, so the caller says when a file without
// one still sits in a show's folder. A disc track never has an episode number
// in its name, so an accepted match stands in for one once the owner maps it.
function unnumberedEvidence({
  hints,
  hasAcceptedMatch,
  inShowFolder,
}: SuggestibleFile): ClipTypeEvidence | undefined {
  if (hints.season === 0) return { kind: "season_zero" };
  const inSeries =
    inShowFolder || hints.season !== undefined || hints.series !== undefined;
  return inSeries && hints.episode === undefined && !hasAcceptedMatch
    ? { kind: "no_episode_number" }
    : undefined;
}
