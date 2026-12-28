import { fileURLToPath } from "node:url";

/**
 * A background kraziTV ships for generated clips. A loop's last frame leads
 * into its first, so it may repeat. Generated static has no file: FFmpeg draws
 * it when a clip is rendered.
 */
type BuiltInBackground = {
  /** Stored with the owner's choice, so it never changes. */
  id: string;
  /** What the owner sees. */
  name: string;
  /** A small picture of it for the owner to choose by. */
  stillFile: string;
} & ({ kind: "loop"; file: string } | { kind: "static" });

/** A music bed kraziTV ships for generated clips, played from its beginning. */
type BuiltInMusic = {
  /** Stored with the owner's choice, so it never changes. */
  id: string;
  /** What the owner sees. */
  name: string;
  file: string;
  /** Measured over the whole file, for the gain that levels a rendered clip. */
  loudnessLufs: number;
};

/** The assets sit beside `src/` and `dist/`, so both builds find them. */
const asset = (path: string): string =>
  fileURLToPath(new URL(`../../assets/${path}`, import.meta.url));

/** In the order the owner sees them. */
export const BUILT_IN_BACKGROUNDS: readonly BuiltInBackground[] = [
  {
    id: "ocean-waves",
    name: "Ocean waves",
    kind: "loop",
    file: asset("backgrounds/ocean-waves.mp4"),
    stillFile: asset("backgrounds/ocean-waves.jpg"),
  },
  {
    id: "clouds",
    name: "Clouds",
    kind: "loop",
    file: asset("backgrounds/clouds.mp4"),
    stillFile: asset("backgrounds/clouds.jpg"),
  },
  {
    id: "rain",
    name: "Rain",
    kind: "loop",
    file: asset("backgrounds/rain.mp4"),
    stillFile: asset("backgrounds/rain.jpg"),
  },
  {
    id: "city-lights",
    name: "City lights from space",
    kind: "loop",
    file: asset("backgrounds/city-lights.mp4"),
    stillFile: asset("backgrounds/city-lights.jpg"),
  },
  {
    id: "tv-static",
    name: "Old TV static",
    kind: "static",
    stillFile: asset("backgrounds/tv-static.jpg"),
  },
];

/** In the order the owner sees them. */
export const BUILT_IN_MUSIC: readonly BuiltInMusic[] = [
  {
    id: "goldberg-aria",
    name: "Quiet piano",
    file: asset("music/goldberg-aria.m4a"),
    loudnessLufs: -26.9,
  },
  {
    id: "goldberg-variation-13",
    name: "Gentle piano",
    file: asset("music/goldberg-variation-13.m4a"),
    loudnessLufs: -26.4,
  },
  {
    id: "goldberg-variation-19",
    name: "Light piano",
    file: asset("music/goldberg-variation-19.m4a"),
    loudnessLufs: -23.1,
  },
];
