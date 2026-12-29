import { describe, expect, it } from "vitest";

import { derivePathHints } from "../path-hints/derive-path-hints.js";
import { mediaPathSegments, type PathPlatform } from "../paths/media-path.js";
import { suggestClipType } from "./suggest-clip-type.js";

const MINUTE_MS = 60_000;

/**
 * Suggests a type for a file as the catalog would describe it: 22 minutes long
 * and unmatched unless the test says otherwise, and an extra by its folder.
 */
function suggest(
  path: string,
  facts: {
    durationMs?: number | null;
    extra?: boolean;
    hasAcceptedMatch?: boolean;
    inShowFolder?: boolean;
  } = {},
  rootPath = "/media",
  platform: PathPlatform = "posix",
) {
  const hints = derivePathHints(
    mediaPathSegments(rootPath, path, platform) ?? [],
  );
  return suggestClipType(
    {
      rootPath,
      path,
      hints,
      durationMs: 22 * MINUTE_MS,
      extra: hints.extra,
      hasAcceptedMatch: false,
      inShowFolder: false,
      ...facts,
    },
    platform,
  );
}

describe("a folder named for a type", () => {
  it.each([
    ["Commercials", "commercial"],
    ["ADS", "commercial"],
    ["Filler", "filler"],
    ["Promos", "promo"],
    ["bumpers", "bumper"],
    ["Station ID", "station_id"],
    ["Infomercials", "infomercial"],
  ])("suggests its type for %s, ticked", (folder, clipType) => {
    expect(suggest(`/media/${folder}/a.mkv`)).toEqual({
      clipType,
      evidence: { kind: "folder_name", folder: `/media/${folder}` },
      startsTicked: true,
    });
  });

  it("matches the whole name only", () => {
    expect(suggest("/media/Bad Ads Good Films/a.mkv")).toBeUndefined();
    expect(suggest("/media/Movies/Commercials.mkv")).toBeUndefined();
  });

  it("names the folder that gave the evidence, not a subfolder of it", () => {
    expect(suggest("/media/Commercials/1980s/Soda/a.mkv")).toMatchObject({
      evidence: { kind: "folder_name", folder: "/media/Commercials" },
    });
  });

  it("takes the closest of two named folders", () => {
    expect(suggest("/media/Commercials/Bumpers/1980s/a.mkv")).toMatchObject({
      clipType: "bumper",
      evidence: { folder: "/media/Commercials/Bumpers" },
    });
  });

  it("reads the media root's own name but nothing above it", () => {
    expect(
      suggest("/media/Commercials/a.mkv", {}, "/media/Commercials"),
    ).toMatchObject({
      clipType: "commercial",
      evidence: { folder: "/media/Commercials" },
    });
    expect(
      suggest("/Commercials/Movies/a.mkv", {}, "/Commercials/Movies"),
    ).toBeUndefined();
  });

  it("reads Windows paths, a bare drive root included", () => {
    expect(
      suggest("D:\\TV\\Station IDs\\a.mkv", {}, "D:\\", "win32"),
    ).toMatchObject({
      clipType: "station_id",
      evidence: { folder: "D:\\TV\\Station IDs" },
    });
  });

  it("wins over every other row", () => {
    expect(suggest("/media/Commercials/Extras/a.mkv")).toMatchObject({
      clipType: "commercial",
      evidence: { kind: "folder_name" },
    });
    expect(
      suggest("/media/Firefly/Season 00/Promos/a.mkv", {
        durationMs: MINUTE_MS,
      }),
    ).toMatchObject({ clipType: "promo", startsTicked: true });
  });
});

describe("an extra", () => {
  it("is suggested as filler, ticked, even when short", () => {
    expect(
      suggest("/media/Firefly/Featurettes/a.mkv", { durationMs: MINUTE_MS }),
    ).toEqual({
      clipType: "filler",
      evidence: { kind: "extra" },
      startsTicked: true,
    });
  });

  it("includes a disc track the owner skipped, which its path cannot show", () => {
    expect(suggest("/media/Firefly/t_01.mkv", { extra: true })).toMatchObject({
      evidence: { kind: "extra" },
    });
  });
});

