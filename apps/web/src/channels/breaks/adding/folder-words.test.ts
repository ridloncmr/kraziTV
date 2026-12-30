import { describe, expect, it } from "vitest";
import type { PickedFolder } from "../../../media-folders/folder-picker.js";
import { folderCollectionName, folderReachWords } from "./folder-words.js";

const picked = (...trail: string[]): PickedFolder => ({
  mediaRootId: "root",
  name: trail[trail.length - 1],
  path: trail.join("/"),
  itemCount: 1,
  clipType: "show",
  trail,
});

describe("folderCollectionName", () => {
  const ads = picked("/mnt/TV", "80s", "Ads");

  it.each([
    { taken: [], name: "Ads" },
    { taken: ["Shows"], name: "Ads" },
    { taken: ["ads"], name: "Ads (TV)" },
    { taken: ["Ads", "Ads (TV)"], name: "80s/Ads (TV)" },
    {
      taken: ["Ads", "Ads (TV)", "80s/Ads (TV)"],
      name: "80s/Ads (/mnt/TV)",
    },
    {
      taken: ["Ads", "Ads (TV)", "80s/Ads (TV)", "80s/Ads (/mnt/TV)"],
      name: "Ads (2)",
    },
  ])("names a folder $name when $taken are taken", ({ taken, name }) => {
    expect(folderCollectionName(ads, taken)).toBe(name);
  });

  it.each([
    { root: "/mnt/TV", taken: [], name: "TV" },
    { root: "D:\\Ads", taken: [], name: "Ads" },
    { root: "/mnt/TV", taken: ["TV"], name: "/mnt/TV" },
    { root: "/", taken: [], name: "/" },
  ])("names the media root $root $name", ({ root, taken, name }) => {
    expect(folderCollectionName(picked(root), taken)).toBe(name);
  });

  it("tells two media roots of one name apart by their paths", () => {
    expect(
      folderCollectionName(picked("/mnt/b/TV", "Ads"), ["Ads", "Ads (TV)"]),
    ).toBe("Ads (/mnt/b/TV)");
  });

  it("never cuts a long name to one that is taken", () => {
    const long = picked("/mnt/TV", "80s", "a".repeat(200));
    const taken: string[] = [];
    for (let count = 0; count < 6; count += 1) {
      const name = folderCollectionName(long, taken);
      expect(name.length).toBeLessThanOrEqual(120);
      expect(taken).not.toContain(name);
      taken.push(name);
    }
    expect(taken[1]).toBe(`${"a".repeat(115)} (TV)`);
  });

  it("cuts a folder's name to what a collection can have", () => {
    expect(
      folderCollectionName(picked("/mnt/TV", "a".repeat(200)), []),
    ).toHaveLength(120);
  });
});

it.each([
  [1, "the 1 file"],
  [2, "both files"],
  [3, "all 3 files"],
])("counts a folder of %d as %s", (itemCount, files) => {
  const folder = { ...picked("/mnt/TV", "Ads"), itemCount };
  expect(folderReachWords(folder, "Ads", "promo")).toBe(
    `Makes the collection “Ads” from ${files} in this folder and the folders below it, and adds it to Promos. New files there join it after a scan.`,
  );
});
