// Wire shapes of programming source assignments, rules, and their previews.
/** How an assignment orders its collections; mirrors the server's modes. */
export type PlaybackMode = "chronological" | "episode" | "release" | "random";
/** One member an assignment plays: a collection, or one media item. */
export type AssignmentMember =
  | { kind: "collection"; mediaCollectionId: string }
  | { kind: "media_item"; mediaItemId: string };
/** How long one of an assignment's turns runs; airtime in whole minutes. */
export type StretchSetting =
  | { kind: "programs"; count: number }
  | { kind: "airtime"; minutes: number }
  | { kind: "airtime_range"; minMinutes: number; maxMinutes: number };
/** What the owner saves for one programming source assignment. */
export interface AssignmentSettings {
  /** The owner's name for the show, or null to name it by its members. */
  name: string | null;
  /** Rotates normally, or airs only while a programming rule selects it. */
  participation: "default" | "rule_only";
  /** Required with a collection; null for single items only. */
  playbackMode: PlaybackMode | null;
  ordinaryStretch: StretchSetting;
  /** A longer turn in the same unit, or null while marathons are off. */
  marathonStretch: StretchSetting | null;
  members: AssignmentMember[];
}
/** What a rule does to a source's marathon while it is active. */
export type RuleMarathon =
  | { mode: "inherit" }
  | { mode: "disabled" }
  | { mode: "replace"; stretch: StretchSetting };

/** What the owner saves for one programming rule; calendar conditions combine with AND. */
export interface RuleSettings {
  name: string;
  behavior: "join" | "feature";
  /** Higher wins. */
  priority: number;
  dates:
    | { kind: "any" }
    | { kind: "one_off"; startDate: string; endDate: string }
    | { kind: "annual"; startMonthDay: string; endMonthDay: string };
  /** 0 for Sunday through 6 for Saturday; null means every day. */
  weekdays: number[] | null;
  /** Local minutes after midnight; null means the whole day. */
  window: { startMinute: number; endMinute: number } | null;
  sources: {
    assignmentId: string;
    /** Null inherits the assignment's. */
    ordinaryStretch: StretchSetting | null;
    marathon: RuleMarathon;
  }[];
}
/** A saved programming rule. */
export interface ProgrammingRule extends RuleSettings {
  id: string;
}
/** One turn of a programming preview, with what explains it. */
export interface PreviewTurn {
  assignmentId: string | null;
  member:
    | {
        kind: "collection";
        mediaCollectionId: string;
        playbackMode: PlaybackMode;
      }
    | { kind: "media_item"; mediaItemId: string }
    | null;
  /** Whether the infomercial window airs it, in place of a show's turn. */
  isInfomercialWindow: boolean;
  roundNumber: number;
  turnIndex: number;
  /** The turn on air when the preview was read, continuing. */
  continues: boolean;
  /** The first active rule naming the turn's show when it was decided; null when no rule chose it, including a default show beside mix-ins. */
  winningRuleId: string | null;
  /** Applicable rules dropped as unusable at or above the active priority; null for a continued turn. */
  skippedRules: { ruleId: string; reason: string }[] | null;
  /** When the turn was decided: its first program's start. */
  decidedAt: string;
  settingOrigins: {
    ordinary: "assignment" | "rule";
    marathon: "assignment" | "rule" | "disabled";
  };
  startsAt: string | null;
  endsAt: string | null;
  size: { kind: "programs" | "airtime"; value: number } | null;
  marathon: boolean;
  marathonChancePercent: number | null;
  airtimeMinutes: number;
  /** Minutes past an airtime target the turn's whole programs run. */
  overrunMinutes: number | null;
  programs: PreviewProgram[];
}
/** One program of a previewed turn; it ends when its last break does. */
export interface PreviewProgram {
  mediaItemId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  /** Whether it starts within 30 seconds of a half hour in the programming timezone. */
  startsOnHalfHour: boolean;
  /** In the order they air; empty when it has none. */
  breaks: PreviewBreak[];
}
/** Where one break of a previewed program falls and how long it is; its clips are never named. */
export interface PreviewBreak {
  startsAt: string;
  /** Whether it follows the program rather than interrupting it. */
  isAfterProgram: boolean;
  durationMs: number;
  /** How much of it is commercials. */
  commercialMs: number;
}
/** The channel's next turns as a regeneration from now would air them. */
export interface ProgrammingPreview {
  /** The programming configuration the preview was generated from. */
  configurationRevision: number;
  /** Where the preview begins; the first turn starts later when a Special, which has no turn, comes first. */
  startsAt: string;
  turns: PreviewTurn[];
  skips: { assignmentId: string; roundNumber: number; reasons: string[] }[];
}
/** A channel's marathon controls, shared by all its assignments. */
export interface MarathonSettings {
  marathonChancePercent: number;
  marathonMinOrdinaryRounds: number;
}
/** `GET /programming-assignments/stretch-suggestion`: a new show's suggested per sitting and the content kind it rests on; both null for mixed or unclassified members. */
export interface StretchSuggestion {
  ordinaryStretch: StretchSetting | null;
  contentKind: "movies" | "episodes" | null;
}
export interface SourceAssignment extends AssignmentSettings {
  id: string;
}
/** One collection member in the order a mode plays, with the server's flags. */
export interface PreviewMember {
  mediaItemId: string;
  title: string;
  seriesName: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  releaseDate: string | null;
  unresolved: boolean;
  startsSeriesGroup: boolean;
  duplicateEpisode: boolean;
}
/** One schedule entry a collection will air next. */
export interface UpcomingSelection {
  id: string;
  mediaItemId: string;
  title: string;
  startsAt: string;
  endsAt: string;
}
/** An assigned collection's order for one mode; random has no order, and only the saved mode has upcoming selections. */
export interface CollectionPreview {
  playbackMode: PlaybackMode;
  ordered: PreviewMember[] | null;
  upcoming: UpcomingSelection[] | null;
}
/** `POST /channels/:id/programming/rebuild`: whether it rebuilt now, and whether the worker stop failed. */
export interface ProgrammingRebuild {
  rebuilt: boolean;
  stopFailed: boolean;
}
