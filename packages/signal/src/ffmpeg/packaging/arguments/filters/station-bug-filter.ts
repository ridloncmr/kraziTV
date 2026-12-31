import type { PlannedBug } from "../../../../krazi-morph/contracts.js";
import { drawLogo } from "./logo-filter.js";

/**
 * Draws a planned bug over a finished chain of picture filters. It is placed by
 * its margin and not its box, which the fitted logo may not fill.
 */
export function drawStationBug(
  picture: string,
  { corner, margin, ...look }: PlannedBug,
  logoPath: string,
): string {
  return drawLogo(picture, {
    ...look,
    logoPath,
    position: {
      x: corner.endsWith("left") ? `${margin}` : `W-w-${margin}`,
      y: corner.startsWith("top") ? `${margin}` : `H-h-${margin}`,
    },
  });
}
