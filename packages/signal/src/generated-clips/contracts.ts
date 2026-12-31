/** What fills the frame behind a generated clip's words, always silent. */
type ClipBackground =
  /** A file whose end leads into its start, such as a built-in one. */
  | { kind: "loop"; file: string }
  /** Old TV static, drawn by FFmpeg. */
  | { kind: "static" }
  /** One plain color, as FFmpeg reads one, such as `#1a2b3c`. */
  | { kind: "color"; color: string }
  /** A stretch of a file from the library, starting a tenth of the way in. */
  | { kind: "media"; file: string; durationMs: number };

/** Everything that shapes a generated clip's picture and sound. */
export type GeneratedClip = {
  background: ClipBackground;
  /** Played from its beginning, or null for a silent sound track. */
  musicFile: string | null;
  /** Drawn large above the words; the channel's name. */
  name: string;
  /** Shown as written, top to bottom. An empty line takes no room. */
  lines: readonly string[];
  lengthMs: number;
};
