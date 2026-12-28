import type { ProcessSpawner } from "@krazitv/process";

/** What a function needs to decode a file with FFmpeg. */
export interface DecodeTools {
  /** Validated FFmpeg executable, e.g. the server's resolved `FFMPEG_PATH`. */
  ffmpegPath: string;
  spawner: ProcessSpawner;
}
