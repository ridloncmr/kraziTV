const MESSAGES = {
  not_svg: "This file is not an SVG that kraziTV can read.",
  no_size:
    "This SVG does not say how big it is. Save it again with a width and height.",
  draws_nothing:
    "This SVG draws nothing. If it holds text, turn the text into shapes and save it again.",
  too_thin: "This picture is too long and thin to be a logo.",
  too_complex:
    "This SVG is too complicated to draw. Save a simpler one, or use a PNG.",
  not_png: "This file is not a PNG that kraziTV can read.",
  animated: "This PNG is animated. A logo has to be a still picture.",
  too_large:
    "This PNG is too large. A logo can be at most 4096 pixels on each side.",
  oversized_data:
    "This PNG holds too much besides its picture. Export it again without extra information.",
};

export type LogoRefusal = keyof typeof MESSAGES;

/**
 * Why an uploaded picture cannot be a logo. The message is written for the
 * owner and never quotes the file, so it is safe to show as it is.
 */
export class LogoRefusedError extends Error {
  /** Words the refusal here, so every caller gives the owner the same reason. */
  constructor(readonly code: LogoRefusal) {
    super(MESSAGES[code]);
    this.name = "LogoRefusedError";
  }
}
