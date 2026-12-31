type LineFit = {
  /** In pixels, as the font sizes are. */
  maxWidth: number;
  /** What a line that has the room is drawn at. */
  fontSize: number;
  /** The smallest a long line shrinks to before it is cut short. */
  smallestFontSize: number;
};

// Widths over the font size, taken a little above those of DejaVu Sans Bold,
// among the widest of common fonts. The font may be any the owner configures and
// is never read here, so a line may come out smaller than it had to, but not
// wider than its room.
const NARROW = 0.72;
const CAPITAL = 0.87;
const WIDE = 1.1;

const ELLIPSIS = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Fits words an owner typed on one line: a long line shrinks, and one still too
 * long at the smallest size is cut short with an ellipsis, never inside an emoji
 * or an accented letter. Line breaks and other control characters become spaces,
 * because FFmpeg would draw them as lines or boxes. The text is empty when there
 * is nothing to draw, which FFmpeg refuses to do.
 */
export function fitLine(
  words: string,
  { maxWidth, fontSize, smallestFontSize }: LineFit,
): { text: string; fontSize: number } {
  const text = words
    .normalize("NFC")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  if (text === "") return { text, fontSize };
  const largest = Math.floor(maxWidth / widthOf(text));
  if (largest >= smallestFontSize) {
    return { text, fontSize: Math.min(fontSize, largest) };
  }

  let room = maxWidth / smallestFontSize - widthOf(ELLIPSIS);
  let kept = "";
  for (const { segment } of graphemes.segment(text)) {
    room -= widthOf(segment);
    if (room < 0) break;
    kept += segment;
  }
  return { text: kept.trimEnd() + ELLIPSIS, fontSize: smallestFontSize };
}

/** The most room a text may need, over its font size. */
function widthOf(text: string): number {
  return [...text].reduce((total, character) => {
    // An accented letter is as wide as its plain one.
    const [letter = character] = character.normalize("NFD");
    if (/[MWmw@%]/.test(letter)) return total + WIDE;
    if (/[A-Z&+<=>~#]/.test(letter)) return total + CAPITAL;
    return total + (/[ -~]/.test(letter) ? NARROW : WIDE);
  }, 0);
}
