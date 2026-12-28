import { describe, expect, it } from "vitest";

import { promoWhen } from "./promo-when.js";

// Chicago is UTC-6 in winter, so its local date and the UTC date differ all
// evening. 2027-01-04 is a Monday.
const TIME_ZONE = "America/Chicago";

/** Words a show airing at one Chicago instant for a promo at another. */
function when(promo: string, airing: string, isNext = false): string {
  return promoWhen({
    promoStartsAt: Date.parse(promo),
    advertisedStartsAt: Date.parse(airing),
    isNext,
    timeZone: TIME_ZONE,
  });
}

describe("when a promo's show airs", () => {
  it("says Next for the next program, whatever its time", () => {
    expect(
      when("2027-01-04T19:15:00-06:00", "2027-01-04T20:00:00-06:00", true),
    ).toBe("Next");
  });

  it("says a promo with no advertised start is only on kraziTV", () => {
    expect(
      promoWhen({
        promoStartsAt: Date.parse("2027-01-04T19:15:00-06:00"),
        advertisedStartsAt: null,
        isNext: false,
        timeZone: TIME_ZONE,
      }),
    ).toBe("Only on kraziTV");
  });

  it.each([
    ["2:00 PM", "2027-01-04T14:00:00-06:00", "Today at 2:00 PM"],
    ["5:59 PM", "2027-01-04T17:59:00-06:00", "Today at 5:59 PM"],
    ["6:00 PM", "2027-01-04T18:00:00-06:00", "Tonight at 6:00"],
    ["midnight", "2027-01-05T00:00:00-06:00", "Tonight at 12:00"],
    ["4:59 AM", "2027-01-05T04:59:00-06:00", "Tonight at 4:59"],
    ["5:00 AM", "2027-01-05T05:00:00-06:00", "Tomorrow at 5:00 AM"],
    ["8:00 PM", "2027-01-05T20:00:00-06:00", "Tomorrow at 8:00 PM"],
    ["two days on", "2027-01-06T00:00:00-06:00", "Wednesday at 12:00 AM"],
  ])("words %s from a Monday morning promo", (_name, airing, words) => {
    expect(when("2027-01-04T09:00:00-06:00", airing)).toBe(words);
  });

  it("names the weekday two days away", () => {
    expect(when("2027-01-06T21:00:00-06:00", "2027-01-08T20:00:00-06:00")).toBe(
      "Friday at 8:00 PM",
    );
  });

  it("means the night in progress when the promo airs before 5 AM", () => {
    const promo = "2027-01-05T01:00:00-06:00";
    expect(when(promo, "2027-01-05T03:00:00-06:00")).toBe("Tonight at 3:00");
    expect(when(promo, "2027-01-05T05:00:00-06:00")).toBe("Today at 5:00 AM");
    expect(when(promo, "2027-01-05T20:00:00-06:00")).toBe("Tonight at 8:00");
    // "Tonight at 2:00" here would promise a show an hour away.
    expect(when(promo, "2027-01-06T02:00:00-06:00")).toBe(
      "Tomorrow at 2:00 AM",
    );
    // From 5 AM that same airing belongs to the coming night.
    expect(when("2027-01-05T05:00:00-06:00", "2027-01-06T02:00:00-06:00")).toBe(
      "Tonight at 2:00",
    );
  });

  it("changes a promo's words when it airs past midnight", () => {
    const airing = "2027-01-05T20:00:00-06:00";
    expect(when("2027-01-04T23:59:50-06:00", airing)).toBe(
      "Tomorrow at 8:00 PM",
    );
    expect(when("2027-01-05T00:00:05-06:00", airing)).toBe("Tonight at 8:00");
  });

  it("counts calendar days, not 24 hours, across daylight-saving changes", () => {
    // 2027-03-14 has 23 hours in Chicago and 2027-11-07 has 25.
    expect(when("2027-03-13T23:30:00-06:00", "2027-03-15T00:15:00-05:00")).toBe(
      "Monday at 12:15 AM",
    );
    expect(when("2027-03-14T00:30:00-06:00", "2027-03-14T18:00:00-05:00")).toBe(
      "Tonight at 6:00",
    );
    expect(when("2027-11-07T00:15:00-05:00", "2027-11-07T23:45:00-06:00")).toBe(
      "Tonight at 11:45",
    );
  });

  it("reads both instants in the programming timezone", () => {
    const promoStartsAt = Date.parse("2027-01-04T15:00:00Z");
    const advertisedStartsAt = Date.parse("2027-01-05T02:00:00Z");
    const words = (timeZone: string) =>
      promoWhen({ promoStartsAt, advertisedStartsAt, isNext: false, timeZone });
    expect(words("America/Chicago")).toBe("Tonight at 8:00");
    expect(words("Asia/Tokyo")).toBe("Today at 11:00 AM");
  });
});
