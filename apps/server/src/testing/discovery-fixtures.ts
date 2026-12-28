// Deterministic discovery and probe output for catalog-scan tests only.
import type {
  DiscoveredMediaFile,
  DiscoverMediaFilesOptions,
  MediaProbeResult,
} from "@krazitv/media";

/** The discovery function a scanner accepts, so tests can fake traversal. */
export type Discover = (
  rootPath: string,
  options?: DiscoverMediaFilesOptions,
) => Promise<DiscoveredMediaFile[]>;

/**
 * A successful probe result for any file. Tests that need other facts spread it,
 * nulling `video` or `audio` when they say the file has none.
 */
export const PROBE_RESULT: MediaProbeResult = {
  durationMs: 2_000,
  hasAudio: true,
  hasVideo: true,
  video: {
    codec: "h264",
    profile: "High",
    level: 40,
    width: 1_920,
    height: 1_080,
    sampleAspectRatio: { num: 1, den: 1 },
    pixelFormat: "yuv420p",
    fieldOrder: "progressive",
    fieldOrderSource: "header",
    frameRate: { num: 24_000, den: 1_001 },
  },
  audio: {
    codec: "aac",
    channels: 2,
    sampleRate: 48_000,
    channelLayout: "stereo",
  },
  subtitleTracks: [],
  chapters: [],
  fileSize: 700_000_000,
  fileModifiedAt: 1_600_000_000_000,
};

/** Builds discovery output for files directly under the fixture root, in the order given. */
export function discoveredFiles(...names: string[]): DiscoveredMediaFile[] {
  return names.map((name) => ({
    path: `/media/movies/${name}.mkv`,
    pathKey: `/media/movies/${name}.mkv`,
    title: name,
  }));
}
