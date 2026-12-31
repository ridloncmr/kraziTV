// The child-process port media (ffprobe) and signal (FFmpeg) spawn through.
export type {
  ProcessExit,
  ProcessSpawner,
  ProcessSpawnRequest,
  ProcessTerminationSignal,
  SpawnedProcess,
} from "./child-process/contracts.js";
export { NodeProcessSpawner } from "./child-process/spawning/node-process-spawner.js";

// Lifecycle helpers both consumers share, so termination and diagnostics stay consistent.
export {
  OutputTail,
  STDERR_TAIL_LIMIT_BYTES,
} from "./child-process/diagnostics/output-tail.js";
export {
  sanitizeDiagnosticText,
  summarizeStderr,
  truncateDiagnosticText,
} from "./child-process/diagnostics/stderr-summary.js";
export { describeFailedExit } from "./child-process/diagnostics/describe-failed-exit.js";
export { terminateProcess } from "./child-process/running/terminate-process.js";
// Running one child to its end within a time limit, and telling a program that
// does not work from one that failed on what it was given.
export {
  DOES_NOT_WORK,
  doesProgramWork,
} from "./child-process/running/does-program-work.js";
export { isNotStartedExit } from "./child-process/running/is-not-started-exit.js";
export {
  runChildProcess,
  type ChildProcessOptions,
  type StopReason,
} from "./child-process/running/run-child-process.js";
export { withinBudget } from "./child-process/running/within-budget.js";

// How FFmpeg reports loudness, read by media's break scan and signal's clips.
export { readLoudnessLine } from "./loudness/read-loudness-line.js";

// Integer option checks media, signal, and the server apply to timeouts and
// limits, shared here so one rule and one message never drift between packages.
export {
  assertNonNegativeSafeInteger,
  assertPositiveSafeInteger,
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
} from "./options/safe-integer-option.js";
