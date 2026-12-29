import { expect, it } from "vitest";
import { breakScanStatus } from "../testing/break-scan-fixtures.js";
import { sourceStrings } from "../testing/source-strings.js";
import { estimateWords, stateWords } from "./break-finder-words.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

it("says scan only of the media scan it waits for", () => {
  const strings = sourceStrings("break-finder/break-finder-words.ts");
  // Proves the reader reaches sentences, and pieces of ones with a count.
  expect(strings).toContain("Looking for breaks");
  expect(strings).toContain("ready in about ");
  expect(strings.filter((text) => /scan/i.test(text))).toEqual([
    "This file was replaced since the last media scan. Scan its folder in Media Library, and kraziTV checks it then.",
    "waiting_for_media_scan",
    "Waiting for a media scan to finish",
    "” couldn't be found or read by the last media scan, so it can't be checked.",
  ]);
});

it.each([
  [0, "about 1 minute"],
  [4.4 * MINUTE, "about 4 minutes"],
  [9.6 * MINUTE, "about 10 minutes"],
  [48 * MINUTE, "about 50 minutes"],
  [58 * MINUTE, "about 1 hour"],
  [2.6 * HOUR, "about 3 hours"],
  [23.6 * HOUR, "about 1 day"],
  [80 * HOUR, "about 3 days"],
])("rounds %d ms left to %s", (allMsLeft, words) => {
  expect(estimateWords(breakScanStatus({ allMsLeft })).at(-1)).toBe(
    `Everything ready in ${words}`,
  );
});

it("says nothing of the next 24 hours when none of its shows are in line", () => {
  expect(estimateWords(breakScanStatus({ nextDayMsLeft: 0 }))).toEqual([
    "Everything ready in about 1 day",
  ]);
});

it("counts a paused estimate from resuming, and works none out", () => {
  expect(estimateWords(breakScanStatus({ state: "paused" }))).toEqual([
    "Next 24 hours of shows ready in about 50 minutes once you resume",
    "Everything ready in about 1 day once you resume",
  ]);
  expect(
    estimateWords(
      breakScanStatus({
        state: "paused",
        nextDayMsLeft: null,
        allMsLeft: null,
      }),
    ),
  ).toEqual([]);
});

it("names the date of a last file finished before today, and writes one file as one", () => {
  const status = breakScanStatus({
    state: "caught_up",
    counts: { checking: 0, upNext: 0, checked: 1, failed: 0 },
    lastFinishedAt: new Date(2026, 11, 28, 15, 12).toISOString(),
  });
  expect(stateWords(status, new Date(2026, 11, 28, 18)).detail).toBe(
    "1 file checked, last one today at 3:12 PM",
  );
  expect(stateWords(status, new Date(2026, 11, 29, 18)).detail).toBe(
    "1 file checked, last one on 12/28/2026, 3:12 PM",
  );
});
