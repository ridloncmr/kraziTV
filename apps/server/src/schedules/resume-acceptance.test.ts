// Where a show resumes is worked out from its aired programs whenever a
// channel regenerates, whatever happened to its collection in between: after
// the latest one still in it, itself or as another file. Every story here airs episodes 1 to 6 of twelve,
// changes the collection, and expects episode 7 next.
import { afterEach, describe, expect, it } from "vitest";

import { CatalogScanWriter } from "../catalog-scan/writer/catalog-scan-writer.js";
import { send } from "../testing/api-requests.js";
import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { episodeFacts, seedEpisodes } from "../testing/collection-fixtures.js";
import { PROBE_RESULT } from "../testing/discovery-fixtures.js";
import { recordingLog } from "../testing/recording-log.js";
import { saveReservation } from "../testing/reservation-fixtures.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const HOUR = 3_600_000;
const CHANNEL_URL = `/channels/${channelFixture.id}`;
const EPISODES = Array.from({ length: 12 }, (_, index) => index + 1);
const NEXT = [7, 8, 9];

// An episode's first file, or a later copy of it.
const episodeId = (episode: number, copy = "") =>
  `episode-${String(episode).padStart(2, "0")}${copy}`;

// Airs six episodes of an automatic collection, which takes turns with
// another show, and offers the changes a story is told in.
async function startShow() {
  const { server, db, clock, dependencies } = await startScheduleScenarioServer(
    { items: [], source: null },
  );
  await seedEpisodes(
    db,
    EPISODES.map((episode) => [episodeId(episode), 1, episode] as const),
    { withRoot: false },
  );
  await db.updateTable("media_items").set({ duration_ms: HOUR }).execute();
  const request = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
    url: string,
    body?: object,
  ) => {
    const response = await send(server, method, url, body);
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300);
    return response.body as Record<string, unknown>;
  };
  const created = await request("POST", "/media-collections", {
    name: "The Office",
    criterion: { kind: "series", tmdbId: 2316 },
  });
  const collection = created.id as string;
  await insertCollectionOfItems(db, "other", Array(5).fill(HOUR));
  await insertCollectionAssignment(db, {
    id: "show",
    mediaCollectionId: collection,
  });
  await insertCollectionAssignment(db, {
    id: "other",
    mediaCollectionId: "other",
  });

  const regenerate = () =>
    dependencies.schedules.regenerate(channelFixture.id, recordingLog());
  const readShow = async () =>
    (await readScheduleEntries(db, channelFixture.id)).filter(
      (entry) => entry.media_collection_id === collection,
    );
  const setParticipation = async (participation: "default" | "rule_only") => {
    await db
      .updateTable("programming_source_assignments")
      .set({ participation })
      .where("id", "=", "show")
      .execute();
    await regenerate();
  };
  await regenerate();
  const sixth = (await readShow())[5];
  clock.set(sixth.ends_at);

  return {
    server,
    request,
    collection,
    regenerate,
    // The show's next three episodes as scheduled.
    ahead: async () =>
      (await readShow())
        .filter((entry) => entry.starts_at > clock.now())
        .slice(0, 3)
        .map((entry) => Number(entry.media_item_id.slice(8, 10))),
    // Moves the clock back into the sixth episode, before anything changed.
    airSixth: () => clock.set(sixth.starts_at + HOUR / 2),
    advance: async (ms: number) => {
      clock.advance(ms);
      await dependencies.schedules.ensureAllEnabled(recordingLog());
    },
    // Leaves the show nothing ahead, as a rule that is over does.
    rest: () => setParticipation("rule_only"),
    comeBack: () => setParticipation("default"),
    remove: (episodes: readonly number[], copy = "") =>
      request("POST", "/catalog-removals", {
        target: {
          mediaItemIds: episodes.map((episode) => episodeId(episode, copy)),
        },
        airing: "finish",
      }),
    exclude: async (episodes: readonly number[]) => {
      for (const episode of episodes) {
        await request(
          "PUT",
          `/media-collections/${collection}/exclusions/${episodeId(episode)}`,
        );
      }
    },
    restore: (episode: number) =>
      request(
        "DELETE",
        `/media-collections/${collection}/exclusions/${episodeId(episode)}`,
      ),
    // Catalogs other files of episodes, looked up unless `facts` is false, and
    // lets the automatic collection take them in.
    addCopies: async (
      episodes: readonly number[],
      copy: string,
      { facts = true } = {},
    ) => {
      const ids = episodes.map((episode) => episodeId(episode, copy));
      await db
        .insertInto("media_items")
        .values(ids.map((id) => titledItemFixture(id, { duration_ms: HOUR })))
        .execute();
      if (!facts) return;
      await db
        .insertInto("content_facts")
        .values(
          episodes.map((episode, index) =>
            episodeFacts(ids[index], 2316, 1, episode),
          ),
        )
        .execute();
      await dependencies.collectionMaintenance.request();
    },
    // Catalogs one file that holds two episodes.
    addTwoParter: async (first: number, copy: string) => {
      const id = episodeId(first, copy);
      await db
        .insertInto("media_items")
        .values(titledItemFixture(id, { duration_ms: HOUR }))
        .execute();
      await db
        .insertInto("content_facts")
        .values({
          ...episodeFacts(id, 2316, 1, first),
          last_episode_number: first + 1,
        })
        .execute();
      await dependencies.collectionMaintenance.request();
    },
    // The files at these episodes are gone from disk, as a scan records.
    lose: (episodes: readonly number[]) =>
      db
        .updateTable("media_items")
        .set({ status: "missing" })
        .where(
          "id",
          "in",
          episodes.map((episode) => episodeId(episode)),
        )
        .execute(),
    restart: () =>
      request(
        "POST",
        `${CHANNEL_URL}/programming-assignments/show/progress-reset`,
        { mediaCollectionId: collection },
      ),
    convert: () =>
      request("POST", `/media-collections/${collection}/conversion`),
    setMembers: (episodes: readonly number[], copy = "") =>
      request("PUT", `/media-collections/${collection}/items`, {
        mediaItemIds: episodes.map((episode) => episodeId(episode, copy)),
      }),
    // Commits a full scan that finds every file, deleted ones included.
    scanEverything: async () => {
      const others = await db
        .selectFrom("media_items")
        .select(["id", "path", "path_key"])
        .execute();
      const paths = new Map(others.map((item) => [item.id, item.path]));
      for (const episode of EPISODES) {
        const id = episodeId(episode);
        paths.set(id, paths.get(id) ?? `${rootFixture.path}/${id}.mkv`);
      }
      const result = await new CatalogScanWriter(db).commit({
        rootId: rootFixture.id,
        scannedAt: clock.now(),
        candidates: [...paths].map(([title, path]) => ({
          path,
          pathKey: path,
          title,
          probedAt: clock.now(),
          status: "available" as const,
          ...PROBE_RESULT,
          durationMs: HOUR,
        })),
      });
      expect(result.kind).toBe("committed");
      await dependencies.catalogRemovals.purge(recordingLog());
    },
  };
}

