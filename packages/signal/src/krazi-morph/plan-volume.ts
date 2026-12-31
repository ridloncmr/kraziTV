import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type { Decision } from "./contracts.js";

/**
 * How loud a show or clip not measured is taken to be, and what a clip
 * is matched to where no one show is around it: the level ATSC A/85, the US
 * recommended practice, sets for television. A show aired from its file may be
 * mixed louder or quieter.
 */
const TYPICAL_LUFS = -24;

/**
 * The most a clip is raised. Chosen, not measured: it lifts a clip as quiet as
 * -36 LUFS to the typical level, and below that a file holds little but its
 * own noise. Nothing limits how far a clip is lowered, which adds no noise.
 */
const MAX_RAISE_DB = 12;

/**
 * Works out the one gain that airs a clip as loud as the show around it. A
 * program, or an item with no sound of its own, is left as it is.
 */
export function planVolume(item: SignalPlayoutItem): Decision<number> {
  if (item.kind === "off_air" || item.clipLoudness === null || !item.hasAudio) {
    return { value: 0, reasons: [] };
  }
  const { ownLufs, programLufs } = item.clipLoudness;
  if (ownLufs === null) {
    // It may be far louder than typical, so it is only ever lowered: never
    // raised to a loud show, but still brought down for a quiet one.
    const gainDb = Math.min(
      0,
      toTenth((programLufs ?? TYPICAL_LUFS) - TYPICAL_LUFS),
    );
    return {
      value: gainDb,
      reasons: [{ rule: "unmeasured_clip_volume", gainDb }],
    };
  }
  const gainDb = levelingGainDb(ownLufs, programLufs);
  return {
    value: gainDb,
    reasons: [
      {
        rule: "clip_volume",
        follows: programLufs === null ? "typical" : "show",
        gainDb,
      },
    ],
  };
}

/**
 * The gain that takes measured sound to a show's loudness, or to the typical
 * one where no show is around it: null.
 */
export function levelingGainDb(
  ownLufs: number,
  programLufs: number | null,
): number {
  return Math.min(
    MAX_RAISE_DB,
    toTenth((programLufs ?? TYPICAL_LUFS) - ownLufs),
  );
}

/** Rounds to a tenth of a decibel, which is finer than anyone hears. */
function toTenth(db: number): number {
  return Math.round(db * 10) / 10;
}
