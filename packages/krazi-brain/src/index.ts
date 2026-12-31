/**
 * kraziBrain: decides what plays, when it plays, and why. Provider-neutral
 * scheduling and playout decisions live here; FFmpeg, HTTP, SQLite, and
 * provider formatting do not.
 */

// Current channel state, following items, and window timelines the server
// derives from one schedule snapshot.
export {
  type AiringSpan,
  deriveChannelState,
  findAiringAt,
  findPlayoutItemAt,
} from "./playout/channel-state.js";
export { cutAtReservations } from "./playout/cuts.js";
export { listPlannedOffAir } from "./playout/off-air.js";
export {
  assertFollowingCount,
  selectFollowingPlayout,
} from "./playout/following-playout.js";
export { isPlayableMedia } from "./playout/expand-entry.js";
export { buildPlayoutTimeline } from "./playout/playout-item.js";
export type {
  ChannelState,
  FollowingPlayout,
  PlayoutCursor,
  PlayoutEntry,
  PlayoutItem,
} from "./playout/contracts.js";

// kraziPlan: continuous programming from a channel's source assignments,
// generated turn by turn into blocks and the entries they air.
export {
  generateProgramming,
  type GenerateProgrammingOptions,
  type ProgrammingResult,
  programmingSteps,
} from "./krazi-plan/generate-programming.js";
export { canProgramByDefault } from "./krazi-plan/rotation/rotation.js";
export { findStretchProblem } from "./krazi-plan/stretches/stretch-settings.js";
export { findRuleSourceProblem } from "./krazi-plan/rules/rule-settings.js";
export { fitsInfomercialWindow } from "./krazi-plan/infomercials/infomercial-window.js";
export { turnTerms } from "./krazi-plan/rules/turn-terms.js";
export {
  ASSIGNMENT_PARTICIPATIONS,
  RULE_BEHAVIORS,
} from "./krazi-plan/contracts.js";
export type {
  AssignmentMember,
  AssignmentParticipation,
  AssignmentSkip,
  BlockSource,
  GeneratedBlock,
  InfomercialInputs,
  LatestTurn,
  MarathonSettings,
  ProgrammingAssignment,
  ProgrammingRule,
  ProgrammingUnschedulableReason,
  Reservation,
  RuleMarathon,
  RuleSkip,
  RuleSource,
  SettingOrigins,
  RotationCheckpoint,
  StretchProblem,
  StretchSetting,
} from "./krazi-plan/contracts.js";

// What a channel's bucket can air, resolved by the server, the breaks it stores
// with each entry and the progress after them, and the break settings it
// stores, with what each amount of ads means.
export type {
  BreakClip,
  BreakInputs,
  BreakPoint,
  BreakSettings,
  BumperClip,
  ChannelBuckets,
  ClipProgress,
  FilledBreak,
} from "./breaks/contracts.js";
export { ADS_PER_HOUR_MS } from "./breaks/ad-amounts.js";
export { isOnHalfHour } from "./breaks/ad-time.js";
export { DEFAULT_BREAK_SETTINGS } from "./breaks/default-break-settings.js";

// Calendar conditions programming rules are evaluated by, in the
// server-wide programming timezone, and the local dates they are read from.
export { findCalendarProblem } from "./calendar/calendar-problems.js";
export type { CalendarConditions } from "./calendar/contracts.js";
export { previousDate, toLocalTime } from "./calendar/local-time.js";

// Schedule generation the server materializes into persisted entries.
export {
  buildSeriesKey,
  describeOrderedView,
  orderFingerprint,
} from "./schedule/ordered-view.js";
export {
  findRegenerationBoundary,
  restorePlaybackProgress,
} from "./schedule/regeneration.js";
export { seriesKey } from "./schedule/series-key.js";
export {
  SCHEDULE_HORIZON_MS,
  fitsBefore,
  isSchedulableMedia,
} from "./schedule/schedule-policy.js";
export {
  deriveChannelSeed,
  deriveProgrammingSeed,
} from "./schedule/seeded-hash.js";
export {
  METADATA_PLAYBACK_MODES,
  NO_PROGRESS,
  PLAYBACK_MODES,
} from "./schedule/contracts.js";
export type {
  CollectionProgress,
  GeneratedScheduleEntry,
  InfomercialProgress,
  OrderedMember,
  PlaybackMode,
  PlaybackProgress,
  ProgressSource,
  RestorableEntry,
  ScheduleMedia,
} from "./schedule/contracts.js";
