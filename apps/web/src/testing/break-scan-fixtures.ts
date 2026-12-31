import type {
  BreakPoint,
  BreakScanStatus,
  ItemBreaks,
  ListedBreakFile,
} from "../http/contracts/break-scan.js";
import { itemWith } from "./admin-fixtures.js";

/** A large library partway through being checked for breaks, with what a test changes. */
export function breakScanStatus(
  overrides: Partial<BreakScanStatus> = {},
): BreakScanStatus {
  return {
    state: "running",
    hasStartedUnasked: false,
    cannotUseFfmpeg: false,
    uncheckedShows: { count: 0, channelNumber: null },
    counts: { checking: 6, upNext: 11_245, checked: 1_204, failed: 3 },
    waiting: { forRetry: 0, forFile: 0 },
    totalCount: 12_455,
    lastFinishedAt: "2026-12-29T15:12:00.000Z",
    nextDayMsLeft: 50 * 60_000,
    allMsLeft: 26 * 60 * 60_000,
    ...overrides,
  };
}

/** A file checked once with two breaks found, listed by its title, with what a test changes. */
export function listedBreakFile(
  title: string,
  overrides: Partial<ListedBreakFile> = {},
): ListedBreakFile {
  return {
    mediaItem: itemWith(title, {}),
    breakCount: 2,
    usesChapterMarks: false,
    isChecked: true,
    isRequested: false,
    noBreaks: false,
    isEdited: false,
    isFileChanged: false,
    finishedAt: new Date(2026, 11, 29, 15, 12).toISOString(),
    failureKind: null,
    failureReason: null,
    runningMs: null,
    nextAiring: null,
    ...overrides,
  };
}

/** A break found with a second of black, with what a test changes. */
export function breakPoint(
  instantMs: number,
  overrides: Partial<BreakPoint> = {},
): BreakPoint {
  return {
    instantMs,
    blackMs: 1_000,
    origin: "found",
    trust: "trusted",
    ...overrides,
  };
}

/** The breaks of a 40-minute file checked once, unedited, with what a test changes. */
export function itemBreaks(overrides: Partial<ItemBreaks> = {}): ItemBreaks {
  return {
    usesChapterMarks: false,
    isChecked: true,
    noBreaks: false,
    isEdited: false,
    isFileChanged: false,
    finishedAt: new Date(2026, 11, 29, 15, 12).toISOString(),
    failureKind: null,
    failureReason: null,
    request: null,
    cannotUseFfmpeg: false,
    isAvailable: true,
    isOutOfReach: false,
    durationMs: 40 * 60_000,
    breakPoints: [],
    ...overrides,
  };
}
