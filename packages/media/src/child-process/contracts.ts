import type { ProcessSpawner } from "@krazitv/process";

/** What a function needs to decode a file with FFmpeg. */
export interface DecodeTools {
  /** Validated FFmpeg executable, e.g. the server's resolved `FFMPEG_PATH`. */
  ffmpegPath: string;
  spawner: ProcessSpawner;
  /**
   * Called as a run of FFmpeg has failed, before FFmpeg is asked whether it works
   * at all, which can take a while and decodes nothing.
   */
  onRunFailed?: (() => void) | undefined;
}
