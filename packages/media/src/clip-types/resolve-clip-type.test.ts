import { describe, expect, it } from "vitest";

import {
  resolveClipType,
  resolveFolderClipType,
  type TypedFolder,
} from "./resolve-clip-type.js";

const SHOWS: TypedFolder = { path: "/media/TV Shows", clipType: "show" };
const SPECIALS: TypedFolder = {
  path: "/media/TV Shows/Weeds/Specials",
  clipType: "filler",
};
const ROOT: TypedFolder = { path: "/media", clipType: "commercial" };

describe("resolveClipType", () => {
  it.each([
    ["closest folder first", [SPECIALS, SHOWS, ROOT]],
    ["closest folder last", [ROOT, SHOWS, SPECIALS]],
  ])("takes the closest typed folder's type, listed %s", (_label, folders) => {
    const typeOf = (path: string) =>
      resolveClipType({ path, ownType: null }, folders, "posix");

    expect(typeOf("/media/TV Shows/Weeds/Specials/Extras/a.mkv")).toBe(
      "filler",
    );
    expect(typeOf("/media/TV Shows/Weeds/Season 1/s01e01.mkv")).toBe("show");
    expect(typeOf("/media/Ads/cola.mp4")).toBe("commercial");
  });

  it("lets a file's own type win over every folder, even as a show", () => {
    const path = "/media/TV Shows/Weeds/Specials/christmas.mkv";
    const folders = [ROOT, SHOWS, SPECIALS];

    expect(resolveClipType({ path, ownType: "show" }, folders, "posix")).toBe(
      "show",
    );
    expect(resolveClipType({ path, ownType: "promo" }, folders, "posix")).toBe(
      "promo",
    );
  });

  it("types files directly inside a typed root, a bare filesystem root included", () => {
    expect(
      resolveClipType(
        { path: "/media/cola.mp4", ownType: null },
        [ROOT],
        "posix",
      ),
    ).toBe("commercial");
    expect(
      resolveClipType(
        { path: "D:\\cola.mp4", ownType: null },
        [{ path: "D:\\", clipType: "commercial" }],
        "win32",
      ),
    ).toBe("commercial");
  });

  it("is a show when no typed folder holds the file", () => {
    const file = { path: "/media/Movies/Alien.mkv", ownType: null };

    expect(resolveClipType(file, [], "posix")).toBe("show");
    expect(resolveClipType(file, [SPECIALS], "posix")).toBe("show");
  });

  it("ignores a sibling folder sharing a name prefix", () => {
    expect(
      resolveClipType(
        { path: "/media/TV Shows/Weeds/s01e01.mkv", ownType: null },
        [{ path: "/media/TV", clipType: "commercial" }],
        "posix",
      ),
    ).toBe("show");
  });

  it("matches folders without case on Windows only", () => {
    expect(
      resolveClipType(
        { path: "C:\\Media\\Ads\\cola.mp4", ownType: null },
        [{ path: "C:\\media\\ADS", clipType: "commercial" }],
        "win32",
      ),
    ).toBe("commercial");
    expect(
      resolveClipType(
        { path: "/media/Ads/cola.mp4", ownType: null },
        [{ path: "/media/ADS", clipType: "commercial" }],
        "posix",
      ),
    ).toBe("show");
  });
});

describe("resolveFolderClipType", () => {
  it("takes the folder's own type, else the closest one above it, else show", () => {
    const typeOf = (path: string, folders: TypedFolder[]) =>
      resolveFolderClipType(path, folders, "posix");
    const all = [ROOT, SHOWS, SPECIALS];

    expect(typeOf(SPECIALS.path, all)).toBe("filler");
    expect(typeOf(`${SPECIALS.path}/Extras`, all)).toBe("filler");
    expect(typeOf("/media/TV Shows/Weeds", all)).toBe("show");
    expect(typeOf("/media/Ads", all)).toBe("commercial");
    expect(typeOf(ROOT.path, all)).toBe("commercial");
    expect(typeOf(ROOT.path, [SHOWS, SPECIALS])).toBe("show");
    expect(typeOf("/media/TV Shows/Weeds", [SPECIALS])).toBe("show");
  });

  it("reads Windows folders without case, a bare drive root included", () => {
    const drive: TypedFolder = { path: "D:\\", clipType: "promo" };
    const ads: TypedFolder = { path: "D:\\Ads", clipType: "commercial" };

    expect(resolveFolderClipType("D:\\", [drive, ads], "win32")).toBe("promo");
    expect(resolveFolderClipType("D:\\ADS", [drive, ads], "win32")).toBe(
      "commercial",
    );
  });
});
