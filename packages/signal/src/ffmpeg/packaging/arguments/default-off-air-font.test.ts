import { describe, expect, it } from "vitest";

import { defaultOffAirFontFile } from "./default-off-air-font.js";

describe("defaultOffAirFontFile", () => {
  it("names Arial under the Windows directory with forward slashes", () => {
    expect(defaultOffAirFontFile("win32", "D:\\WINDOWS")).toBe(
      "D:/WINDOWS/Fonts/arial.ttf",
    );
  });

  it("leaves other platforms to fontconfig", () => {
    expect(defaultOffAirFontFile("linux")).toBeUndefined();
  });
});
