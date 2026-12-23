import { describe, expect, it } from "vitest";

import { buildTestEncodeArguments } from "./test-encode-arguments.js";

describe("buildTestEncodeArguments", () => {
  it("uploads the pattern to the named render node for VAAPI", () => {
    expect(
      buildTestEncodeArguments(
        { name: "h264_vaapi", device: "/dev/dri/renderD129" },
        1440,
      ).join(" "),
    ).toBe(
      "-hide_banner -nostdin -loglevel error -nostats -progress pipe:1 " +
        "-init_hw_device vaapi=va:/dev/dri/renderD129 -filter_hw_device va " +
        "-f lavfi -i testsrc2=size=2560x1440:rate=30:duration=4 " +
        "-c:v h264_vaapi -rc_mode CQP -qp 22 -noautoscale " +
        "-r 30 -g 30 -vf format=nv12,hwupload -f null -",
    );
  });

  it("gives NVENC frames in system memory and no device", () => {
    expect(
      buildTestEncodeArguments({ name: "h264_nvenc" }, 1080).join(" "),
    ).toBe(
      "-hide_banner -nostdin -loglevel error -nostats -progress pipe:1 " +
        "-f lavfi -i testsrc2=size=1920x1080:rate=30:duration=4 " +
        "-c:v h264_nvenc -preset p4 -rc vbr -b:v 0 -cq 23 " +
        "-no-scenecut 1 -forced-idr 1 -pix_fmt yuv420p -r 30 -g 30 -f null -",
    );
  });
});
