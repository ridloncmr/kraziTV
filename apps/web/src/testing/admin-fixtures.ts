import type { BroadcastState } from "../http/contracts/broadcast.js";
import type {
  BroadcastProfile,
  Channel,
  ChannelState,
  GuideProgram,
} from "../http/contracts/channels.js";
import type { MediaCollectionSummary } from "../http/contracts/collections.js";
import type {
  ContentMetadata,
  MediaItem,
  SourceFacts,
} from "../http/contracts/media.js";
import type { VideoEncoderReport } from "../http/contracts/video-encoder.js";
import type {
  MatchCandidates,
  CandidateSearch,
  TrackFolder,
  TrackProposal,
} from "../http/contracts/metadata.js";
import type {
  PlaybackMode,
  ProgrammingRule,
  SourceAssignment,
} from "../http/contracts/programming.js";

/** A media item's metadata before any lookup: every fact unknown. */
export const noMetadata: ContentMetadata = {
  matchState: "not_looked_up",
  lookupError: null,
  lookupErrorKind: null,
  fileChanged: false,
  title: null,
  seriesName: null,
  seasonNumber: null,
  episodeNumber: null,
  lastEpisodeNumber: null,
  releaseDate: null,
  episodeUnlisted: false,
  genres: [],
  franchiseName: null,
  description: null,
  posterPath: null,
  refreshedAt: null,
  refreshError: null,
  refreshErrorKind: null,
  tmdbDataExpired: false,
  tags: [],
  correctedFields: [],
};

/** A scanned film's picture and sound, every fact known from its header. */
export const SOURCE_FACTS = {
  video: {
    codec: "h264",
    width: 1920,
    height: 1080,
    sampleAspectRatio: { num: 1, den: 1 },
    pixelFormat: "yuv420p",
    fieldOrder: "progressive",
    fieldOrderSource: "header",
    frameRate: { num: 24_000, den: 1_001 },
  },
  audio: {
    codec: "aac",
    channels: 2,
    sampleRate: 48_000,
    channelLayout: "stereo",
  },
} satisfies SourceFacts;

/** What the server answers for a channel that never saved a broadcast profile. */
export const defaultBroadcastProfile: BroadcastProfile = {
  sizeMode: "auto",
  ceiling: 1080,
  quality: "normal",
  effort: "medium",
  deinterlace: "when_needed",
  narrowAspect: "native",
  sound: "stereo",
};

/** What the server answers before its first encoder check ends, and with nothing saved. */
export const uncheckedEncoder: VideoEncoderReport = {
  choice: "auto",
  active: null,
  maxCeiling: 1080,
  checking: false,
  disabledAfterFailure: false,
  candidates: [],
};

/** What the server answers once a check found an AMD chip that keeps up with 1440p. */
export const vaapiEncoder: VideoEncoderReport = {
  ...uncheckedEncoder,
  active: "h264_vaapi",
  maxCeiling: 1440,
  candidates: [
    {
      name: "h264_vaapi",
      status: "works",
      detail: "/dev/dri/renderD128: 2.8 times real time",
    },
  ],
};

/** The spec's own example: a detected-progressive 4:3 cartoon sent at its own size by the processor. */
export const cartoonBroadcast = {
  item: {
    type: "program",
    sourceFacts: {
      video: {
        codec: "mpeg4",
        width: 640,
        height: 480,
        sampleAspectRatio: { num: 1, den: 1 },
        fieldOrder: "progressive",
        fieldOrderSource: "detected",
        frameRate: { num: 15, den: 1 },
      },
      audio: { channels: 2, channelLayout: "stereo" },
    },
  },
  plan: {
    canvas: { width: 640, height: 480 },
    frameRate: { num: 15, den: 1 },
    video: { encoder: "libx264", preset: "medium", crf: 23 },
    reasons: [
      { rule: "native_canvas", from: "640x480", to: "640x480" },
      { rule: "native_frame_rate", fps: "15" },
      { rule: "encoder", name: "libx264", because: "none_found" },
      { rule: "quality", crf: 23 },
      { rule: "effort", preset: "medium" },
      { rule: "sound", layout: "stereo" },
    ],
  },
  standIn: null,
  encoder: {
    ...uncheckedEncoder,
    candidates: [
      {
        name: "h264_vaapi",
        status: "failed",
        detail: "/dev/dri/renderD128: Conversion failed!",
      },
    ],
  },
} satisfies BroadcastState;

/** A guide program the server could word nothing about. */
export const bareProgram: GuideProgram = {
  title: "",
  subTitle: null,
  description: null,
  releaseDate: null,
  kind: null,
  genres: [],
  posterUrl: null,
  episode: null,
};

