import type { SourceFacts } from "../playout/contracts.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type {
  Decision,
  PackagingPlan,
  PlannedBug,
  StationBug,
} from "./contracts.js";
import { nearestEven } from "./nearest-even.js";

type Frame = { width: number; height: number };

/** How tall each size is, over the canvas height, so it looks the same at any resolution. */
const BUG_HEIGHT_FRACTION: Record<StationBug["size"], number> = {
  small: 0.06,
  medium: 0.09,
  large: 0.12,
};

/**
 * How far in the bug sits from both of its edges, over the canvas height. The
 * same distance both ways, whatever the canvas's shape.
 */
const BUG_MARGIN_FRACTION = 0.04;

/**
 * The widest a bug may be, over the canvas width, so a long wordmark never
 * runs across the picture. Chosen, not measured: on a 16:9 canvas it leaves a
 * logo up to 3.7 times as wide as it is tall its full Large height.
 */
const BUG_WIDTH_FRACTION = 0.25;

/**
 * Works out where the item's bug goes on its canvas, or undefined when the item
 * carries none. It never asks why an item has one: whoever built the item
 * decided that.
 */
export function planStationBug(
  item: SignalPlayoutItem,
  canvas: PackagingPlan["canvas"],
): Decision<PlannedBug | undefined> {
  if (item.kind === "off_air" || item.stationBug === undefined) {
    return { value: undefined, reasons: [] };
  }
  const { corner, size, opacity } = item.stationBug;
  return {
    value: {
      corner,
      box: {
        // Rounded down, because it is a limit.
        width: Math.max(
          2,
          2 * Math.floor((canvas.width * BUG_WIDTH_FRACTION) / 2),
        ),
        height: nearestEven(canvas.height * BUG_HEIGHT_FRACTION[size]),
      },
      margin: nearestEven(canvas.height * BUG_MARGIN_FRACTION),
      opacity,
      colorMatrix: pictureMatrix(item.sourceFacts, canvas),
    },
    reasons: [{ rule: "station_bug" }],
  };
}

/** The same plan with no bug, for an item starting again whose logo is gone. */
export function withoutStationBug(plan: PackagingPlan): PackagingPlan {
  const bugless = {
    ...plan,
    reasons: plan.reasons.filter(({ rule }) => rule !== "station_bug"),
  };
  delete bugless.stationBug;
  return bugless;
}

/**
 * Guesses the color matrix the picture is stored in from its size, as players
 * do for a file that does not say. It goes by the stored frame, because scaling
 * a picture down does not change its matrix, and by the canvas for an item with
 * no video facts. Width counts because a 1280x536 film is HD. A file tagged
 * against its size is guessed wrong, which at most shifts the logo's color
 * slightly.
 */
function pictureMatrix(
  sourceFacts: SourceFacts | null,
  canvas: Frame,
): PlannedBug["colorMatrix"] {
  const { width, height }: Frame = sourceFacts?.video ?? canvas;
  return width >= 1280 || height > 576 ? "bt709" : "smpte170m";
}
