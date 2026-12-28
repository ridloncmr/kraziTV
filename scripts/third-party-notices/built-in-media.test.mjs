// kraziTV redistributes the built-in videos and music, so every file needs its
// source and license in THIRD_PARTY_NOTICES.md. This fails when a file is added
// without them, is missing from the list, or takes the folder past its limit.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  BUILT_IN_BACKGROUNDS,
  BUILT_IN_MUSIC,
} from "../../packages/signal/src/built-in-media/built-in-media.ts";

const ASSETS = fileURLToPath(
  new URL("../../packages/signal/assets/", import.meta.url),
);
const MAX_BYTES = 50_000_000;

const shipped = readdirSync(ASSETS, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory())
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();

const listed = [
  ...BUILT_IN_BACKGROUNDS.flatMap((background) =>
    background.kind === "loop"
      ? [background.file, background.stillFile]
      : [background.stillFile],
  ),
  ...BUILT_IN_MUSIC.map((bed) => bed.file),
].sort();

/** The notices' section on built-in media, one table row per shipped file. */
const noticeRows = () => {
  const notices = readFileSync(
    new URL("../../THIRD_PARTY_NOTICES.md", import.meta.url),
    "utf8",
  );
  const start = notices.indexOf("## Built-In Videos And Music");
  return notices
    .slice(start, notices.indexOf("\n## ", start + 1))
    .split("\n")
    .filter((line) => line.startsWith("| `"));
};

describe("built-in videos and music", () => {
  it("ship exactly the files the list names", () => {
    expect(shipped).toEqual(listed);
  });

  it("have one notice each, with a source and a license", () => {
    const rows = noticeRows();

    expect(rows.map((row) => row.split("`")[1]).sort()).toEqual(
      shipped.map((file) => basename(file)).sort(),
    );
    for (const row of rows) {
      expect(row).toMatch(/https:\/\/|Made for kraziTV/);
      expect(row).toMatch(/CC0 1\.0|Public domain|This project's license/);
    }
  });

  it("are at most 50 MB together", () => {
    const bytes = shipped.reduce((sum, file) => sum + statSync(file).size, 0);

    expect(bytes).toBeLessThanOrEqual(MAX_BYTES);
  });

  it("have an ID of their own", () => {
    for (const list of [BUILT_IN_BACKGROUNDS, BUILT_IN_MUSIC]) {
      expect(new Set(list.map(({ id }) => id)).size).toBe(list.length);
    }
  });
});
