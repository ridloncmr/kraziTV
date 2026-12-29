import { describe, expect, it } from "vitest";

import type { BreakCandidate, BreakPointEdit } from "../contracts.js";
import { deriveBreakPoints } from "./derive-break-points.js";
import { editBreakPoints } from "./edit-break-points.js";

const MINUTE = 60_000;
const FACTS = { durationMs: 120 * MINUTE, isMovie: false };
const PLACE = 20 * MINUTE;
const FAR = 60 * MINUTE;

/** A silent fade to black, which a break may use. */
const fade = (instantMs: number): BreakCandidate => ({
  instantMs,
  blackMs: 1_000,
  silenceMs: 1_000,
});

/** One file's breaks, edited and checked as the owner and kraziTV do. */
function file(
  foundMs: readonly number[] = [],
  marksMs: readonly number[] = [],
) {
  const chapters = marksMs.map((startMs) => ({ startMs, title: null }));
  let candidates = foundMs.map(fade);
  let edits: ReturnType<typeof editBreakPoints> = {
    addedMs: [],
    removedMs: [],
  };
  return {
    edit(...wanted: BreakPointEdit[]) {
      for (const one of wanted) {
        edits = editBreakPoints({ candidates, chapters, edits }, one);
        // Storage has room for one of the two at an instant.
        const both = [...edits.addedMs, ...edits.removedMs];
        expect(new Set(both).size).toBe(both.length);
      }
    },
    check(found: readonly BreakCandidate[]) {
      candidates = [...found];
    },
    undoAll() {
      edits = { addedMs: [], removedMs: [] };
    },
    points: () =>
      deriveBreakPoints(
        { candidates, chapters, edits: { ...edits, noBreaks: false } },
        FACTS,
      ).map(({ instantMs, origin }) => [instantMs, origin]),
  };
}

describe("editBreakPoints", () => {
  const NEIGHBOR = PLACE + 1_000;

  it.each([
    { name: "near it", toMs: PLACE },
    { name: "exactly onto it", toMs: NEIGHBOR },
    // The check below finds it within 3 seconds.
    { name: "just out of its reach", toMs: NEIGHBOR - 3_100 },
  ])(
    "gives back a found break another was moved $name, then on",
    ({ toMs }) => {
      const { edit, check, points } = file([10 * MINUTE, NEIGHBOR]);
      edit({ kind: "move", fromMs: 10 * MINUTE, toMs });
      check([fade(10 * MINUTE + 200), fade(NEIGHBOR - 200)]);
      expect(points()).toEqual([[toMs, "owner"]]);

      edit({ kind: "move", fromMs: toMs, toMs: 10 * MINUTE });

      expect(points()).toEqual([
        [10 * MINUTE, "owner"],
        [NEIGHBOR - 200, "found"],
      ]);
    },
  );

  it("gives back a chapter's break another was moved past", () => {
    const { edit, points } = file([], [NEIGHBOR]);
    edit(
      { kind: "add", instantMs: PLACE },
      { kind: "move", fromMs: PLACE, toMs: FAR },
    );

    expect(points()).toEqual([
      [NEIGHBOR, "chapter"],
      [FAR, "owner"],
    ]);
  });

  it.each<{ name: string; edits: BreakPointEdit[] }>([
    { name: "accepted", edits: [{ kind: "add", instantMs: PLACE }] },
    {
      name: "moved a little",
      edits: [
        { kind: "move", fromMs: PLACE, toMs: PLACE + 1_000 },
        { kind: "move", fromMs: PLACE + 1_000, toMs: PLACE },
      ],
    },
    {
      name: "removed and added back",
      edits: [
        { kind: "remove", instantMs: PLACE },
        { kind: "add", instantMs: PLACE },
      ],
    },
    {
      name: "removed, with another moved onto its place",
      edits: [
        { kind: "remove", instantMs: PLACE },
        { kind: "add", instantMs: 40 * MINUTE },
        { kind: "move", fromMs: 40 * MINUTE, toMs: PLACE },
      ],
    },
  ])("never brings back a break that was $name, then moved on", ({ edits }) => {
    const { edit, check, points } = file([PLACE]);
    edit(...edits);
    check([fade(PLACE + 200)]);

    edit({ kind: "move", fromMs: PLACE, toMs: FAR });

    expect(points()).toEqual([[FAR, "owner"]]);
    check([fade(PLACE - 200)]);
    expect(points()).toEqual([[FAR, "owner"]]);
  });

  it("takes what is first found at the owner's place for the owner's break", () => {
    const { edit, check, points } = file();
    edit({ kind: "add", instantMs: PLACE });
    check([fade(PLACE + 200)]);

    edit({ kind: "move", fromMs: PLACE, toMs: FAR });

    expect(points()).toEqual([[FAR, "owner"]]);
  });

  it("takes no moment that is only silent for a break to give back", () => {
    const { edit, check, points } = file();
    check([{ ...fade(NEIGHBOR), blackMs: 0 }]);
    edit({ kind: "add", instantMs: PLACE });
    check([fade(PLACE + 200)]);

    edit({ kind: "move", fromMs: PLACE, toMs: FAR });

    expect(points()).toEqual([[FAR, "owner"]]);
  });

  it("agrees with what the owner meant over random edits and checks", () => {
    for (let seed = 1; seed <= 500; seed += 1) actAtRandom(seed);
  });
});

