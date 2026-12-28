import { describe, expect, it } from "vitest";

import { hasChanged, isUnchanged } from "./compare-file-stamps.js";

const STAMP = { fileSize: 700, fileModifiedAt: 1_600 };
const UNKNOWN = { fileSize: null, fileModifiedAt: null };

describe("comparing file stamps", () => {
  it.each([
    ["the same state", STAMP, { ...STAMP }, "unchanged"],
    ["another size", STAMP, { ...STAMP, fileSize: 900 }, "changed"],
    ["another time", STAMP, { ...STAMP, fileModifiedAt: 2_600 }, "changed"],
    ["an unknown earlier state", UNKNOWN, STAMP, "neither"],
    ["an unknown later state", STAMP, UNKNOWN, "neither"],
    ["two unknown states", UNKNOWN, UNKNOWN, "neither"],
  ])("answers for %s", (_, earlier, now, answer) => {
    expect(isUnchanged(earlier, now)).toBe(answer === "unchanged");
    expect(hasChanged(earlier, now)).toBe(answer === "changed");
  });
});
