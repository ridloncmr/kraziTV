import { describe, expect, it } from "vitest";

import { offsetAt, toLocalTime } from "./local-time.js";

const HOUR = 60 * 60_000;
const utc = (iso: string) => Date.parse(iso);

describe("offsetAt", () => {
  it.each([
    // Newfoundland changed its clocks at one minute past midnight until 2011.
    ["America/St_Johns", "2010-03-14T03:31:00Z", -3.5, -2.5],
    ["America/St_Johns", "2010-11-07T02:31:00Z", -2.5, -3.5],
    // Lord Howe Island moves its clocks by half an hour.
    ["Australia/Lord_Howe", "2026-10-03T15:30:00Z", 10.5, 11],
    ["America/Chicago", "2027-03-14T08:00:00Z", -6, -5],
  ])("changes in %s at %s to the minute", (timeZone, iso, before, after) => {
    const change = utc(iso);
    // Asked twice, because the second answer comes from what the first kept.
    for (const _ of ["read", "kept"]) {
      expect(offsetAt(change - HOUR, timeZone)).toBe(before * HOUR);
      expect(offsetAt(change - 1, timeZone)).toBe(before * HOUR);
      expect(offsetAt(change, timeZone)).toBe(after * HOUR);
      expect(offsetAt(change + HOUR, timeZone)).toBe(after * HOUR);
    }
  });

  it("keeps each timezone's offsets apart", () => {
    const noon = utc("2027-01-06T12:00:00Z");

    expect(offsetAt(noon, "UTC")).toBe(0);
    expect(offsetAt(noon, "America/Chicago")).toBe(-6 * HOUR);
    expect(offsetAt(noon, "UTC")).toBe(0);
  });
});

describe("toLocalTime", () => {
  it("reads the local date, weekday, and minute, whatever the second", () => {
    expect(
      toLocalTime(utc("2027-01-06T05:59:59.999Z"), "America/Chicago"),
    ).toEqual({ date: "2027-01-05", weekday: 2, minute: 23 * 60 + 59 });
  });
});
