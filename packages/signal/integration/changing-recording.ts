// A recording whose picture changes partway, for the suites that air one on each encoder.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { makeTonedClip, runFfmpeg } from "./real-ffmpeg.js";

/**
 * Makes a recording as a TV tuner leaves one: MPEG-TS that changes from
 * widescreen to 4:3 after one part, then to 10-bit color after another. Its sound never breaks,
 * so the parts' own is replaced: joined, it would overlap at each change.
 * `picture` is the generated source each part shows, given its size.
 */
export async function makeChangingRecording(
  directory: string,
  picture: (size: string) => string,
  partSeconds = 2,
): Promise<string> {
  const parts = [
    { size: "1280x720", pixelFormat: "yuv420p" },
    { size: "640x480", pixelFormat: "yuv420p" },
    { size: "640x480", pixelFormat: "yuv420p10le" },
  ].map(({ size, pixelFormat }, index) => {
    const path = join(directory, `part-${index}.ts`);
    makeTonedClip(
      path,
      picture(size),
      { seconds: partSeconds },
      ...["-pix_fmt", pixelFormat],
    );
    return path;
  });
  const list = join(directory, "parts.txt");
  await writeFile(
    list,
    parts.map((path) => `file '${path}'\nduration ${partSeconds}\n`).join(""),
  );
  const recording = join(directory, "recording.ts");
  runFfmpeg(
    [
      ...["-y", "-f", "concat", "-safe", "0", "-i", list],
      ...[
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:sample_rate=48000:d=${3 * partSeconds}`,
      ],
      ...["-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac"],
      recording,
    ],
    "FFmpeg could not join the changing recording",
  );
  return recording;
}
