import type {
  Infomercial,
  InfomercialInputs,
} from "../krazi-plan/contracts.js";

const MINUTE_MS = 60_000;

/** Builds an infomercial of `minutes`, allowed at any hour unless given its own. */
export function infomercial(
  id: string,
  minutes: number,
  overrides: Partial<Infomercial> = {},
): Infomercial {
  return {
    mediaItemId: id,
    title: `Title ${id}`,
    status: "available",
    durationMs: minutes * MINUTE_MS,
    hours: null,
    ...overrides,
  };
}

/** Builds `count` infomercials of `minutes` each, named `info-1`, `info-2`, ... */
export function infomercials(count: number, minutes = 28): Infomercial[] {
  return Array.from({ length: count }, (_, index) =>
    infomercial(`info-${index + 1}`, minutes),
  );
}

/** A window from 2:00 to 5:00 airing `programs`, unless a test moves it. */
export function nightly(
  programs: readonly Infomercial[],
  overrides: Partial<InfomercialInputs> = {},
): InfomercialInputs {
  return {
    window: { startMinute: 120, endMinute: 300 },
    programs,
    progress: null,
    ...overrides,
  };
}

/** Whether an entry airs one of these infomercials, by the name they share. */
export function isInfomercial({
  mediaItemId,
}: {
  mediaItemId: string;
}): boolean {
  return mediaItemId.startsWith("info-");
}