describe("a short file", () => {
  it("is suggested as a commercial, ticked, up to exactly 3 minutes", () => {
    const path = "/media/Mixed/Cola.mkv";

    expect(suggest(path, { durationMs: 3 * MINUTE_MS })).toEqual({
      clipType: "commercial",
      evidence: { kind: "short" },
      startsTicked: true,
    });
    expect(
      suggest(path, { durationMs: 3 * MINUTE_MS + 1_000 }),
    ).toBeUndefined();
  });

  it("is a show when it has an episode number, with or without a series", () => {
    const short = { durationMs: MINUTE_MS };

    expect(suggest("/media/Firefly/s01e05.mkv", short)).toBeUndefined();
    expect(suggest("/media/TV/s01e05.mkv", short)).toBeUndefined();
  });

  it("is a show when it has an accepted match", () => {
    expect(
      suggest("/media/Mixed/Luxo Jr.mkv", {
        durationMs: 2 * MINUTE_MS,
        hasAcceptedMatch: true,
      }),
    ).toBeUndefined();
  });

  it.each([
    "Robin/E01.mkv",
    "Num/01 - Pilot.mkv",
    "Num/102.mkv",
    "Num/01a_Pilot.mkv",
    "Num/Ep-1.mkv",
    "Num/Ep 1.mkv",
    "Teekyuu/[Sub] Teekyuu - 01.mkv",
    "Teekyuu/[Sub]_Teekyuu_-_01_[720p].mkv",
    "Teekyuu/[Sub] 01.mkv",
    "Parts/Tale Part 1.mkv",
    "Parts/Tale (pt.2).mkv",
  ])("is a show when its name could hold an episode number, as %s", (path) => {
    const short = { durationMs: MINUTE_MS };

    expect(suggest(`/media/${path}`, short)).toBeUndefined();
    // What its folder is named for still counts.
    expect(suggest(`/media/Commercials/${path}`, short)).toMatchObject({
      clipType: "commercial",
      evidence: { kind: "folder_name" },
    });
  });

  it.each([
    "Cola 1985.mkv",
    "1985 Cola.mkv",
    "1984.mkv",
    "Cola - 30s.mkv",
    "Cola 720p.mkv",
    "7up.mkv",
    "Apartment 12.mkv",
  ])("is suggested when the number in its name is none, as %s", (name) => {
    expect(
      suggest(`/media/Mixed/${name}`, { durationMs: MINUTE_MS }),
    ).toMatchObject({ clipType: "commercial", evidence: { kind: "short" } });
  });

  it("reads the name alone on Windows, not the folders above it", () => {
    const short = { durationMs: MINUTE_MS };

    expect(
      suggest("D:\\Mixed\\E01.mkv", short, "D:\\", "win32"),
    ).toBeUndefined();
    expect(
      suggest("D:\\Part 1\\Cola.mkv", short, "D:\\", "win32"),
    ).toMatchObject({ clipType: "commercial" });
  });

  it("is not assumed when the length is unknown", () => {
    expect(
      suggest("/media/Mixed/Cola.mkv", { durationMs: null }),
    ).toBeUndefined();
  });

  it("starts unticked in season 0 or without an episode number in a series", () => {
    for (const path of [
      "/media/Firefly/Specials/Gag Reel.mkv",
      "/media/Firefly/Season 1/Gag Reel.mkv",
    ]) {
      expect(suggest(path, { durationMs: MINUTE_MS })).toEqual({
        clipType: "commercial",
        evidence: { kind: "short" },
        startsTicked: false,
      });
    }
  });
});

describe("a file outside a series' numbered episodes", () => {
  it("suggests a Christmas special in Season 00 as filler, unticked", () => {
    const expected = {
      clipType: "filler",
      evidence: { kind: "season_zero" },
      startsTicked: false,
    };

    expect(
      suggest("/media/Weeds/Season 00/Weeds - s00e03 - Christmas.mkv", {
        hasAcceptedMatch: true,
      }),
    ).toEqual(expected);
    expect(suggest("/media/Weeds/Season 00/Christmas.mkv")).toEqual(expected);
  });

  it.each([
    "/media/Weeds/Season 1/Making Of.mkv",
    "/media/Weeds/Disc 1/title_t03.mkv",
    "/media/Season 1/Making Of.mkv",
  ])("suggests %s as filler, unticked", (path) => {
    expect(suggest(path)).toEqual({
      clipType: "filler",
      evidence: { kind: "no_episode_number" },
      startsTicked: false,
    });
  });

  it("counts a file loose in a show's own folder, unless it is matched", () => {
    const path = "/media/Firefly/Gag Reel.mkv";
    const loose = { inShowFolder: true };

    expect(suggest(path)).toBeUndefined();
    expect(suggest(path, loose)).toEqual({
      clipType: "filler",
      evidence: { kind: "no_episode_number" },
      startsTicked: false,
    });
    expect(suggest(path, { ...loose, durationMs: MINUTE_MS })).toEqual({
      clipType: "commercial",
      evidence: { kind: "short" },
      startsTicked: false,
    });
    expect(suggest(path, { ...loose, hasAcceptedMatch: true })).toBeUndefined();
    expect(suggest("/media/Firefly/s01e01.mkv", loose)).toBeUndefined();
  });

  it("leaves a disc track mapped to its episode alone", () => {
    expect(
      suggest("/media/Weeds/Disc 1/title_t03.mkv", { hasAcceptedMatch: true }),
    ).toBeUndefined();
  });
});

it("suggests nothing for an ordinary episode or movie", () => {
  expect(suggest("/media/Weeds/Season 1/s01e01.mkv")).toBeUndefined();
  expect(suggest("/media/Movies/Alien (1979)/Alien.mkv")).toBeUndefined();
});
