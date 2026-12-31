import type { BreakPoint } from "@krazitv/krazi-brain";
import type { BreakPoint as TrustedPoint } from "@krazitv/media";
import type { Kysely } from "kysely";

import { readItemBreaksWithin } from "../../../break-scan/persistence/read-item-breaks.js";
import { PREPARE_LEAD_MS } from "../../../channels/runtime/prepare-lead.js";
import type { DatabaseSchema } from "../../../database/schema/database-schema.js";

/**
 * Reads the instants where each program may hold a break, by media item, from
 * its trusted break points after the owner's edits. An item with none is left
 * out.
 */
export async function readProgramBreakPoints(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, BreakPoint[]>> {
  const items = await readItemBreaksWithin(trx, mediaItemIds);
  return new Map(
    [...items].flatMap(([id, { durationMs, breakPoints }]) => {
      const usable = toProgramBreakPoints(
        breakPoints.filter(({ trust }) => trust === "trusted"),
        durationMs ?? 0,
      );
      return usable.length > 0 ? [[id, usable]] : [];
    }),
  );
}

/**
 * Gives a program's trusted points as kraziBrain takes them. A break nearer
 * either end than the prepare lead would leave a piece of the program too short
 * to have the next item ready in time (ADR 0025), so the owner's own moves in to
 * the nearest instant that works, one past the end included, and a found one is
 * left out. A program too short to have such an instant holds none.
 */
export function toProgramBreakPoints(
  trusted: readonly Pick<
    TrustedPoint,
    "instantMs" | "origin" | "blackMs" | "silenceMs"
  >[],
  durationMs: number,
): BreakPoint[] {
  const [first, last] = [PREPARE_LEAD_MS, durationMs - PREPARE_LEAD_MS];
  if (last < first) return [];
  const byOffset = new Map<number, BreakPoint>();
  for (const { instantMs, origin, blackMs, silenceMs } of trusted) {
    const offsetMs = Math.min(Math.max(instantMs, first), last);
    if (origin === "owner") {
      byOffset.set(offsetMs, { offsetMs, evidence: "owner" });
    } else if (offsetMs === instantMs && !byOffset.has(offsetMs)) {
      const isPause = blackMs > 0 || silenceMs !== null;
      byOffset.set(offsetMs, {
        offsetMs,
        evidence: isPause ? "black_or_silence" : "chapter_mark",
      });
    }
  }
  return [...byOffset.values()];
}
