import { describe, expect, it } from "vitest";

import { parseTunerConfig } from "./tuner.js";

describe("parseTunerConfig", () => {
  it("uses a fixed device ID, the kraziTV name, and two tuners by default", () => {
    expect(parseTunerConfig({})).toEqual({
      deviceId: "4B5A5456",
      tunerName: "kraziTV",
      tunerCount: 2,
    });
  });

  it("reads every setting from the environment, uppercasing the ID", () => {
    expect(
      parseTunerConfig({
        KRAZITV_DEVICE_ID: " 0badf00d ",
        KRAZITV_TUNER_NAME: " kraziTV_dev ",
        KRAZITV_TUNER_COUNT: "4",
      }),
    ).toEqual({
      deviceId: "0BADF00D",
      tunerName: "kraziTV_dev",
      tunerCount: 4,
    });
  });

  it.each(["kraziTV <dev>", "kraziTV & co", "x".repeat(41)])(
    "rejects KRAZITV_TUNER_NAME=%s",
    (value) => {
      expect(() => parseTunerConfig({ KRAZITV_TUNER_NAME: value })).toThrow(
        `KRAZITV_TUNER_NAME must be 1 to 40 letters, digits, spaces, or _ . ( ) -; received "${value}"`,
      );
    },
  );

  it.each(["0BADF00", "0BADF00D1", "0BADF00G", "0x12345"])(
    "rejects KRAZITV_DEVICE_ID=%s",
    (value) => {
      expect(() => parseTunerConfig({ KRAZITV_DEVICE_ID: value })).toThrow(
        `KRAZITV_DEVICE_ID must be 8 hexadecimal digits; received "${value}"`,
      );
    },
  );

  it.each(["0", "65", "two"])("rejects KRAZITV_TUNER_COUNT=%s", (value) => {
    expect(() => parseTunerConfig({ KRAZITV_TUNER_COUNT: value })).toThrow(
      `KRAZITV_TUNER_COUNT must be an integer from 1 through 64; received "${value}"`,
    );
  });
});
