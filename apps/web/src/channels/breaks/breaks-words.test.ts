import { expect, it } from "vitest";
import type { Bucket } from "../../http/contracts/channel-buckets.js";
import { bucketCollection, bucketFile } from "../../testing/bucket-api.js";
import { bucketCountWords, leftOutWords } from "./breaks-words.js";

it.each<[Bucket, number, string]>([
  ["commercial", 60, "About 60 different ads."],
  ["commercial", 1, "1 ad."],
  ["commercial", 1200, "About 1,200 different ads."],
  ["filler", 2, "About 2 different filler clips."],
  ["filler", 1, "1 filler clip."],
  ["promo", 3, "About 3 different promos."],
  ["bumper", 1, "1 bumper."],
  ["station_id", 5, "About 5 different station IDs."],
  ["station_id", 1, "1 station ID."],
  ["infomercial", 4, "About 4 different infomercials."],
  ["infomercial", 0, "Nothing here can air right now."],
])("counts a %s bucket of %i", (bucket, clipCount, words) => {
  expect(bucketCountWords({ bucket, clipCount, members: [] })).toBe(words);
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
