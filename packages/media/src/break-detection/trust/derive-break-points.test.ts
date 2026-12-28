import { describe, expect, it } from "vitest";

import type { BreakCandidate, BreakEvidence } from "../contracts.js";
import { deriveBreakPoints } from "./derive-break-points.js";

const MINUTE_MS = 60_000;
const AT_MS = 40 * MINUTE_MS;
const SHOW = { durationMs: 90 * MINUTE_MS, isMovie: false };
const MOVIE = { ...SHOW, isMovie: true };

// Black and silent for a second, unless told otherwise.
const candidate = (
  instantMs: number,
  evidence: Partial<BreakCandidate> = {},
): BreakCandidate => ({
  instantMs,
  blackMs: 1_000,
  silenceMs: 1_000,
  ...evidence,
});
const mark = (startMs: number) => ({ startMs, title: "Act Two" });
const NO_EDITS = { addedMs: [], removedMs: [], noBreaks: false };

// Derives the points of a file with only this evidence.
const derive = (
  {
    edits,
    ...evidence
  }: Partial<Omit<BreakEvidence, "edits">> & {
    edits?: Partial<BreakEvidence["edits"]>;
  },
  facts = SHOW,
) =>
  deriveBreakPoints(
    {
      candidates: [],
      chapters: [],
      ...evidence,
      edits: { ...NO_EDITS, ...edits },
    },
    facts,
  );
// Reduces points to what most rules decide.
const summary = (points: ReturnType<typeof derive>) =>
  points.map(({ instantMs, origin, trust }) => [instantMs, origin, trust]);

