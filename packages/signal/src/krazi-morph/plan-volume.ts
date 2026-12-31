import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type { Decision } from "./contracts.js";

/**
 * How loud a show or clip nobody has measured is taken to be, and what a clip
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
  const wantedDb = (programLufs ?? TYPICAL_LUFS) - (ownLufs ?? TYPICAL_LUFS);
  // A tenth of a decibel is finer than anyone hears.
  const gainDb = Math.min(MAX_RAISE_DB, Math.round(wantedDb * 10) / 10);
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
