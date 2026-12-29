// Wire shapes of media roots and items and of catalog removals; internal database fields stay server-side.
import type { ScanStatus } from "./scan.js";
export interface MediaRoot {
  id: string;
  path: string;
  enabled: boolean;
  lastScannedAt: string | null;
  /**
   * The root's running or latest scan job since the server started, if any.
   * Only `GET /media-roots` carries it; POST and PATCH responses do not.
   */
  scan: ScanStatus | null;
  /** What a file directly in the root is for, unless it has its own type; only `GET /media-roots` carries it. */
  clipType: ClipType;
  /** The root's match counts; only `GET /media-roots` carries them. */
  matchCounts: RootMatchCounts;
  /**
   * What waits on the root for a scan: what the last look found, or none after
   * a completed scan. Null when neither has answered since the server started
   * or the look was turned off. Only `GET /media-roots` carries it.
   */
  newFiles: {
    newCount: number;
    changedCount: number;
    lookedAt: string;
  } | null;
}
/**
 * One root's cataloged items, extras included, and how many are shows, the
 * only items ever matched. Of those, how many are matched, need the owner's
 * choice, were never looked up, or failed a lookup.
 * `notLookedUp` and `failedLookups` together are what the root's
 * outstanding lookup retry looks up.
 */
interface RootMatchCounts {
  items: number;
  shows: number;
  matched: number;
  needsChoice: number;
  notLookedUp: number;
  failedLookups: number;
}
/** A `GET /media-items` filter parameter, repeated once per value it keeps. */
export type MediaFilterKey =
  | "matchState"
  | "contentType"
  | "clipType"
  | "detail"
  | "collection"
  | "status"
  | "mediaRootId"
  | "seriesTmdbId"
  | "franchiseTmdbId"
  | "genre"
  | "tagId"
  | "pictureSize"
  | "shape"
  | "fieldOrder"
  | "decade"
  | "breaks";
/**
 * What the list keeps: an item matching any value of each listed key, and
 * every key at once. An absent or empty key keeps every item.
 */
export type MediaFilter = Partial<Record<MediaFilterKey, readonly string[]>>;
/** `GET /media-items/decades`: one release decade the catalog holds items from, by its first year. */
export interface CatalogDecade {
  decade: number;
  itemCount: number;
}
/** One level of server folders offered when picking a media root. */
export interface FolderListing {
  /** The listed folder, or null for the server's top level (drives or `/`). */
  path: string | null;
  /** Where Up goes; null means the top level. */
  parent: string | null;
  folders: { name: string; path: string }[];
}
/** What a file is for. `show` covers episodes and movies, and any file nobody has typed. */
export type ClipType =
  | "show"
  | "commercial"
  | "filler"
  | "promo"
  | "bumper"
  | "station_id"
  | "infomercial";
export interface MediaItem {
  id: string;
  title: string;
  path: string;
  status: "available" | "missing" | "probe_failed";
  durationMs: number | null;
  probeError: string | null;
  /** Whether the file has a sound track; null until a scan has looked. */
  hasAudio: boolean | null;
  /** Whether the file has a picture, cover art aside; null until a scan has looked. */
  hasVideo: boolean | null;
  /** Null until a scan has recorded the file's picture and sound facts. */
  sourceFacts: SourceFacts | null;
  /** Null when the owner has hinted nothing about the file. */
  sourceHints: SourceHints | null;
  /** The file's own type, else its closest typed folder's. */
  clipType: ClipType;
  metadata: ContentMetadata;
}
/**
 * The owner's values for facts a scan cannot read reliably, which win over it
 * until cleared. Null, or false for `playSafe`, is no hint.
 */
export interface SourceHints {
  interlaced: boolean | null;
  /** The picture's real shape inside baked-in black bars. */
  shape: "4:3" | "16:9" | null;
  /** Airs the file in the channel's fixed frame, ignoring the other hints. */
  playSafe: boolean;
}
/** The files one batch save of hints reaches. */
export type SourceHintTarget =
  | { kind: "series"; tmdbId: number }
  | { kind: "collection"; mediaCollectionId: string };
/** The groups one item's hints can also be applied to, with how many files each reaches. */
export interface SourceHintTargets {
  /** Null unless the item is an episode matched to a series. */
  series: { tmdbId: number; name: string; itemCount: number } | null;
  collections: { id: string; name: string; itemCount: number }[];
}
/**
 * What the last readable scan learned about a file's picture and sound. A
 * block is null when the file has no such stream or it could not be described;
 * the item's `hasVideo` and `hasAudio` tell the two apart.
 */
