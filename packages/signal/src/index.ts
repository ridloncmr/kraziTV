// Factories the server composes the signal runtime from.
export { createChannelStreamManager } from "./create-channel-stream-manager.js";
export { createClipRenderer } from "./create-clip-renderer.js";
export { createEncoderState } from "./create-encoder-state.js";
export { createFfmpegSignalPackager } from "./create-ffmpeg-signal-packager.js";
export { defaultOffAirFontFile } from "./ffmpeg/packaging/arguments/default-off-air-font.js";
export { detectCatchUpRate } from "./ffmpeg/process/detect-catch-up-rate.js";
export { SystemRuntime } from "./runtime/system-runtime.js";

// What callers receive from the channel stream manager.
export type {
  ChannelStopReason,
  ChannelStreamManagerContract,
  ChannelSubscribeOptions,
  ChannelSubscription,
} from "./channel-stream-manager/contracts.js";
export { SignalError, type SignalErrorCode } from "./errors.js";

// Ports the server implements so workers can authorize channels and commit transitions.
export type {
  ChannelAuthorization,
  ChannelAuthorizationResult,
  TransitionCandidate,
  TransitionCoordinator,
} from "./channel-worker/contracts.js";

// Port kraziBrain's adapter implements to tell workers what plays.
export type {
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  PlayoutCursor,
  PlayoutProvider,
  SelectedPlayoutItem,
} from "./playout/contracts.js";

// Runtime ports injected so time and logging stay deterministic in tests.
export type { Clock, ScheduledTask, TimerScheduler } from "./runtime/clock.js";
export type { SignalLogger } from "./runtime/signal-logger.js";

// What programs encode with: the check's result, and the answer the server
// gives the packager once it has applied the owner's choice.
export { EncoderState } from "./video-encoder/encoder-state.js";
export type {
  CurrentEncoder,
  EncoderCheckResult,
} from "./video-encoder/contracts.js";

// The packaging port a SignalPackager implementation fulfils.
export type {
  RunningBroadcast,
  SignalPackager,
  SignalPlayoutItem,
  SignalPreparation,
  SignalSession,
} from "./signal-packager/contracts.js";

// The channel output settings the server stores and hands to a session.
export {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
} from "./krazi-morph/contracts.js";

// The backgrounds and music kraziTV ships for generated clips.
export {
  BUILT_IN_BACKGROUNDS,
  BUILT_IN_MUSIC,
} from "./built-in-media/built-in-media.js";

// What the server decides a generated clip by: whether an owner's line is short
// enough, and whether a clip made earlier is out of date.
export { CLIP_RENDERER_VERSION } from "./generated-clips/arguments/clip-arguments.js";
export { MAX_LINE_CHARACTERS } from "./generated-clips/arguments/clip-picture.js";
