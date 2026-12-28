import { describe, expect, it } from "vitest";

import { buildFfprobeArguments } from "./ffprobe-arguments.js";

describe("buildFfprobeArguments", () => {
  it("requests JSON with only the selected format, stream, and chapter fields", () => {
    expect(buildFfprobeArguments("/media/show.mkv")).toEqual([
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_entries",
      "format=duration:stream=codec_type,codec_name,profile,level,width,height,sample_aspect_ratio,pix_fmt,field_order,avg_frame_rate,channels,sample_rate,channel_layout:stream_tags=language:stream_disposition=attached_pic,forced,default:chapter=start_time:chapter_tags=title",
      "-i",
      "/media/show.mkv",
    ]);
  });

  it("passes paths with spaces and shell metacharacters as one literal argument", () => {
    const path = String.raw`C:\Media\Tom & Jerry; "Pilot" $(rm).mkv`;
    const args = buildFfprobeArguments(path);
    expect(args.at(-1)).toBe(path);
    expect(args.filter((arg) => arg.includes("Jerry"))).toHaveLength(1);
  });
});
