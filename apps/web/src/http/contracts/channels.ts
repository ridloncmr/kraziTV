// Wire shapes of channels, their schedule window, and channel state.
import type { BroadcastState } from "./broadcast.js";
import type { ClipType } from "./media.js";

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
/** Planned off-air time: transmitted, but never a schedule entry. */
interface OffAirInterval {
  startsAt: string;
  endsAt: string;
  /** When programming resumes, worded by the server in the programming timezone. */
  resumeTime: string;
}
export interface ScheduleWindow {
  scheduleRevision: number;
  entries: ScheduleEntry[];
  offAirIntervals: OffAirInterval[];
}
interface ProgramItem {
  type: "program";
  title: string;
  startsAt: string;
  endsAt: string;
}
/** A clip airing in a break. */
interface ClipItem {
  type: "clip";
  clipKind: Exclude<ClipType, "show" | "infomercial">;
  /** Null for a clip with no file, whose `title` then names nothing. */
  mediaItemId: string | null;
  title: string;
  startsAt: string;
  endsAt: string;
}
type OffAirItem = OffAirInterval & { type: "off_air" };
/** The program on the air as the guide lists it, from its start through its last break. */
interface AiringProgram {
  title: string;
  startsAt: string;
  endsAt: string;
  /** When it comes back from a break; null while it airs and in the break after it. */
  returnsAt: string | null;
}
/** What airs this instant, with the program it belongs to when it has one. */
type OnAir =
  | {
      program: AiringProgram;
      currentItem: (ProgramItem | ClipItem) & { offsetMs?: number };
    }
  | {
      program: null;
      currentItem: (OffAirItem & { offsetMs?: number }) | null;
    };
export type ChannelState = OnAir & {
  evaluatedAt: string;
  /** What follows the program and its breaks, never one of its clips. */
  nextProgram:
    Pick<ProgramItem, "type" | "title" | "startsAt"> | OffAirItem | null;
  /** Why nothing is on air, present only when `currentItem` is null. */
  reason?: "schedule_gap" | "media_unavailable";
  /** What kraziTV is sending; null while nobody watches the channel. */
  broadcast: BroadcastState | null;
};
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