export interface SourceFacts {
  video: VideoFacts | null;
  audio: AudioFacts | null;
}
export interface VideoFacts {
  /** ffprobe's codec name, such as `h264`; never shown as it is. */
  codec: string;
  /** Stored frame size, before the sample aspect ratio is applied. */
  width: number;
  height: number;
  sampleAspectRatio: Ratio | null;
  /** ffprobe's pixel format, such as `yuv420p10le`. */
  pixelFormat: string;
  fieldOrder: "progressive" | "interlaced" | null;
  /** `detected` when the scan looked at the picture because the file did not say. */
  fieldOrderSource: "header" | "detected" | null;
  frameRate: Ratio | null;
}
export interface AudioFacts {
  /** ffprobe's codec name, such as `ac3`; never shown as it is. */
  codec: string;
  channels: number;
  /** Hertz. */
  sampleRate: number;
  /** ffprobe's layout name, such as `5.1(side)`. */
  channelLayout: string | null;
}
/** Two positive integers, kept apart so 24000/1001 stays exact. */
export interface Ratio {
  num: number;
  den: number;
}
/** An item's effective content metadata, as the server decided it; unknown facts are null. */
export interface ContentMetadata {
  matchState:
    | "not_looked_up"
    | "unmatched"
    | "ambiguous"
    | "matched"
    | "rejected"
    | "extra";
  lookupError: string | null;
  /** Which way the last lookup failed; null without a failure and for failures stored before migration 035. */
  lookupErrorKind:
    "key_rejected" | "unreachable" | "http" | "unreadable" | null;
  /** The file's duration changed since it was matched; the match stays. */
  fileChanged: boolean;
  title: string | null;
  seriesName: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  lastEpisodeNumber: number | null;
  releaseDate: string | null;
  /** True for an episode matched to a series whose TMDB season does not list it; its numbers are the file's own. */
  episodeUnlisted: boolean;
  genres: string[];
  franchiseName: string | null;
  description: string | null;
  /** TMDB's image path, loaded straight from TMDB's image server. */
  posterPath: string | null;
  /** When the TMDB facts were fetched; null when the item has none. */
  refreshedAt: string | null;
  /** Why the last background refresh failed; the match stays. */
  refreshError: string | null;
  /** Which way the last background refresh failed; null without a failure and for failures stored before migration 037. */
  refreshErrorKind: ContentMetadata["lookupErrorKind"];
  /** True once TMDB facts went six months unrefreshed and were dropped. */
  tmdbDataExpired: boolean;
  /** The owner's tags and themes; TMDB never sets them. */
  tags: string[];
  /** Fields showing the owner's correction, which TMDB never changes. */
  correctedFields: CorrectableField[];
}
/** A content fact the owner can correct over what TMDB says. */
export type CorrectableField =
  "title" | "seriesName" | "seasonNumber" | "episodeNumber" | "releaseYear";
export interface MediaItemPage {
  items: MediaItem[];
  total: number;
}
/** A media root, or a folder in it, named by its full path on the server. */
export interface MediaFolderRef {
  mediaRootId: string;
  path: string;
}
/** A folder holding cataloged files, with how many at every level below it. */
export interface CatalogFolder {
  name: string;
  path: string;
  itemCount: number;
  /** What a file directly in the folder is for, unless it has its own type. */
  clipType: ClipType;
}
/**
 * `GET /media-items/folder`: one page of what is directly in a folder, its
 * folders before its files, with one total over both.
 */
export interface MediaFolderPage extends MediaItemPage {
  folders: CatalogFolder[];
}
/** What setting a folder's or files' type did: how many files now have another type. */
export interface ClipTypeChange {
  changedItemCount: number;
}
/** What a catalog removal takes out: one root with its items, or listed items. */
export type CatalogRemovalTarget =
  { mediaRootId: string } | { mediaItemIds: string[] };
/** What a removal would do, as `POST /catalog-removals/preview` reports it. */
export interface CatalogRemovalImpact {
  itemCount: number;
  airing: {
    channelId: string;
    channelNumber: string;
    mediaItemId: string;
    title: string;
    endsAt: string;
  }[];
  channelsLeftUnschedulable: { channelId: string; channelNumber: string }[];
  affectedChannelIds: string[];
}
/** What a committed removal did, as `POST /catalog-removals` reports it. */
export interface CatalogRemoval {
  removedItemCount: number;
  finishing: { channelId: string; endsAt: string }[];
  interruptedChannelIds: string[];
  stopFailedChannelIds: string[];
  affectedChannelIds: string[];
}
