import { describe, expect, it } from "vitest";

import { fillerSignalItem } from "../../../testing/filler-signal-item.js";
import { programSignalItem } from "../../../testing/program-signal-item.js";
import { standInCard } from "./stand-in-card.js";

describe("standInCard", () => {
  it("covers a program's media and black tail together, since the next commit truncates the rest", () => {
    expect(
      standInCard(
        programSignalItem({
          mediaOffsetMs: 5_000,
          playDurationMs: 1_500,
          blackTailMs: 250,
          startsAt: 1_000,
        }),
      ),
    ).toEqual({
      kind: "filler",
      channelId: "channel-1",
      message: "Programming offline",
      startsAt: 1_000,
      airtimeMs: 1_750,
    });
  });

  it("covers filler's airtime without its promise of when programming resumes", () => {
    expect(
      standInCard(fillerSignalItem({ airtimeMs: 4_000, startsAt: 2_000 })),
    ).toEqual({
      kind: "filler",
      channelId: "channel-1",
      message: "Programming offline",
      startsAt: 2_000,
      airtimeMs: 4_000,
    });
  });
});
