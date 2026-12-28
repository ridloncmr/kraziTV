import { expect, it } from "vitest";

import {
  criterionKey,
  readStoredCriterion,
  storedCriterion,
} from "./collection-criterion.js";

it("gives two spellings of one folder one key only where the platform ignores case", () => {
  const upper = { kind: "folder", path: "D:\\Clips\\Ads" } as const;
  const lower = { kind: "folder", path: "D:\\clips\\ads" } as const;
  expect(criterionKey(upper, "win32")).toBe(criterionKey(lower, "win32"));

  const ads = { kind: "folder", path: "/clips/Ads" } as const;
  const other = { kind: "folder", path: "/clips/ads" } as const;
  expect(criterionKey(ads, "posix")).not.toBe(criterionKey(other, "posix"));
});

it("stores a folder with its own casing and reads it back", () => {
  const criterion = { kind: "folder", path: "D:\\Clips\\Ads" } as const;
  expect(readStoredCriterion(storedCriterion(criterion))).toEqual(criterion);
});
