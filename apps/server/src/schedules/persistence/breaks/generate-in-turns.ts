import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import {
  type BreakPoint,
  generateProgramming,
  type GenerateProgrammingOptions,
  type ProgrammingResult,
  programmingSteps,
} from "@krazitv/krazi-brain";

/** How long generation runs before every stream on the event loop gets a turn. */
const TURN_MS = 25;

/**
 * How many programs' break points one read takes. Reading and weighing them
 * holds the event loop, some 0.1 ms each.
 */
const PROGRAMS_PER_READ = 100;

/**
 * Generates as `generateProgramming` does, giving the event loop a turn every so
 * often and reading each program's break points before its breaks are planned.
 * They are read many programs at a time: the programs a run without breaks would
 * air are nearly all the ones a run with them does, and one that is not is read
 * when it comes up.
 */
export async function generateInTurns(
  options: GenerateProgrammingOptions,
  readBreakPoints: (
    mediaItemIds: readonly string[],
  ) => Promise<ReadonlyMap<string, readonly BreakPoint[]>>,
): Promise<ProgrammingResult> {
  if (options.breaks === undefined) return generateProgramming(options);
  const breakPoints = new Map(options.breaks.breakPoints);
  const steps = programmingSteps({
    ...options,
    breaks: { ...options.breaks, breakPoints },
  });
  let expected: string[] | undefined;
  let turnStartedAt = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    if (!breakPoints.has(step.value)) {
      expected = (expected ?? listExpectedPrograms(options)).filter(
        (id) => !breakPoints.has(id) && id !== step.value,
      );
      const ids = [step.value, ...expected.slice(0, PROGRAMS_PER_READ - 1)];
      const read = await readBreakPoints(ids);
      for (const id of ids) breakPoints.set(id, read.get(id) ?? []);
    }
    if (performance.now() - turnStartedAt < TURN_MS) continue;
    await yieldToEventLoop();
    turnStartedAt = performance.now();
  }
}

/** Lists each file the same run would air without breaks, soonest first. */
function listExpectedPrograms(options: GenerateProgrammingOptions): string[] {
  const run = generateProgramming({
    ...options,
    breaks: undefined,
    createBlockId: () => "expected",
  });
  return run.kind === "generated"
    ? [...new Set(run.entries.map(({ mediaItemId }) => mediaItemId))]
    : [];
}
