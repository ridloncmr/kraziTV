import type {
  PreviewProgram,
  PreviewTurn,
  ProgrammingPreview,
} from "../http/contracts/programming.js";
import type { BrowserApi } from "./browser-api.js";

const MINUTE_MS = 60_000;

/** An instant `minutes` after `from`, as the server writes one. */
export function minutesAfter(from: string, minutes: number): string {
  return new Date(Date.parse(from) + minutes * MINUTE_MS).toISOString();
}

/**
 * One previewed program of `minutes`, with a break of `breaks[n][1]` minutes at
 * each `breaks[n][0]` minutes in, or after it where that is null. As the server
 * says them, each break starts after those before it, the program ends when the
 * last one does, and here every break is all commercials.
 */
export function previewProgram(
  title: string,
  startsAt: string,
  minutes: number,
  breaks: readonly [at: number | null, minutes: number][] = [],
): PreviewProgram {
  let earlierBreaks = 0;
  const placed = breaks.map(([at, length]) => {
    const breakStartsAt = minutesAfter(
      startsAt,
      (at ?? minutes) + earlierBreaks,
    );
    earlierBreaks += length;
    return {
      startsAt: breakStartsAt,
      isAfterProgram: at === null,
      durationMs: length * MINUTE_MS,
      commercialMs: length * MINUTE_MS,
    };
  });
  return {
    mediaItemId: title,
    title,
    startsAt,
    endsAt: minutesAfter(startsAt, minutes + earlierBreaks),
    startsOnHalfHour: Date.parse(startsAt) % (30 * MINUTE_MS) === 0,
    breaks: placed,
  };
}

/** One ordinary turn airing `programs`, chosen by no rule. */
function previewTurn(
  programs: PreviewProgram[],
  turnIndex: number,
): PreviewTurn {
  const startsAt = programs[0]?.startsAt ?? null;
  return {
    assignmentId: "assignment",
    isInfomercialWindow: false,
    member: {
      kind: "collection",
      mediaCollectionId: "favorites",
      playbackMode: "chronological",
    },
    roundNumber: 1,
    turnIndex,
    continues: false,
    winningRuleId: null,
    skippedRules: [],
    decidedAt: startsAt ?? "",
    settingOrigins: { ordinary: "assignment", marathon: "assignment" },
    startsAt,
    endsAt: programs.at(-1)?.endsAt ?? null,
    size: { kind: "programs", value: programs.length },
    marathon: false,
    marathonChancePercent: null,
    airtimeMinutes: 0,
    overrunMinutes: null,
    programs,
  };
}

/** A preview whose turns air these programs, one list for each turn, from when the first starts. */
export function programmingPreview(
  ...turns: PreviewProgram[][]
): ProgrammingPreview {
  return {
    configurationRevision: 1,
    startsAt: turns[0]?.[0]?.startsAt ?? "2026-10-14T20:00:00.000Z",
    turns: turns.map(previewTurn),
    skips: [],
  };
}

/** Serves channel `one`'s preview, of nothing unless `turns` say otherwise. */
export function serveProgrammingPreview(
  api: BrowserApi,
  ...turns: PreviewProgram[][]
): void {
  api.reply("/channels/one/programming-preview", programmingPreview(...turns));
}
