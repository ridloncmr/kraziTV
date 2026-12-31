type LineFit = {
  /**
   * In pixels, as the font sizes are. Leave a tenth of it free beside it, for the
   * few letters wider than they are taken to be.
   */
  maxWidth: number;
  /** What a line that has the room is drawn at. */
  fontSize: number;
  /** The smallest a long line shrinks to before it is cut short. */
  smallestFontSize: number;
};

/**
 * The most room each kind of character takes over the font size, the first that
 * matches. The font may be any the owner configures and is never read here, so
 * these are the widest found in 305 common fonts, Noto's and DejaVu's bold ones
 * included. A few letters reach a tenth past theirs, which `maxWidth` must leave
 * free beside it. A line may come out smaller than it had to, but not wider
 * than its room.
 */
const WIDTHS: readonly (readonly [RegExp, number])[] = [
  // Accents, vowel signs, and what joins emoji: mostly no room of their own.
  [/\p{Mn}|\u200d/u, 0.72],
  [/[MWmw@%]/, 1.1],
  [/[A-Z&+<=>~#^]/, 0.87],
  [/[ -~‘’“”–]/, 0.72],
  // Other Latin letters, Greek, small Cyrillic, Hebrew, Hindi, Thai, everyday
  // punctuation, Chinese, Japanese, and Korean.
  [
    /[\u0900-\u097f\u00a1-\u0180\u0370-\u03ff\u0430-\u045f\u05d0-\u05ea\u0e01-\u0e5a\u2010-\u2027\u3040-\u9fff\uac00-\ud7af]/,
    1.1,
  ],
  // Capital Cyrillic, Arabic, and emoji.
  [/[\u0400-\u042f\u0620-\u06d3\u{1f000}-\u{1faff}]/u, 1.6],
  // Cuneiform, and the one character that holds a whole Arabic phrase.
  [/[\ufdfd\u{12000}-\u{1254f}]/u, 8],
];
/** For any other character, such as `‱` or a letter of a script not listed. */
const WIDEST = 3;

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
    const [plain = character] = character.normalize("NFD");
    const letter = /[A-Za-z]/.test(plain) ? plain : character;
    const [, width = WIDEST] = WIDTHS.find(([kind]) => kind.test(letter)) ?? [];
    return total + width;
  }, 0);
}
