import { execFileSync } from "node:child_process";

/** The command lines of FFmpeg processes still reading files in a directory. */
export function ffmpegProcesses(directory: string): string[] {
  return execFileSync("ps", ["-ww", "-A", "-o", "args="], { encoding: "utf8" })
    .split("\n")
    .filter((args) => args.includes(`-i ${directory}`));
}
