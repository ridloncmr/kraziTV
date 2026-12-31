import type { PlannedBug } from "../../../../krazi-morph/contracts.js";
import { escapeFilterValue } from "./escape-filter-value.js";

/**
 * Draws a logo over a finished chain of picture filters, for one `-vf` value.
 * The graph opens the logo itself, so it is scaled once and survives a file that
 * changes size partway, which a logo given as a second input does not.
 *
 * The order, and the end of the logo's chain, look odd and must stay. FFmpeg 7.1
 * gives both sides of an overlay one color matrix, the first it can settle on:
 *
 * - The picture's chain comes first, so its matrix wins. The other way around,
 *   the show would be converted to the logo's.
 * - An RGB show has no matrix, so the logo's would win after all. `setparams`
 *   therefore hides it, and the last `scale` is told what it was, to convert the
 *   logo where the show is tagged with another.
 *
 * FFmpeg 6.1 has none of this, so a run on it alone never shows a mistake here.
 */
export function drawLogo(
  picture: string,
  {
    logoPath,
    box,
    opacity,
    colorMatrix,
    position,
  }: Pick<PlannedBug, "box" | "opacity" | "colorMatrix"> & {
    logoPath: string;
    /**
     * Where its top left corner goes, as `overlay` expressions, because only
     * FFmpeg knows the size the logo comes out at: `W` and `H` are the
     * picture's, `w` and `h` the logo's.
     */
    position: { x: string; y: string };
  },
): string {
  const logo = [
    // Told it is a PNG, or a folder named like `100%d` reads as a numbered
    // sequence of pictures.
    `movie=${escapeFilterValue(logoPath)}:format_name=png_pipe`,
    // Scaled with each pixel weighted by its opacity. A PNG hides a color, mostly
    // black, under its clear pixels, which would otherwise outline the logo.
    "format=gbrap",
    "premultiply=inplace=1",
    fitInside(box),
    "unpremultiply=inplace=1",
    `colorchannelmixer=aa=${opacity}`,
    `scale=out_color_matrix=${colorMatrix}`,
    "format=yuva420p",
    "setparams=colorspace=unknown",
    `scale=in_color_matrix=${colorMatrix}`,
  ].join(",");
  // The end has no label, because VAAPI's upload is chained on after it.
  return `[in]${picture}[picture];${logo}[logo];[picture][logo]overlay=x=${position.x}:y=${position.y}`;
}

/**
 * Scales a logo to the largest size of its own shape inside the box. Both sides
 * come out even, and never 0, which a logo of 4096 by 1 would otherwise round
 * to and end FFmpeg.
 */
function fitInside({ width, height }: PlannedBug["box"]): string {
  const even = (length: string): string => `max(2\\,2*round(${length}/2))`;
  return `scale=w=${even(`min(${width}\\,${height}*a)`)}:h=${even(`min(${height}\\,${width}/a)`)}`;
}
