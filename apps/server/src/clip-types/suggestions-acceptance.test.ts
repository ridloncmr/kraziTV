// Suggested clip types across real scans of a real server composition.
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { send } from "../testing/api-requests.js";
import {
  answerSuggestions,
  listSuggestions,
  namedGroup,
} from "../testing/clip-type-suggestions.js";
import {
  idOf,
  ROOT,
  scannedOnce,
  scanThroughRoutes,
} from "../testing/enrichment-scan.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** The suggested files, by their path below the root. */
async function suggestedPaths(
  server: Parameters<typeof listSuggestions>[0],
): Promise<string[]> {
  const { groups } = await listSuggestions(server);
  return groups.flatMap(({ files }) =>
    files.map(({ path }) => path.slice(ROOT.length + 1).replaceAll("\\", "/")),
  );
}

describe("suggested clip types after a rescan", () => {
  it("types files scanned into an accepted folder and keeps a decline", async () => {
    const files = [
      "Commercials/80s/cola.mkv",
      "Weeds/Extras/tour.mkv",
      "Weeds/Season 1/s01e01.mkv",
    ];
    const { server } = await scannedOnce(files);
    await answerSuggestions(
      server,
      "accept",
      namedGroup(join(ROOT, "Commercials")),
    );
    await answerSuggestions(
      server,
      "decline",
      namedGroup(join(ROOT, "Weeds", "Extras"), { evidence: "extra" }),
    );
    files.push("Commercials/new.mkv", "Weeds/Extras/new.mkv");

    await scanThroughRoutes(server);

    const added = await idOf(server, "Commercials/new.mkv");
    await expect(
      send(server, "GET", `/media-items/${added}`),
    ).resolves.toMatchObject({
      body: { clipType: "commercial", ownClipType: null },
    });
    await expect(suggestedPaths(server)).resolves.toEqual([
      "Weeds/Extras/new.mkv",
    ]);
  });

  it("asks again about a file the owner moved, which is a new file", async () => {
    const files = ["Weeds/Extras/tour.mkv"];
    const { server } = await scannedOnce(files);
    const group = namedGroup(join(ROOT, "Weeds", "Extras"), {
      evidence: "extra",
    });
    await answerSuggestions(server, "decline", group);
    files.splice(0, 1, "Weeds/Extras/renamed.mkv");

    await scanThroughRoutes(server);

    await expect(suggestedPaths(server)).resolves.toEqual([
      "Weeds/Extras/renamed.mkv",
    ]);
  });
});
