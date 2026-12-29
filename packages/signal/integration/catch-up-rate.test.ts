import { spawnSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { ffmpegPath, hasCatchUpRate, runFfmpeg } from "./real-ffmpeg.js";

describe("real FFmpeg catch-up rate", () => {
  it("is found exactly when FFmpeg lists the option", () => {
    runFfmpeg(["-version"], "FFmpeg is required for test:ffmpeg");
    const { stdout } = spawnSync(ffmpegPath, ["-hide_banner", "-h", "long"], {
      encoding: "utf8",
    });

    expect(stdout).toContain("-readrate_initial_burst");
    expect(hasCatchUpRate).toBe(stdout.includes("-readrate_catchup"));
  });
});
