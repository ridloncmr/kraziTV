import { describe, expect, it } from "vitest";

import { idetReport } from "../../testing/idet-report.js";
import { parseIdetOutput } from "./parse-idet-output.js";

describe("parseIdetOutput", () => {
  it.each<[string, Parameters<typeof idetReport>, string | null]>([
    ["mostly top field first", [90, 0, 5, 5], "interlaced"],
    ["mostly bottom field first", [0, 90, 5, 5], "interlaced"],
    ["the two field orders together", [30, 30, 40, 0], "interlaced"],
    ["interlaced but mostly undetermined", [2, 0, 1, 97], "interlaced"],
    ["mostly progressive", [5, 0, 90, 5], "progressive"],
    ["just under half undetermined", [0, 0, 51, 49], "progressive"],
    ["exactly half undetermined", [0, 0, 50, 50], null],
    ["a tie", [25, 25, 50, 0], null],
    ["all undetermined", [0, 0, 0, 90], null],
    ["no frames", [0, 0, 0, 0], null],
  ])("judges %s", (_, counts, expected) => {
    expect(parseIdetOutput(idetReport(...counts))?.fieldOrder).toBe(expected);
  });

  it.each<[string, Parameters<typeof idetReport>, boolean]>([
    ["one top-field-first frame", [1, 0, 90, 0], true],
    ["one bottom-field-first frame", [0, 1, 90, 0], true],
    ["no interlaced frame", [0, 0, 90, 5], false],
  ])("tells whether it saw interlacing, given %s", (_, counts, expected) => {
    expect(parseIdetOutput(idetReport(...counts))?.sawInterlacing).toBe(
      expected,
    );
  });

  it("reads the last report, after the empty one of an unused filter", () => {
    expect(
      parseIdetOutput(idetReport(0, 0, 0, 0) + idetReport(90, 0, 0, 0))
        ?.fieldOrder,
    ).toBe("interlaced");
  });

  it("reports nothing judged when idet printed no counts", () => {
    expect(parseIdetOutput("Input #0, avi, from 'a.avi':\n")).toBeUndefined();
  });
});
