export {
  currentPathPlatform,
  mediaFolderKey,
  mediaPathSegments,
  normalizeMediaPath,
  type NormalizedMediaPath,
  type PathPlatform,
} from "./paths/media-path.js";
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
export { createMediaProber } from "./create-media-prober.js";
export type {
  ChapterMark,
  MediaProbeOptions,
  MediaProbeResult,
  MediaProber,
  SourceFacts,
  StoredDetection,
} from "./probe/contracts.js";
export { readFileState, type FileState } from "./probe/read-file-state.js";
export { MediaProbeError } from "./probe/media-probe-error.js";
export {
  KEY_REJECTED_FAILURE,
  TmdbClient,
  type TmdbKeyCheck,
  type TmdbLookupFailure,
} from "./tmdb/tmdb-client.js";
export type { TmdbTitleSummary } from "./tmdb/tmdb-title.js";
