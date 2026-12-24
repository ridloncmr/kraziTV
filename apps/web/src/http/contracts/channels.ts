// Wire shapes of channels, their schedule window, and channel state.
import type { BroadcastState } from "./broadcast.js";

export interface Channel {
  id: string;
  number: string;
  name: string;
  enabled: boolean;
}
/**
 * How an entry reads as a program, worded by the server from the media's
 * content facts: an episode under its series title, a movie under its TMDB
 * title, or media without facts by the entry's own title alone.
 */
export interface GuideProgram {
  title: string;
  /** An episode's own title. */
  subTitle: string | null;
  description: string | null;
  /** `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`. */
  releaseDate: string | null;
  kind: "movie" | "episode" | null;
  genres: string[];
  /** A TMDB poster at guide width, loaded from TMDB. */
  posterUrl: string | null;
  episode: {
    season: number;
    episode: number;
    lastEpisode: number | null;
  } | null;
}
interface ScheduleEntry {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  program: GuideProgram;
}
/** Planned filler: transmitted, but never a schedule entry or XMLTV programme. */
interface FillerInterval {
  startsAt: string;
  endsAt: string;
  /** When programming resumes, worded by the server in the programming timezone. */
  resumeTime: string;
}
export interface ScheduleWindow {
  scheduleRevision: number;
  entries: ScheduleEntry[];
  fillerIntervals: FillerInterval[];
}
type CurrentItem =
  | {
      type: "program";
      title: string;
      startsAt: string;
      endsAt: string;
      offsetMs?: number;
    }
  | (FillerInterval & { type: "filler"; offsetMs?: number });
export interface ChannelState {
  evaluatedAt: string;
  currentItem: CurrentItem | null;
  nextItem: CurrentItem | null;
  /** Why nothing is on air, present only when `currentItem` is null. */
  reason?: "schedule_gap" | "media_unavailable";
  /** What kraziTV is sending; null while nobody watches the channel. */
  broadcast: BroadcastState | null;
}
/**
 * How one channel's broadcast looks, as its Broadcast tab saves it. The
 * server answers its defaults for a channel that never saved one.
 */
export interface BroadcastProfile {
  /** `auto` airs each item at its own size, up to `ceiling`; `fixed` airs all at that size. */
  sizeMode: "auto" | "fixed";
  /** A frame height. One the encoder cannot keep up with airs at 1080. */
  ceiling: 480 | 720 | 1080 | 1440 | 2160;
  quality: "better" | "normal" | "smaller";
  effort: "low" | "medium" | "high" | "highest";
  deinterlace: "when_needed" | "never" | "always";
  /** Whether a 4:3 item keeps its shape under `auto` or gets bars drawn in. */
  narrowAspect: "native" | "pillarbox";
  /** `surround` airs every item in 5.1. The server refuses a save without it. */
  sound: "stereo" | "surround";
}
