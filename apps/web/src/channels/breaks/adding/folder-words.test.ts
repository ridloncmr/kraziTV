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

  it("cuts a folder's name to what a collection can have", () => {
    expect(
      folderCollectionName(picked("/mnt/TV", "a".repeat(200)), []),
    ).toHaveLength(120);
  });
});

it("counts a folder of one file as one", () => {
  expect(folderReachWords(picked("/mnt/TV", "Ads"), "Ads", "promo")).toBe(
    "Makes the collection “Ads” from the 1 file in this folder and the folders below it, and adds it to Promos. New files there join it after a scan.",
  );
});