/** Wire fixtures contain ISO instants and milliseconds, with membership order distinct from title and ID order. */
export const adminFixtures: {
  channels: Channel[];
  media: MediaItem[];
  collections: MediaCollectionSummary[];
  now: ChannelState;
  /** The same instant with nothing on air: a schedule gap, so a write never asks. */
  offAir: ChannelState;
} = {
  channels: [
    { id: "one", number: "69", name: "Northwoods TV", enabled: true },
    { id: "two", number: "70", name: "Second channel", enabled: true },
  ],
  media: [
    {
      id: "z",
      title: "Alpha",
      path: "/media/alpha.mp4",
      status: "available",
      durationMs: 1_200_000,
      probeError: null,
      hasAudio: true,
      hasVideo: true,
      sourceFacts: null,
      sourceHints: null,
      clipType: "show",
      metadata: noMetadata,
    },
    {
      id: "a",
      title: "Zulu",
      path: "/media/zulu.mp4",
      status: "missing",
      durationMs: 1_300_000,
      probeError: null,
      hasAudio: true,
      hasVideo: true,
      sourceFacts: null,
      sourceHints: null,
      clipType: "show",
      metadata: noMetadata,
    },
  ],
  collections: [
    collectionWith("favorites", "Favorites", {
      memberCount: 2,
      missingCount: 1,
      clipTypes: ["show"],
    }),
  ],
  now: {
    evaluatedAt: "2026-10-05T15:00:00.000Z",
    currentItem: {
      type: "program",
      title: "Alpha",
      startsAt: "2026-10-05T14:50:00.000Z",
      endsAt: "2026-10-05T15:10:00.000Z",
      offsetMs: 600_000,
    },
    program: {
      title: "Alpha",
      startsAt: "2026-10-05T14:50:00.000Z",
      endsAt: "2026-10-05T15:10:00.000Z",
      returnsAt: null,
    },
    nextProgram: {
      type: "program",
      title: "Zulu",
      startsAt: "2026-10-05T15:10:00.000Z",
      endsAt: "2026-10-05T15:31:40.000Z",
    },
    broadcast: null,
  },
  offAir: {
    evaluatedAt: "2026-10-05T15:00:00.000Z",
    currentItem: null,
    program: null,
    nextProgram: null,
    reason: "schedule_gap",
    broadcast: null,
  },
};

/**
 * `adminFixtures.now` during Alpha's first break, with a commercial on the air
 * and the program back at 15:04.
 */
export const midBreakNow = {
  ...adminFixtures.now,
  currentItem: {
    type: "clip",
    clipKind: "commercial",
    mediaItemId: "soda",
    title: "soda-spot-1987",
    startsAt: "2026-10-05T14:59:45.000Z",
    endsAt: "2026-10-05T15:00:15.000Z",
    offsetMs: 15_000,
  },
  program: {
    ...adminFixtures.now.program,
    returnsAt: "2026-10-05T15:04:00.000Z",
  },
};

/** The same channel in the break between Alpha and Zulu. */
export const betweenShowsNow = {
  ...midBreakNow,
  program: adminFixtures.now.program,
};

/** A listed manual collection with no members unless `overrides` say otherwise. */
export function collectionWith(
  id: string,
  name: string,
  overrides: Partial<MediaCollectionSummary> = {},
): MediaCollectionSummary {
  return {
    id,
    name,
    maintenanceMode: "manual",
    criterion: null,
    criterionLabel: null,
    maintainedAt: null,
    maintenanceError: null,
    maintenanceIncomplete: null,
    memberCount: 0,
    missingCount: 0,
    clipTypes: [],
    ...overrides,
  };
}

/** A cataloged file the last scan could not read, beside the fixture media's available and missing items. */
export const UNREADABLE = {
  ...adminFixtures.media[0],
  id: "u",
  title: "Unreadable",
  path: "/media/shows/unreadable.mkv",
  status: "probe_failed",
  durationMs: null,
  probeError: "Invalid data found when processing input",
} satisfies MediaItem;

/** A listed item titled `title` whose metadata overrides the unknown defaults. */
export function itemWith(title: string, metadata: Partial<ContentMetadata>) {
  return {
    ...adminFixtures.media[0],
    id: title,
    title,
    path: `/media/${title}.mkv`,
    metadata: { ...noMetadata, ...metadata },
  } satisfies MediaItem;
}

export const ALIEN = itemWith("Alien (1979)", {
  matchState: "matched",
  title: "Alien",
  releaseDate: "1979-05-25",
  genres: ["Horror", "Science Fiction"],
  franchiseName: "Alien Collection",
  description: "In space…",
  posterPath: "/alien.jpg",
  refreshedAt: "2026-10-09T12:00:00.000Z",
});

