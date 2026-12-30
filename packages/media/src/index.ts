export {
  currentPathPlatform,
  mediaFolderKey,
  mediaPathSegments,
  normalizeMediaPath,
  pathsOf,
  type NormalizedMediaPath,
  type PathPlatform,
} from "./paths/media-path.js";
export { CLIP_TYPES, isClip, type ClipType } from "./clip-types/clip-type.js";
export {
  resolveClipType,
  resolveFolderClipType,
  type TypedFolder,
} from "./clip-types/resolve-clip-type.js";
export {
  suggestClipType,
  type ClipTypeEvidence,
} from "./clip-types/suggest-clip-type.js";
export { derivePathHints } from "./path-hints/derive-path-hints.js";
export type { PathHints } from "./path-hints/contracts.js";
export { seriesEpisode } from "./path-hints/series-episode.js";
export { discTrack } from "./path-hints/disc-track.js";
export {
  lookUpEpisodes,
  lookUpEpisodesInSeries,
  type EpisodeLookup,
} from "./metadata-matching/look-up-episodes.js";
export type { EpisodeHints } from "./metadata-matching/episode-placement.js";
export {
  lookUpMovie,
  lookUpMovieById,
  type MovieLookup,
} from "./metadata-matching/look-up-movie.js";
export { lookUpRuntimeMs } from "./metadata-matching/look-up-runtime.js";
export { fallbackTitle } from "./path-hints/fallback-title.js";
export {
  assertStillListed,
  discoverMediaFiles,
  SUPPORTED_MEDIA_EXTENSIONS,
  type DiscoverMediaFilesOptions,
  type DiscoveredMediaFile,
} from "./discovery/files/discover-media-files.js";
export { readEach } from "./drive-calls/read-each.js";
export { MediaDiscoveryError } from "./discovery/media-discovery-error.js";
export { listMediaFolders } from "./discovery/folders/list-media-folders.js";
export { BreakDetectionError } from "./break-detection/break-detection-error.js";
export { FfmpegStartError } from "./break-detection/ffmpeg-start-error.js";
export type {
  BreakCandidate,
  BreakDetectionFacts,
  BreakPoint,
  BreakPointEdit,
} from "./break-detection/contracts.js";
export {
  detectBreaks,
  type BreakDetection,
} from "./break-detection/detect-breaks.js";
export { detectSilences } from "./break-detection/sound/detect-silences.js";
export { BreakPreviewer } from "./break-detection/previews/break-previewer.js";
export { BREAK_RULES_VERSION } from "./break-detection/detection-thresholds.js";
export { editBreakPoints } from "./break-detection/trust/edit-break-points.js";
export { deriveBreakPoints } from "./break-detection/trust/derive-break-points.js";
export { dropLoneSilences } from "./break-detection/trust/drop-lone-silences.js";
export {
  hasEnoughChapterMarks,
  usableChapterMarks,
} from "./break-detection/trust/usable-chapter-marks.js";
export { hasChanged, isUnchanged } from "./probe/compare-file-stamps.js";
export { createMediaProber } from "./create-media-prober.js";
export type {
  ChapterMark,
  MediaProbeOptions,
  MediaProbeResult,
  MediaProber,
  SourceFacts,
  StoredDetection,
} from "./probe/contracts.js";
export { readChapters } from "./probe/ffprobe/read-chapters.js";
export { readFileState, type FileState } from "./probe/read-file-state.js";
export { MediaProbeError } from "./probe/media-probe-error.js";
export {
  KEY_REJECTED_FAILURE,
  TmdbClient,
  type TmdbKeyCheck,
  type TmdbLookupFailure,
} from "./tmdb/tmdb-client.js";
export type { TmdbTitleSummary } from "./tmdb/tmdb-title.js";
