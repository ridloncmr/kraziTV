import { describe, expect, it } from "vitest";

import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import { toSourceFactColumns, toSourceFacts } from "./source-fact-columns.js";

const { video, audio } = PROBE_RESULT;

describe("source fact columns", () => {
  it.each([
    ["picture and sound", { video, audio }],
    ["sound only", { video: null, audio }],
    ["picture only", { video, audio: null }],
    ["neither block readable", { video: null, audio: null }],
    [
      "every optional fact unknown",
      {
        video: video && {
          ...video,
          profile: null,
          level: null,
          sampleAspectRatio: null,
          fieldOrder: null,
          fieldOrderSource: null,
          frameRate: null,
        },
        audio: audio && { ...audio, channelLayout: null },
      },
    ],
  ])("reads back the facts it stored for %s", (_, facts) => {
    expect(toSourceFacts(toSourceFactColumns(facts))).toEqual(facts);
  });

  it("reads null for an item no scan has recorded facts for", () => {
    const unscanned = {
      ...toSourceFactColumns({ video: null, audio: null }),
      source_facts_version: null,
    };
    expect(toSourceFacts(unscanned)).toBeNull();
  });
});