/** A pause of the show, wherever the last check put it. */
interface Pause {
  usualMs: number;
  atMs: number;
  origin: "found" | "chapter";
  isTrusted: boolean;
  isKnown: boolean;
  /** Whether the owner moved it, removed it, or made it their own. */
  isSettled: boolean;
}

/**
 * Edits and checks one file at random, and after each step compares its breaks
 * with a model that remembers what the owner did to each pause. The pauses are
 * far enough apart that none hides another, so only the owner's breaks do.
 */
function actAtRandom(seed: number) {
  // A Lehmer generator, the same on every run.
  let state = seed * 7_919;
  const below = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
  const pick = <T>(from: readonly T[]) => from[below(from.length)];
  const jitter = () => below(401) - 200;

  const pauses = Array.from({ length: 8 }, (_, index): Pause => {
    const usualMs = (10 + index * 5) * MINUTE;
    const origin = index % 4 === 3 ? "chapter" : "found";
    return {
      usualMs,
      atMs: usualMs,
      origin,
      isTrusted: index % 4 !== 2,
      isKnown: origin === "chapter" || index % 4 === 0,
      isSettled: false,
    };
  });
  const owners = new Set<number>();
  const { edit, check, undoAll, points } = file(
    [],
    pauses
      .filter(({ origin }) => origin === "chapter")
      .map(({ usualMs }) => usualMs),
  );
  const isNear = (distanceMs: number, atMs: number) => (pause: Pause) =>
    Math.abs(pause.atMs - atMs) <= distanceMs;
  const checkAgain = () => {
    const found = pauses.filter(({ origin }) => origin === "found");
    for (const pause of found) {
      pause.atMs = pause.usualMs + jitter();
      pause.isKnown ||= below(3) === 0;
    }
    check(
      found
        .filter(({ isKnown }) => isKnown)
        .map(({ atMs, isTrusted }) => ({
          ...fade(atMs),
          silenceMs: isTrusted ? 1_000 : null,
        })),
    );
  };
  /** Settles what is at a place; a pause not found yet is there all the same. */
  const settle = (affected: readonly Pause[]) => {
    for (const pause of affected) pause.isSettled = true;
  };
  /** Where a break could be put: on a pause, near one, or far from all. */
  const somewhere = () => {
    const pause = pick(pauses)!;
    const distances = [0, 1, below(2_000), -below(2_000), 90_000 + jitter()];
    // Out of reach now, but the next check may bring it closer.
    if (pause.isKnown) distances.push(3_100, -3_100);
    return pause.atMs + pick(distances)!;
  };
  const shown = () => [
    ...[...owners].map((atMs) => [atMs, "owner"] as const),
    ...pauses
      .filter(
        ({ atMs, isTrusted, isKnown, isSettled }) =>
          isKnown &&
          !isSettled &&
          ![...owners].some(
            (own) => Math.abs(own - atMs) <= (isTrusted ? MINUTE : 3_000),
          ),
      )
      .map(({ atMs, origin }) => [atMs, origin] as const),
  ];
  /** A break of the owner's now stands here, over anything found here later. */
  const own = (atMs: number) => {
    owners.add(atMs);
    settle(pauses.filter((one) => !one.isKnown && isNear(3_000, atMs)(one)));
  };

  checkAgain();
  const steps: string[] = [];
  for (let step = 0; step < 40; step += 1) {
    const kind = pick([
      "add",
      "move",
      "move",
      "move",
      "remove",
      "check",
      "undo",
    ]);
    const [fromMs, origin] = pick(shown()) ?? [0, undefined];
    if (kind === "check") {
      steps.push("check");
      checkAgain();
    } else if (kind === "undo") {
      if (below(4) > 0) continue;
      steps.push("undo");
      undoAll();
      owners.clear();
      for (const pause of pauses) pause.isSettled = false;
    } else if (kind === "add") {
      const instantMs = somewhere();
      steps.push(`add ${instantMs}`);
      edit({ kind, instantMs });
      own(instantMs);
      settle(pauses.filter((one) => one.isKnown && one.atMs === instantMs));
    } else if (origin !== undefined) {
      const affected = pauses.filter(isNear(3_000, fromMs));
      if (kind === "remove") {
        // Whether a removal reaches this one depends on the next check.
        const isOnEdge = pauses.some(isNear(3_500, fromMs)) && !affected[0];
        if (isOnEdge || (affected[0] && !isNear(2_600, fromMs)(affected[0])))
          continue;
        steps.push(`remove ${fromMs}`);
        edit({ kind, instantMs: fromMs });
        settle(affected);
        owners.delete(fromMs);
      } else {
        const toMs = somewhere();
        steps.push(`move ${fromMs} to ${toMs}`);
        edit({ kind: "move", fromMs, toMs });
        if (origin !== "owner") settle(affected);
        owners.delete(fromMs);
        own(toMs);
      }
    }
    expect(points(), `seed ${seed}: ${steps.join(", ")}`).toEqual(
      shown().toSorted(([a], [b]) => a - b),
    );
  }
}
