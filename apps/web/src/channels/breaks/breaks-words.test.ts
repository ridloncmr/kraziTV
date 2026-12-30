import { expect, it } from "vitest";
import type { Bucket } from "../../http/contracts/channel-buckets.js";
import { bucketCollection, bucketFile } from "../../testing/bucket-api.js";
import {
  adAmountWords,
  bucketCountWords,
  leftOutWords,
} from "./breaks-words.js";

it.each<[Bucket, number, string]>([
  ["commercial", 60, "About 60 different ads, 30:00 total."],
  ["commercial", 1, "1 ad, 0:30 total."],
  ["commercial", 1200, "About 1,200 different ads, 10:00:00 total."],
  ["filler", 2, "About 2 different filler clips, 1:00 total."],
  ["filler", 1, "1 filler clip, 0:30 total."],
  ["promo", 3, "About 3 different promos, 1:30 total."],
  ["bumper", 1, "1 bumper, 0:30 total."],
  ["station_id", 5, "About 5 different station IDs, 2:30 total."],
  ["station_id", 1, "1 station ID, 0:30 total."],
  ["infomercial", 4, "About 4 different infomercials, 2:00 total."],
  ["infomercial", 0, "Nothing here can air right now."],
])("counts a %s bucket of %i", (bucket, clipCount, words) => {
  expect(
    bucketCountWords({
      bucket,
      fingerprint: "",
      clipCount,
      totalDurationMs: clipCount * 30_000,
      members: [],
    }),
  ).toBe(words);
});

it("words a single file on its own terms", () => {
  const one = { itemCount: 1, clipCount: 0 };
  const short = { ...one, tooShortCount: 1 };
  const tooShort = "1 file is shorter than 3 seconds, too short to air";
  expect(leftOutWords(bucketFile("a", "A", one))).toBe(
    "This file can't be played right now",
  );
  expect(leftOutWords(bucketCollection("a", "A", one))).toBe(
    "Its only file can't be played right now",
  );
  expect(leftOutWords(bucketFile("a", "A", short))).toBe(tooShort);
  expect(leftOutWords(bucketCollection("a", "A", short))).toBe(tooShort);
  expect(leftOutWords(bucketFile("a", "A"))).toBeUndefined();
});

it("names files that are too short before any that cannot be played", () => {
  expect(
    leftOutWords(
      bucketCollection("a", "A", {
        itemCount: 5,
        clipCount: 0,
        tooShortCount: 2,
      }),
    ),
  ).toBe("2 files are shorter than 3 seconds, too short to air");
});

it("works out what the amounts mean from the rates it is given", () => {
  const minute = 60_000;
  // Not the real rates, which a copy of them in the words would give.
  const rates = { light: 5 * minute, normal: 30 * minute, heavy: 60 * minute };
  expect(adAmountWords(rates, "episode")).toBe(
    "Light: about 2 minutes in a 22-minute episode. Normal: about 11 minutes. Heavy: about 22 minutes.",
  );
  expect(adAmountWords({ ...rates, light: minute }, "movie")).toBe(
    "Light: about 1.5 minutes in an 85-minute movie. Normal: about 43 minutes. Heavy: about 85 minutes.",
  );
});