export const FIREFLY = itemWith("Firefly – S01E05–E06", {
  matchState: "matched",
  title: "Safe / Our Mrs. Reynolds",
  seriesName: "Firefly",
  seasonNumber: 1,
  episodeNumber: 5,
  lastEpisodeNumber: 6,
  posterPath: "/firefly.jpg",
  refreshedAt: "2026-10-09T12:00:00.000Z",
});

export const OUTAGE = itemWith("Outage", {
  matchState: "unmatched",
  lookupError: "TMDB answered HTTP 503",
  lookupErrorKind: "http",
});

export const THING = itemWith("The Thing", { matchState: "ambiguous" });
export const WRONG = itemWith("Wrong", { matchState: "rejected" });

/** The Thing's three candidates, one with no year or poster. */
export const THE_THINGS: MatchCandidates = {
  kind: "movie",
  durationMs: 109 * 60_000,
  candidates: [
    {
      tmdbId: 10785,
      title: "The Thing",
      releaseDate: "1951-04-06",
      posterPath: "/thing-1951.jpg",
    },
    {
      tmdbId: 1091,
      title: "The Thing",
      releaseDate: "1982-06-25",
      posterPath: "/thing-1982.jpg",
    },
    {
      tmdbId: 60935,
      title: "The Thing",
      releaseDate: null,
      posterPath: null,
    },
  ],
};

/** A matched movie whose newly probed duration needs review. */
export const CHANGED = {
  ...ALIEN,
  metadata: { ...ALIEN.metadata, fileChanged: true },
};

/** A disc-track file nothing has decided yet, and a second track on its disc. */
export const DISC_TRACK = itemWith("Some Show – Disc 1 Track 0", {});
const SECOND_TRACK = itemWith("Some Show – Disc 1 Track 1", {});

/** The folder DISC_TRACK maps with: two tracks, the second a short extra. */
export const TRACK_FOLDER: TrackFolder = {
  series: "Some Show",
  season: 1,
  tracks: [
    {
      mediaItemId: DISC_TRACK.id,
      path: DISC_TRACK.path,
      disc: 1,
      track: 0,
      durationMs: 44 * 60_000,
    },
    {
      mediaItemId: SECOND_TRACK.id,
      path: SECOND_TRACK.path,
      disc: 1,
      track: 1,
      durationMs: 3 * 60_000,
    },
  ],
};

/** The one TMDB series matching "Some Show". */
export const SOME_SHOW_SEARCH: CandidateSearch = {
  candidates: [
    {
      tmdbId: 4242,
      title: "Some Show",
      releaseDate: "2010-01-04",
      posterPath: null,
    },
  ],
};

/** The proposal for TRACK_FOLDER: the first track as E1, the extra skipped. */
export const TRACK_PROPOSAL: TrackProposal = {
  rows: [
    { mediaItemId: DISC_TRACK.id, episodeNumber: 1 },
    { mediaItemId: SECOND_TRACK.id, episodeNumber: null },
  ],
  episodes: [
    { number: 1, title: "Pilot", runtimeMs: 44 * 60_000 },
    { number: 2, title: "Second", runtimeMs: null },
  ],
};

/**
 * A saved join rule selecting `assignmentIds` with their own settings,
 * applying all day every day unless `overrides` narrow it.
 */
export function ruleFixture(
  id: string,
  name: string,
  assignmentIds: string[],
  overrides: Partial<ProgrammingRule> = {},
): ProgrammingRule {
  return {
    id,
    name,
    behavior: "join",
    priority: 3,
    dates: { kind: "any" },
    weekdays: null,
    window: null,
    sources: assignmentIds.map((assignmentId) => ({
      assignmentId,
      ordinaryStretch: null,
      marathon: { mode: "inherit" },
    })),
    ...overrides,
  };
}

/**
 * A saved show of the Favorites collection, `count` programs per sitting
 * with marathons off, as the server lists it, so `overrides` read as what
 * a test changes.
 */
export function favoritesAssignment(
  playbackMode: PlaybackMode,
  overrides: Partial<SourceAssignment> = {},
): SourceAssignment {
  return {
    id: "assignment",
    name: null,
    participation: "default",
    playbackMode,
    ordinaryStretch: { kind: "programs", count: 3 },
    marathonStretch: null,
    members: [{ kind: "collection", mediaCollectionId: "favorites" }],
    ...overrides,
  };
}

/**
 * The server's `409 channel_unschedulable` body for channel `one`, with its
 * details beside the code and message as the server spreads them, and the
 * server's sentence, so a test can prove the owner never reads it.
 */
export function channelUnschedulable(
  reason: string,
  details: Record<string, unknown> = {},
) {
  return {
    error: {
      channelId: "one",
      reason,
      ...details,
      code: "channel_unschedulable",
      message: "The channel cannot generate a schedule",
    },
  };
}
