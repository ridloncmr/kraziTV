import { expect, it } from "vitest";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import { bucketCollection } from "../../../testing/bucket-api.js";
import {
  minutesAfter,
  previewProgram,
} from "../../../testing/programming-preview-api.js";
import { repetitionWords } from "../breaks-words.js";
import { estimateAiringsPerDay } from "./ad-repetition.js";

const EIGHT = "2026-10-14T20:00:00.000Z";

// Commercials holding `count` ads of 30 seconds, kept to `hours`.
const ads = (
  count: number,
  hours: { startMinute: number; endMinute: number } | null = null,
): ChannelBucket => ({
  bucket: "commercial",
  fingerprint: "",
  clipCount: count,
  totalDurationMs: count * 30_000,
  members: [
    bucketCollection("ads", "Ads", {
      itemCount: count,
      clipCount: count,
      hours,
    }),
  ],
});

// `count` programs an hour apart, each with 5 minutes of ads.
const hourly = (count: number) =>
  Array.from({ length: count }, (_, hour) =>
    previewProgram(`${hour}`, minutesAfter(EIGHT, hour * 60), 55, [[null, 5]]),
  );

it("reads as the spec's example for 60 ads and 5 minutes of them an hour", () => {
  // 120 minutes of ads a day, over the 30 it takes to air each ad once.
  const perDay = estimateAiringsPerDay(hourly(4), ads(60));
  expect(perDay).toBe(4);
  expect(repetitionWords(60, perDay ?? 0)).toBe(
    "Each would air about 4 times a day.",
  );
});

it("counts commercials alone, and time without any", () => {
  const [first, second] = hourly(2);
  if (!first || !second) throw new Error("two programs expected");
  const half = {
    ...first,
    breaks: first.breaks.map((each) => ({ ...each, commercialMs: 150_000 })),
  };
  expect(estimateAiringsPerDay([half, second], ads(60))).toBe(3);
  // Two hours of a Special the preview does not list lie between them.
  const later = previewProgram("Later", minutesAfter(EIGHT, 180), 55, [
    [null, 5],
  ]);
  expect(estimateAiringsPerDay([first, later], ads(60))).toBe(2);
});

it("estimates nothing from a preview with no ads, or with no programs", () => {
  expect(
    estimateAiringsPerDay([previewProgram("A", EIGHT, 60)], ads(60)),
  ).toBeUndefined();
  expect(estimateAiringsPerDay([], ads(60))).toBeUndefined();
  expect(estimateAiringsPerDay(hourly(4), ads(0))).toBeUndefined();
});

it("judges ads kept to certain hours only from a whole day", () => {
  const nights = ads(60, { startMinute: 1320, endMinute: 240 });
  expect(estimateAiringsPerDay(hourly(23), nights)).toBeUndefined();
  expect(estimateAiringsPerDay(hourly(24), nights)).toBe(4);
});

it.each([
  [2000, 0.3, "Each would air less than once a day."],
  [500, 1.2, "Each would air about once a day."],
  [1, 1440, "It would air about 1,440 times a day."],
])("words %i ads airing %d times a day", (count, perDay, words) => {
  expect(repetitionWords(count, perDay)).toBe(words);
});
