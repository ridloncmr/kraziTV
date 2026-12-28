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
        show: ["found", "possible"],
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

  // Every mix of evidence near one mark, then near two marks crowding each other.
  // A moment is its offset from the first mark, its black, and its silence.
  describe("chapter marks with evidence near them", () => {
    type Placed = [offsetMs: number, blackMs: number, silenceMs: number | null];
    const place = ([offsetMs, blackMs, silenceMs]: Placed): BreakCandidate => ({
      instantMs: AT_MS + offsetMs,
      blackMs,
      silenceMs,
    });
    // A show and a movie weigh a mark's evidence the same way.
    const deriveBoth = (near: Placed[], markOffsets: number[]) => {
      const evidence = {
        candidates: near.map(place),
        chapters: markOffsets.map((offset) => mark(AT_MS + offset)),
      };
      const points = derive(evidence, SHOW);
      expect(derive(evidence, MOVIE)).toEqual(points);
      return points.map(({ instantMs, blackMs, silenceMs, origin, trust }) => ({
        at: [instantMs - AT_MS, blackMs, silenceMs],
        is: `${trust} ${origin}`,
      }));
    };
    const chapterAt = (...at: Placed) => ({ at, is: "trusted chapter" });
    const possibleAt = (...at: Placed) => ({ at, is: "possible found" });

    it.each<{
      name: string;
      near: Placed[];
      points: ReturnType<typeof deriveBoth>;
    }>([
      { name: "nothing", near: [], points: [chapterAt(0, 0, null)] },
      {
        name: "silence",
        near: [[2_900, 0, 500]],
        points: [chapterAt(0, 0, 500)],
      },
      {
        name: "black",
        near: [[2_900, 900, null]],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "a silent fade",
        near: [[2_900, 100, 500]],
        points: [chapterAt(2_900, 100, 500)],
      },
      {
        name: "black, and silence closer",
        near: [
          [1_400, 900, null],
          [400, 0, 350],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "silence, and black closer",
        near: [
          [400, 900, null],
          [1_400, 0, 350],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "a silent fade, and silence closer",
        near: [
          [2_900, 100, 500],
          [400, 0, 900],
        ],
        points: [chapterAt(2_900, 100, 500)],
      },
      {
        name: "a silent fade, and longer black closer",
        near: [
          [2_900, 100, 500],
          [0, 900, null],
        ],
        points: [possibleAt(0, 900, null), chapterAt(2_900, 100, 500)],
      },
      {
        name: "a silent fade, black, and silence",
        near: [
          [-1_000, 0, 900],
          [0, 800, 900],
          [2_900, 900, null],
        ],
        points: [chapterAt(0, 800, 900), possibleAt(2_900, 900, null)],
      },
      {
        name: "two silences, the shorter closer",
        near: [
          [400, 0, 350],
          [-2_000, 0, 800],
        ],
        points: [chapterAt(0, 0, 800)],
      },
      {
        name: "two blacks, the shorter closer",
        near: [
          [400, 100, null],
          [-2_000, 900, null],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "two silent fades, the shorter closer",
        near: [
          [400, 100, 900],
          [-2_000, 900, 400],
        ],
        points: [chapterAt(-2_000, 900, 400)],
      },
    ])("weighs one mark near $name", ({ near, points }) => {
      expect(deriveBoth(near, [0])).toEqual(points);
      expect(deriveBoth(near.toReversed(), [0])).toEqual(points);
    });

    // The second mark is 40 seconds after the first.
    it.each<{
      name: string;
      near: Placed[];
      points: ReturnType<typeof deriveBoth>;
    }>([
      {
        name: "nothing near either",
        near: [],
        points: [chapterAt(0, 0, null)],
      },
      {
        name: "silence near one",
        near: [[40_400, 0, 350]],
        points: [chapterAt(40_000, 0, 350)],
      },
      {
        name: "longer silence near the second",
        near: [
          [400, 0, 350],
          [40_400, 0, 500],
        ],
        points: [chapterAt(40_000, 0, 500)],
      },
      {
        name: "silence near one and black near the other",
        near: [
          [400, 0, 900],
          [41_000, 100, null],
        ],
        points: [chapterAt(40_000, 100, null)],
      },
      {
        name: "silence near one and a silent fade near the other",
        near: [
          [400, 0, 900],
          [41_000, 100, 350],
        ],
        points: [chapterAt(41_000, 100, 350)],
      },
      {
        name: "longer black near the second",
        near: [
          [400, 100, null],
          [41_000, 200, null],
        ],
        points: [chapterAt(40_000, 200, null)],
      },
      {
        name: "black near one and a shorter silent fade near the other",
        near: [
          [1_400, 900, null],
          [40_000, 200, 500],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "black near one and a longer silent fade near the other",
        near: [
          [1_400, 100, null],
          [40_000, 200, 500],
        ],
        points: [chapterAt(40_000, 200, 500)],
      },
      {
        name: "equal black, silent near the second only",
        near: [
          [1_400, 200, null],
          [400, 0, 900],
          [40_000, 200, 500],
        ],
        points: [chapterAt(40_000, 200, 500)],
      },
      {
        name: "black behind closer silence, and a shorter silent fade",
        near: [
          [1_400, 900, null],
          [400, 0, 350],
          [40_000, 200, 500],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "black behind closer, shorter black, and a silent fade",
        near: [
          [1_400, 900, null],
          [400, 100, null],
          [40_000, 200, 500],
        ],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "a longer silent fade near the second",
        near: [
          [400, 100, 900],
          [41_000, 200, 350],
        ],
        points: [chapterAt(41_000, 200, 350)],
      },
      {
        name: "a silent fade with longer black beside it, and a longer fade",
        near: [
          [0, 200, 500],
          [2_900, 900, null],
          [40_000, 300, 500],
        ],
        points: [possibleAt(2_900, 900, null), chapterAt(40_000, 300, 500)],
      },
    ])("weighs two crowded marks with $name", ({ near, points }) => {
      expect(deriveBoth(near, [0, 40_000])).toEqual(points);
      expect(deriveBoth(near.toReversed(), [40_000, 0])).toEqual(points);
    });

    // Four seconds apart, so evidence between them is near both.
    it.each<{
      name: string;
      near: Placed[];
      points: ReturnType<typeof deriveBoth>;
    }>([
      {
        name: "black",
        near: [[2_000, 900, null]],
        points: [chapterAt(0, 900, null)],
      },
      {
        name: "silence",
        near: [[2_000, 0, 500]],
        points: [chapterAt(0, 0, 500)],
      },
      {
        name: "a silent fade",
        near: [[2_000, 100, 500]],
        points: [chapterAt(2_000, 100, 500)],
      },
    ])("makes one point of two marks sharing $name", ({ near, points }) => {
      expect(deriveBoth(near, [0, 4_000])).toEqual(points);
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

  it("keeps a chapter in place with black from just inside the ignored start", () => {
    const edgeMs = 3 * MINUTE_MS;
    const dark = candidate(edgeMs - 1_000, { blackMs: 900 });
    const chapter = mark(edgeMs + 1_000);

    expect(
      derive({
        candidates: [dark, candidate(edgeMs + 40_000, { blackMs: 600 })],
        chapters: [chapter],
      }),
    ).toEqual([
      {
        ...dark,
        instantMs: chapter.startMs,
        chapter,
        origin: "chapter",
        trust: "trusted",
      },
    ]);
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
      const found = candidate(AT_MS, { blackMs: 500 });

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
      const first = candidate(AT_MS, { blackMs: 600, silenceMs: 5_000 });
      const middle = candidate(AT_MS + 60_000, { blackMs: 700 });
      const last = candidate(AT_MS + 120_000, { blackMs: 800 });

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

    it("gives an added point its best nearby evidence without moving or repeating it", () => {
      const fade = candidate(AT_MS - 2_500);

      expect(
        derive({
          candidates: [
            fade,
            candidate(AT_MS + 1_000, { blackMs: 0 }),
            candidate(AT_MS + 2_000, { blackMs: 500, silenceMs: null }),
          ],
          chapters: [mark(AT_MS + 1_000)],
          edits: { addedMs: [AT_MS] },
        }),
      ).toEqual([
        {
          ...fade,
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
