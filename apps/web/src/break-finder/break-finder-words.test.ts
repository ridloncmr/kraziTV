import { readdirSync } from "node:fs";

import { expect, it } from "vitest";
import { breakScanStatus } from "../testing/break-scan-fixtures.js";
import { sourceStrings } from "../testing/source-strings.js";
import { estimateWords, stateWords } from "./break-finder-words.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// Every words file that says something of finding breaks. Each is shown to be
// read by a sentence of its own, or a piece of one with a count.
it.each([
  [
    "break-finder/break-finder-words.ts",
    "ready in about ",
    [
      "This file was replaced since the last media scan. Scan its folder in Media Library, and kraziTV checks it then.",
      "waiting_for_media_scan",
      "Waiting for a media scan to finish",
      "” couldn't be found or read by the last media scan, so it can't be checked.",
    ],
  ],
  [
    "break-finder/breaks-dialog/breaks-dialog-words.ts",
    "Looking for breaks",
    [
      "kraziTV couldn't read how long this file is, so its breaks can't be shown or changed. Scan its folder in Media Library to try again.",
      "It starts as soon as kraziTV has room for it and no media scan is running. You can close this; it goes on by itself.",
      "The last media scan couldn't find or read this file",
      "Once it's there and can be read, choose Scan on its media root in Media Library. It can be checked after that.",
    ],
  ],
  [
    "break-finder/find-breaks/find-breaks-words.ts",
    "Only files that have chapter marks are left to check.",
    [
      "kraziTV looks for breaks only in shows and movies that the last media scan could find and read.",
    ],
  ],
  [
    "channels/breaks/breaks-words.ts",
    "kraziTV will look for places to put these in this channel's shows. It runs in the background.",
    [],
  ],
  [
    "tray-reminders/tray-reminder-words.ts",
    "Looking for breaks in your shows",
    [
      // The quick look's reminder, which offers a media scan.
      " since your last scan. kraziTV will read only ",
      "Scan new files",
      // How finding breaks differs from it.
      "Your media is already scanned. Now kraziTV is finding places for commercials inside each show. It runs in the background, can take days for a large library, and keeps your processor busy.",
      "Yes, you already scanned. That was the filing. This is the reading.",
      "You paused this, not your media scan. Until it finishes, ",
    ],
  ],
])("says scan only of media scans in %s", (path, sentence, scans) => {
  const strings = sourceStrings(path);
  expect(strings).toContain(sentence);
  expect(strings.filter((text) => /scan/i.test(text))).toEqual(scans);
});

it("says scan nowhere in what the screens of Break Finder write themselves", () => {
  const screens = readdirSync(import.meta.dirname, {
    recursive: true,
    encoding: "utf8",
  }).filter((path) => /(?<!\.test)\.tsx$/.test(path));
  expect(screens.length).toBeGreaterThan(10);
  // A name in a path or a class is never on screen.
  const isShown = (text: string) => !/^[\w/.-]*$/.test(text);
  expect(
    screens.flatMap((path) =>
      sourceStrings(`break-finder/${path}`).filter(
        (text) => /scan/i.test(text) && isShown(text),
      ),
    ),
  ).toEqual([]);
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
