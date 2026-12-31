import { expect, it } from "vitest";
import type {
  Bucket,
  ListedBucketMember,
} from "../../../http/contracts/channel-buckets.js";
import { bucketCollection } from "../../../testing/bucket-api.js";
import {
  hoursWords,
  uncoveredHoursWords,
  uncoveredWindowWords,
} from "./hours-words.js";

// Hours of the day as whole or part hours, so 22.5 is 10:30 PM.
const hours = (start: number, end: number) => ({
  startMinute: start * 60,
  endMinute: end * 60,
});
const LATE = hours(22, 4);

// What a bucket says when each member has the given hours and gives clips.
function said(
  windows: ListedBucketMember["hours"][],
  bucket: Bucket = "commercial",
  extra: ListedBucketMember[] = [],
) {
  const members = windows.map((window, index) =>
    bucketCollection(`c${index}`, "Ads", { hours: window }),
  );
  return uncoveredHoursWords({
    bucket,
    fingerprint: "",
    clipCount: 1,
    totalDurationMs: 0,
    members: [...members, ...extra],
  });
}

it("words hours in 12-hour form, with minutes only when there are some", () => {
  expect(hoursWords(LATE)).toBe("10 PM–4 AM");
  expect(hoursWords(hours(0, 12))).toBe("12 AM–12 PM");
  expect(hoursWords(hours(12.5, 22.05))).toBe("12:30 PM–10:03 PM");
});

it("says when late-night hours leave the day without commercials", () => {
  expect(said([LATE])).toBe(
    "Everything here airs only from 10 PM to 4 AM, so there are no commercials during the day.",
  );
});

it.each<[string, ListedBucketMember["hours"][]]>([
  ["windows that meet at both ends", [LATE, hours(4, 22)]],
  ["windows that overlap round the clock", [hours(20, 9), hours(8, 21)]],
  ["a member without hours", [LATE, null]],
  ["no members", []],
])("says nothing for %s", (_, windows) => {
  expect(said(windows)).toBeUndefined();
});

it("still speaks up for a single uncovered minute", () => {
  expect(said([LATE, { startMinute: 241, endMinute: 1320 }])).toBe(
    "Everything here airs only from 4:01 AM to 4 AM, so there are no commercials the rest of the time.",
  );
});

it("names each stretch once, joining those that touch across midnight", () => {
  expect(said([hours(0, 2), hours(20, 21), hours(22, 0), hours(1, 4)])).toBe(
    "Everything here airs only from 8 PM to 9 PM and from 10 PM to 4 AM, so there are no commercials during the day.",
  );
});

it("claims no more than the hours show when some of the day is covered", () => {
  const rest = /so there are no commercials the rest of the time\.$/;
  expect(said([hours(6, 22)])).toMatch(rest);
  expect(said([hours(17, 23)])).toMatch(rest);
  expect(said([hours(6, 8.5)])).toMatch(rest);
  expect(said([hours(18, 8)])).toMatch(/during the day\.$/);
});

it.each<[Bucket, string]>([
  ["filler", "there is no filler during"],
  ["promo", "there are no promos during"],
  ["bumper", "there are no bumpers during"],
  ["station_id", "there are no station IDs during"],
])("names a %s bucket's own kind", (bucket, words) => {
  expect(said([LATE], bucket)).toContain(words);
});

it("counts only members that give a clip", () => {
  const silent = (window: ListedBucketMember["hours"]) =>
    bucketCollection("none", "Missing ads", { hours: window, clipCount: 0 });
  expect(said([LATE], "commercial", [silent(hours(4, 22))])).toMatch(
    /from 10 PM to 4 AM, so/,
  );
  expect(said([LATE], "commercial", [silent(null)])).toMatch(/from 10 PM/);
  expect(said([], "commercial", [silent(LATE)])).toBeUndefined();
});

// What Infomercials says when each member has the given hours, in a window.
const saidInWindow = (
  window: ReturnType<typeof hours>,
  ...members: Partial<ListedBucketMember>[]
) =>
  uncoveredWindowWords(
    {
      bucket: "infomercial",
      fingerprint: "",
      clipCount: 1,
      totalDurationMs: 0,
      members: members.map((member, index) =>
        bucketCollection(`c${index}`, "Knives", member),
      ),
    },
    window,
  );

it("names each part of the infomercial window that no hours reach, from its start on", () => {
  const night = hours(2, 5);
  expect(saidInWindow(night, { hours: hours(2, 4) })).toBe(
    "Nothing here can air from 4 AM to 5 AM.",
  );
  expect(
    saidInWindow(night, { hours: hours(2.5, 3) }, { hours: hours(3, 4) }),
  ).toBe("Nothing here can air from 2 AM to 2:30 AM or from 4 AM to 5 AM.");
  expect(saidInWindow(hours(23, 5), { hours: hours(1, 3) })).toBe(
    "Nothing here can air from 11 PM to 1 AM or from 3 AM to 5 AM.",
  );
});

it("says nothing of the infomercial window when it is covered, whatever the rest of the day", () => {
  const night = hours(2, 5);
  expect(saidInWindow(night, { hours: night })).toBeUndefined();
  expect(saidInWindow(night, { hours: LATE }, { hours: null })).toBeUndefined();
  expect(saidInWindow(night)).toBeUndefined();
});

it("counts only members with something that fits the infomercial window", () => {
  const tooLong = { hours: null, tooLongForWindowCount: 12 };
  expect(saidInWindow(hours(2, 5), tooLong)).toBeUndefined();
  expect(saidInWindow(hours(2, 5), tooLong, { hours: hours(2, 4) })).toBe(
    "Nothing here can air from 4 AM to 5 AM.",
  );
});