describe("deriveBreakPoints", () => {
  describe("the trust table", () => {
    const silent = { blackMs: 0 };
    const dark = { silenceMs: null };
    it.each([
      {
        name: "set by the owner",
        evidence: { edits: { addedMs: [AT_MS] } },
        show: ["owner", "trusted"],
        movie: ["owner", "trusted"],
      },
      {
        name: "0.5 s of black with silence",
        evidence: { candidates: [candidate(AT_MS, { blackMs: 500 })] },
        show: ["found", "trusted"],
        movie: ["found", "trusted"],
      },
      {
        name: "shorter black with silence",
        evidence: { candidates: [candidate(AT_MS, { blackMs: 499 })] },
        show: ["found", "trusted"],
        movie: ["found", "possible"],
      },
      {
        name: "a chapter with black near it",
        evidence: {
          candidates: [candidate(AT_MS + 3_000, dark)],
          chapters: [mark(AT_MS)],
        },
        show: ["chapter", "trusted"],
        movie: ["chapter", "trusted"],
      },
      {
        name: "a chapter with silence near it",
        evidence: {
          candidates: [candidate(AT_MS - 3_000, silent)],
          chapters: [mark(AT_MS)],
        },
        show: ["chapter", "trusted"],
        movie: ["chapter", "trusted"],
      },
      {
        name: "a chapter alone",
        evidence: { chapters: [mark(AT_MS)] },
        show: ["chapter", "trusted"],
        movie: ["chapter", "trusted"],
      },
      {
        name: "black alone",
        evidence: { candidates: [candidate(AT_MS, dark)] },
        show: ["found", "possible"],
        movie: ["found", "possible"],
      },
      {
        name: "silence alone",
        evidence: { candidates: [candidate(AT_MS, silent)] },
        show: undefined,
        movie: undefined,
      },
    ])("judges $name", ({ evidence, show, movie }) => {
      expect(summary(derive(evidence, SHOW))).toEqual(
        show ? [[AT_MS, ...show]] : [],
      );
      expect(summary(derive(evidence, MOVIE))).toEqual(
        movie ? [[AT_MS, ...movie]] : [],
      );
    });
  });

  it("keeps each point's evidence, and takes no chapter over 3 seconds away", () => {
    const near = mark(AT_MS + 2_000);
    const far = mark(AT_MS + 10 * MINUTE_MS + 3_001);
    const dark = { silenceMs: null };

    expect(
      derive({
        candidates: [candidate(AT_MS), candidate(AT_MS + 10 * MINUTE_MS, dark)],
        chapters: [near, far],
      }),
    ).toEqual([
      {
        ...candidate(AT_MS),
        chapter: near,
        origin: "chapter",
        trust: "trusted",
      },
      {
        ...candidate(AT_MS + 10 * MINUTE_MS, dark),
        chapter: null,
        origin: "found",
        trust: "possible",
      },
      {
        instantMs: far.startMs,
        blackMs: 0,
        silenceMs: null,
        chapter: far,
        origin: "chapter",
        trust: "trusted",
      },
    ]);
  });

  describe("a chapter mark with evidence near it", () => {
    const chapter = mark(AT_MS);

    it("moves to a moment both black and silent", () => {
      const fade = candidate(AT_MS + 2_900, { blackMs: 100 });

      expect(derive({ candidates: [fade], chapters: [chapter] })).toEqual([
        { ...fade, chapter, origin: "chapter", trust: "trusted" },
      ]);
    });

    it.each([
      { name: "silence", evidence: { blackMs: 0, silenceMs: 500 } },
      { name: "black", evidence: { blackMs: 900, silenceMs: null } },
    ])("stays put beside $name alone, and keeps it", ({ evidence }) => {
      expect(
        derive({
          candidates: [candidate(AT_MS + 2_900, evidence)],
          chapters: [chapter],
        }),
      ).toEqual([
        {
          instantMs: AT_MS,
          ...evidence,
          chapter,
          origin: "chapter",
          trust: "trusted",
        },
      ]);
    });

    it("lends no trust to longer black with sound once it has a silent fade", () => {
      expect(
        summary(
          derive({
            candidates: [
              candidate(AT_MS, { blackMs: 800, silenceMs: 900 }),
              candidate(AT_MS + 2_900, { blackMs: 900, silenceMs: null }),
            ],
            chapters: [chapter],
          }),
        ),
      ).toEqual([
        [AT_MS, "chapter", "trusted"],
        [AT_MS + 2_900, "found", "possible"],
      ]);
    });
  });

  it.each([
    { name: "3 minutes of a show", facts: SHOW, edgeMs: 3 * MINUTE_MS },
    { name: "15 minutes of a movie", facts: MOVIE, edgeMs: 15 * MINUTE_MS },
  ])("finds nothing in the first or last $name", ({ facts, edgeMs }) => {
    const endMs = facts.durationMs - edgeMs;

    expect(
      summary(
        derive(
          {
            candidates: [edgeMs, edgeMs + 1, endMs - 1, endMs].map((instant) =>
              candidate(instant),
            ),
            chapters: [mark(edgeMs - 1), mark(endMs + 1)],
          },
          facts,
        ),
      ),
    ).toEqual([
      [edgeMs + 1, "found", "trusted"],
      [endMs - 1, "found", "trusted"],
    ]);
  });

  it("keeps a chapter whose only black falls in the ignored start", () => {
    const edgeMs = 3 * MINUTE_MS;

    expect(
      summary(
        derive({
          candidates: [candidate(edgeMs - 1_000)],
          chapters: [mark(edgeMs + 1_000)],
        }),
      ),
    ).toEqual([[edgeMs + 1_000, "chapter", "trusted"]]);
  });

  it("takes evenly spaced chapters as no evidence", () => {
    expect(
      summary(
        derive({
          candidates: [candidate(20 * MINUTE_MS, { silenceMs: null })],
          chapters: [0, 10, 20, 30].map((minute) => mark(minute * MINUTE_MS)),
        }),
      ),
    ).toEqual([[20 * MINUTE_MS, "found", "possible"]]);
  });

  describe("trusted points close together", () => {
    it("replaces a lone chapter 40 seconds from a black and silent point, not 90", () => {
      const found = candidate(AT_MS, { blackMs: 100 });

      expect(
        summary(
          derive({ candidates: [found], chapters: [mark(AT_MS + 40_000)] }),
        ),
      ).toEqual([[AT_MS, "found", "trusted"]]);
      expect(
        summary(
          derive({ candidates: [found], chapters: [mark(AT_MS + 90_000)] }),
        ),
      ).toEqual([
        [AT_MS, "found", "trusted"],
        [AT_MS + 90_000, "chapter", "trusted"],
      ]);
    });

    it("keeps a chapter beside a possible point", () => {
      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS, { silenceMs: null })],
            chapters: [mark(AT_MS + 40_000)],
          }),
        ),
      ).toEqual([
        [AT_MS, "found", "possible"],
        [AT_MS + 40_000, "chapter", "trusted"],
      ]);
    });

    it("keeps the longer black, and a point crowded only by one that lost", () => {
      const first = candidate(AT_MS, { blackMs: 200, silenceMs: 5_000 });
      const middle = candidate(AT_MS + 60_000, { blackMs: 300 });
      const last = candidate(AT_MS + 120_000, { blackMs: 400 });

      expect(summary(derive({ candidates: [first, middle] }))).toEqual([
        [middle.instantMs, "found", "trusted"],
      ]);
      expect(summary(derive({ candidates: [first, middle, last] }))).toEqual([
        [first.instantMs, "found", "trusted"],
        [last.instantMs, "found", "trusted"],
      ]);
    });

    it("breaks a tie by the longer silence, then the earlier point", () => {
      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS + 30_000, { blackMs: 0 })],
            chapters: [mark(AT_MS), mark(AT_MS + 30_000)],
          }),
        ),
      ).toEqual([[AT_MS + 30_000, "chapter", "trusted"]]);
      expect(
        summary(derive({ chapters: [mark(AT_MS), mark(AT_MS + 30_000)] })),
      ).toEqual([[AT_MS, "chapter", "trusted"]]);
    });
  });

  describe("the owner's edits", () => {
    it("trusts every added point, even in the ignored start or close together", () => {
      expect(
        summary(derive({ edits: { addedMs: [AT_MS + 10_000, AT_MS, 1_000] } })),
      ).toEqual([
        [1_000, "owner", "trusted"],
        [AT_MS, "owner", "trusted"],
        [AT_MS + 10_000, "owner", "trusted"],
      ]);
    });

    it("gives an added point nearby evidence without moving or repeating it", () => {
      const dark = candidate(AT_MS + 2_000, { silenceMs: null });

      expect(
        derive({
          candidates: [candidate(AT_MS - 2_500), dark],
          chapters: [mark(AT_MS + 1_000)],
          edits: { addedMs: [AT_MS] },
        }),
      ).toEqual([
        {
          ...dark,
          instantMs: AT_MS,
          chapter: mark(AT_MS + 1_000),
          origin: "owner",
          trust: "trusted",
        },
      ]);
    });

    it("keeps an added point over a longer black close to it", () => {
      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS + 40_000)],
            edits: { addedMs: [AT_MS] },
          }),
        ),
      ).toEqual([[AT_MS, "owner", "trusted"]]);
    });

    it("never brings back a removed point found a little to one side", () => {
      const edits = { removedMs: [AT_MS] };

      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS + 200)],
            chapters: [mark(AT_MS - 3_000)],
            edits,
          }),
        ),
      ).toEqual([]);
      expect(
        summary(derive({ candidates: [candidate(AT_MS + 3_001)], edits })),
      ).toEqual([[AT_MS + 3_001, "found", "trusted"]]);
    });

    it("takes no evidence from a chapter that was removed", () => {
      const dark = candidate(AT_MS + 5_000, { silenceMs: null });

      expect(
        summary(
          derive({
            candidates: [dark],
            chapters: [mark(AT_MS + 2_500)],
            edits: { removedMs: [AT_MS] },
          }),
        ),
      ).toEqual([[dark.instantMs, "found", "possible"]]);
    });

    it("keeps a moved point although it lands near where it was removed", () => {
      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS)],
            edits: { removedMs: [AT_MS], addedMs: [AT_MS + 1_000] },
          }),
        ),
      ).toEqual([[AT_MS + 1_000, "owner", "trusted"]]);
    });

    it("returns to a chapter when the point that replaced it is removed", () => {
      expect(
        summary(
          derive({
            candidates: [candidate(AT_MS)],
            chapters: [mark(AT_MS + 40_000)],
            edits: { removedMs: [AT_MS] },
          }),
        ),
      ).toEqual([[AT_MS + 40_000, "chapter", "trusted"]]);
    });

    it("gives no points at all for a file the owner keeps whole", () => {
      expect(
        derive({
          candidates: [candidate(AT_MS)],
          chapters: [mark(20 * MINUTE_MS)],
          edits: { noBreaks: true, addedMs: [30 * MINUTE_MS] },
        }),
      ).toEqual([]);
    });
  });
});
