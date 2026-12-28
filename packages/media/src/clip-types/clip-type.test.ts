import { expect, it } from "vitest";

import { CLIP_TYPES, isClip } from "./clip-type.js";

it("counts every type as a clip except the two that are programs", () => {
  expect(CLIP_TYPES.filter((type) => !isClip(type))).toEqual([
    "show",
    "infomercial",
  ]);
  expect(CLIP_TYPES.filter(isClip)).toEqual([
    "commercial",
    "filler",
    "promo",
    "bumper",
    "station_id",
  ]);
});
