import { describe, expect, it } from "vitest";

import type { TimeWindow } from "../../calendar/contracts.js";
import {
  findInfomercialNight,
  fitsInfomercialWindow,
  isInfomercialWindowOpen,
} from "./infomercial-window.js";

const CHICAGO = "America/Chicago";
const MINUTE_MS = 60_000;

const utc = (iso: string) => Date.parse(iso);

/** A window from `HH:MM` to `HH:MM`. */
function window(from: string, to: string): TimeWindow {
  const minute = (time: string) =>
    Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  return { startMinute: minute(from), endMinute: minute(to) };
}

/**
 * Expects one night from `opens` to `closes`: closed the millisecond before
 * it opens and at the instant it closes, and every five minutes between them
 * open and naming the same two instants.
 */
function expectNight(
  hours: TimeWindow,
  timeZone: string,
  opens: string,
  closes: string,
) {
  const night = { opensAt: utc(opens), closesAt: utc(closes) };
  const isOpen = (instant: number) =>
    isInfomercialWindowOpen(hours, instant, timeZone);
  expect(isOpen(night.opensAt - 1)).toBe(false);
  expect(isOpen(night.closesAt)).toBe(false);
  expect(findInfomercialNight(hours, night.closesAt, timeZone)).toBeNull();
  for (
    let instant = night.opensAt;
    instant < night.closesAt;
    instant += 5 * MINUTE_MS
  ) {
    expect(isOpen(instant)).toBe(true);
    expect(findInfomercialNight(hours, instant, timeZone)).toEqual(night);
  }
  expect(findInfomercialNight(hours, night.closesAt - 1, timeZone)).toEqual(
    night,
  );
}

describe("the infomercial window", () => {
  it("opens at From and closes at To on an ordinary night", () => {
    expectNight(
      window("02:00", "05:00"),
      CHICAGO,
      "2026-01-15T08:00:00Z",
      "2026-01-15T11:00:00Z",
    );
  });

  it("opens every night of the week", () => {
    for (let day = 11; day <= 17; day += 1) {
      expect(
        findInfomercialNight(
          window("02:00", "05:00"),
          utc(`2026-01-${day}T09:30:00Z`),
          CHICAGO,
        ),
      ).toEqual({
        opensAt: utc(`2026-01-${day}T08:00:00Z`),
        closesAt: utc(`2026-01-${day}T11:00:00Z`),
      });
    }
  });

  it("is one night across midnight", () => {
    expectNight(
      window("23:00", "05:00"),
      CHICAGO,
      "2026-01-15T05:00:00Z",
      "2026-01-15T11:00:00Z",
    );
  });

  it("keeps nights apart when the window is closed for only half an hour", () => {
    expectNight(
      window("05:00", "04:30"),
      CHICAGO,
      "2026-01-15T11:00:00Z",
      "2026-01-16T10:30:00Z",
    );
  });

  it("reads From and To in a timezone with a half-hour offset", () => {
    expectNight(
      window("02:00", "05:00"),
      "Asia/Kolkata",
      "2026-01-14T20:30:00Z",
      "2026-01-14T23:30:00Z",
    );
  });

  it("refuses a window that starts and ends at the same minute", () => {
    expect(() =>
      findInfomercialNight(
        window("02:00", "02:00"),
        utc("2026-01-15T09:00:00Z"),
        CHICAGO,
      ),
    ).toThrow("must not start and end at the same minute");
  });
});

// Chicago skips 02:00-03:00 on 2026-03-08, at 08:00Z.
describe("the infomercial window on the night clocks go forward", () => {
  it.each([
    ["02:00", "05:00", "2026-03-08T08:00:00Z", "2026-03-08T10:00:00Z"],
    ["02:30", "05:00", "2026-03-08T08:00:00Z", "2026-03-08T10:00:00Z"],
    ["01:30", "05:00", "2026-03-08T07:30:00Z", "2026-03-08T10:00:00Z"],
    ["23:00", "05:00", "2026-03-08T05:00:00Z", "2026-03-08T10:00:00Z"],
    ["23:00", "02:30", "2026-03-08T05:00:00Z", "2026-03-08T08:00:00Z"],
  ])("runs %s to %s once", (from, to, opens, closes) => {
    expectNight(window(from, to), CHICAGO, opens, closes);
  });

  it("has no night when every minute of the window is skipped", () => {
    const skipped = window("02:00", "03:00");
    for (let minute = 0; minute < 180; minute += 1) {
      const instant = utc("2026-03-08T07:00:00Z") + minute * MINUTE_MS;
      expect(findInfomercialNight(skipped, instant, CHICAGO)).toBeNull();
    }
  });
});

// Chicago repeats 01:00-02:00 on 2026-11-01, going back at 07:00Z.
describe("the infomercial window on the night clocks go back", () => {
  it.each([
    ["02:00", "05:00", "2026-11-01T08:00:00Z", "2026-11-01T11:00:00Z"],
    ["01:30", "05:00", "2026-11-01T06:30:00Z", "2026-11-01T11:00:00Z"],
    ["23:00", "05:00", "2026-11-01T04:00:00Z", "2026-11-01T11:00:00Z"],
    ["23:00", "01:30", "2026-11-01T04:00:00Z", "2026-11-01T07:30:00Z"],
    ["01:15", "01:45", "2026-11-01T06:15:00Z", "2026-11-01T07:45:00Z"],
    ["23:00", "01:00", "2026-11-01T04:00:00Z", "2026-11-01T06:00:00Z"],
  ])("runs %s to %s once", (from, to, opens, closes) => {
    expectNight(window(from, to), CHICAGO, opens, closes);
  });

  it("closes once where clocks go back only half an hour", () => {
    // Lord Howe Island repeats 01:30-02:00 on 2026-04-05, at 15:00Z.
    expectNight(
      window("01:45", "05:00"),
      "Australia/Lord_Howe",
      "2026-04-04T14:45:00Z",
      "2026-04-04T18:30:00Z",
    );
  });
});

describe("fitsInfomercialWindow", () => {
  it.each([
    ["02:00", "05:00", 180],
    ["23:00", "05:00", 360],
    ["00:01", "00:00", 24 * 60 - 1],
  ])("takes up to the whole of %s to %s", (from, to, minutes) => {
    const hours = window(from, to);

    expect(fitsInfomercialWindow(minutes * MINUTE_MS, hours)).toBe(true);
    expect(fitsInfomercialWindow(minutes * MINUTE_MS + 1, hours)).toBe(false);
  });
});