type Show = Awaited<ReturnType<typeof startShow>>;

describe("where a show resumes", () => {
  it.each<{ name: string; change: (show: Show) => Promise<unknown> }>([
    { name: "nothing changed", change: async () => {} },
    {
      name: "the last aired episode was excluded and earlier ones deleted",
      change: async (show) => {
        await show.exclude([6]);
        await show.remove([1, 2, 3]);
      },
    },
    {
      name: "one aired episode was excluded and the others deleted",
      change: async (show) => {
        await show.exclude([2]);
        await show.remove([1, 3, 4, 5, 6]);
      },
    },
    {
      name: "every aired episode was excluded",
      change: (show) => show.exclude([1, 2, 3, 4, 5, 6]),
    },
    {
      name: "the last aired episode was excluded and earlier ones deleted while the show rested",
      change: async (show) => {
        await show.rest();
        await show.exclude([6]);
        await show.remove([1, 2, 3]);
        await show.comeBack();
      },
    },
    {
      name: "the last aired episode was excluded and restored while the show rested",
      change: async (show) => {
        await show.exclude([6]);
        await show.rest();
        await show.restore(6);
        await show.comeBack();
      },
    },
    {
      name: "an aired episode was away while the one after it was deleted",
      change: async (show) => {
        await show.rest();
        await show.exclude([5]);
        await show.remove([6]);
        await show.restore(5);
        await show.comeBack();
      },
    },
    {
      name: "aired episodes were deleted during the sixth and scanned back in",
      change: async (show) => {
        await show.convert();
        show.airSixth();
        await show.remove([1, 2, 3, 4, 5, 6]);
        await show.scanEverything();
      },
    },
    {
      name: "the sixth was deleted while it aired and rejoined a resting show",
      change: async (show) => {
        await show.convert();
        show.airSixth();
        await show.remove([6]);
        await show.rest();
        await show.advance(48 * HOUR);
        await show.scanEverything();
        await show.setMembers(EPISODES);
        await show.comeBack();
      },
    },
    {
      name: "every file was swapped for a copy scanned in before it was deleted",
      change: async (show) => {
        await show.lose(EPISODES);
        await show.addCopies(EPISODES, "-hd");
        await show.remove(EPISODES);
      },
    },
    {
      name: "every file was deleted before its copy was scanned in",
      change: async (show) => {
        await show.remove(EPISODES);
        await show.addCopies(EPISODES, "-hd");
      },
    },
    {
      name: "every file was swapped while the sixth aired",
      change: async (show) => {
        show.airSixth();
        await show.addCopies(EPISODES, "-hd");
        await show.remove(EPISODES);
      },
    },
    {
      name: "every file was swapped twice",
      change: async (show) => {
        await show.addCopies(EPISODES, "-hd");
        await show.remove(EPISODES);
        await show.remove(EPISODES, "-hd");
        await show.addCopies(EPISODES, "-uhd");
      },
    },
    {
      name: "every file was swapped while the show rested for days",
      change: async (show) => {
        await show.rest();
        await show.advance(96 * HOUR);
        await show.remove(EPISODES);
        await show.addCopies(EPISODES, "-hd");
        await show.comeBack();
      },
    },
    {
      name: "the last aired file was deleted and the ones before it swapped",
      change: async (show) => {
        await show.remove([1, 2, 3, 4, 5, 6]);
        await show.addCopies([1, 2, 3, 4, 5], "-hd");
      },
    },
    {
      name: "the last aired file was excluded for a copy beside it",
      change: async (show) => {
        await show.addCopies([6], "-hd");
        await show.exclude([6]);
        await show.remove([1, 2, 3, 4, 5]);
      },
    },
    {
      name: "the last two aired files were swapped for one holding both",
      change: async (show) => {
        await show.addTwoParter(5, "-both");
        await show.remove([5, 6]);
      },
    },
  ])("airs episode 7 next after $name", async ({ change }) => {
    const show = await startShow();

    await change(show);

    await expect(show.ahead()).resolves.toEqual(NEXT);
    await show.regenerate();
    await expect(show.ahead()).resolves.toEqual(NEXT);
  });

  it("follows the latest aired episode a replaced list still has", async () => {
    const show = await startShow();
    await show.convert();

    await show.setMembers([9, 10, 3, 11, 12]);

    await expect(show.ahead()).resolves.toEqual([11, 12, 9]);
  });

  it("airs a file holding two episodes when only its first has aired", async () => {
    const show = await startShow();
    await show.addTwoParter(6, "-both");

    await show.remove([6, 7]);

    // The file of 6 and 7, which starts with the one that aired.
    await expect(show.ahead()).resolves.toEqual([6, 8, 9]);
  });

  it("starts over when nothing says what the new files hold", async () => {
    const show = await startShow();
    await show.convert();
    await show.addCopies(EPISODES, "-hd", { facts: false });

    await show.setMembers(EPISODES, "-hd");
    await show.remove(EPISODES);

    await expect(show.ahead()).resolves.toEqual([1, 2, 3]);
  });

  it("keeps a restart when the files aired before it are swapped", async () => {
    const show = await startShow();
    await show.restart();

    await show.remove(EPISODES);
    await show.addCopies(EPISODES, "-hd");

    await expect(show.ahead()).resolves.toEqual([1, 2, 3]);
  });

  it.each<{
    name: string;
    copy: string;
    change: (show: Show) => Promise<unknown>;
  }>([
    {
      name: "lost aired files",
      copy: "",
      change: async (show) => {
        await show.exclude([6]);
        await show.remove([1, 2, 3]);
      },
    },
    {
      name: "had every file swapped",
      copy: "-hd",
      change: async (show) => {
        await show.remove(EPISODES);
        await show.addCopies(EPISODES, "-hd");
      },
    },
  ])(
    "previews a Special of a show off the channel that $name as saving it airs it",
    async ({ copy, change }) => {
      const show = await startShow();
      await show.request(
        "DELETE",
        `${CHANNEL_URL}/programming-assignments/show`,
      );
      // No channel plays the collection, so no change regenerates one.
      await change(show);
      const special = {
        startsAt: new Date(FIXTURE_TIME + 30 * HOUR).toISOString(),
        endsAt: new Date(FIXTURE_TIME + 33 * HOUR).toISOString(),
        source: {
          kind: "collection",
          mediaCollectionId: show.collection,
          playbackMode: "chronological",
        },
      };

      const preview = await show.request(
        "POST",
        `${CHANNEL_URL}/reservations/preview`,
        special,
      );
      const saved = await saveReservation(
        show.server,
        "POST",
        `${CHANNEL_URL}/reservations`,
        special,
      );

      expect(preview).toMatchObject({
        programs: NEXT.map((episode) => ({
          mediaItemId: episodeId(episode, copy),
        })),
      });
      expect(saved.status).toBe(201);
      await expect(show.ahead()).resolves.toEqual(NEXT);
    },
  );
});
