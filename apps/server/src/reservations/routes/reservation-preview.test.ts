import { afterEach, describe, expect, it } from "vitest";

import { iso, send, windowUrl } from "../../testing/api-requests.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { recordingLog } from "../../testing/recording-log.js";
import { expectRefusal } from "../../testing/refusal-details.js";
import {
  FILM_MS,
  insertFilmSeries,
  insertMovie,
  saveReservation,
} from "../../testing/reservation-fixtures.js";
import {
  insertCollectionOfItems,
  readOnlyScheduleState,
  readScheduleEntries,
} from "../../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const at = minutesAfterFixtureTime;
// The IDs seedScheduleScenario writes; its episodes run 22, 23, and 24 minutes.
const CHANNEL_ID = channelFixture.id;
const RESERVATIONS = `/channels/${CHANNEL_ID}/reservations`;
const PREVIEW = `${RESERVATIONS}/preview`;

// The episode scenario on a covered schedule with a 90-minute movie.
async function scheduled() {
  const context = await startScheduleScenarioServer();
  const movie = await insertMovie(context.db);
  await send(
    context.server,
    "GET",
    windowUrl(`/channels/${CHANNEL_ID}/schedule`, T0, at(60)),
  );
  return { ...context, movie };
}

// The movie reserved at `startsAt`, with a program-derived end unless given one.
const movieAt = (movie: string, startsAt: number, endsAt?: number) => ({
  startsAt: iso(startsAt),
  ...(endsAt === undefined ? {} : { endsAt: iso(endsAt) }),
  source: { kind: "media_items", mediaItemIds: [movie] },
});

describe("POST /channels/:id/reservations/preview", () => {
  it("previews exactly what saving the reservation then produces", async () => {
    const { server, db, movie } = await scheduled();
    const revision = (await readOnlyScheduleState(db)).programming_revision;

    const preview = await send(server, "POST", PREVIEW, movieAt(movie, at(60)));

    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({
      programmingRevision: revision,
      commitment: "exact",
      startsAt: iso(at(60)),
      endsAt: iso(at(150)),
      endKind: "program_derived",
      beyondHorizon: false,
      programs: [
        {
          mediaItemId: movie,
          title: movie,
          startsAt: iso(at(60)),
          endsAt: iso(at(150)),
          estimated: false,
        },
      ],
      // The third episode would end at 69, so it waits until after the movie.
      offAirBefore: { startsAt: iso(at(45)), endsAt: iso(at(60)) },
      offAirInside: null,
      deferredProgram: { mediaItemId: "item-003", title: "Item 3" },
      resumesWith: {
        mediaItemId: "item-003",
        title: "Item 3",
        startsAt: iso(at(150)),
      },
      conflicts: [],
    });

    await saveReservation(server, "POST", RESERVATIONS, movieAt(movie, at(60)));
    const saved = await send(
      server,
      "GET",
      windowUrl(`/channels/${CHANNEL_ID}/schedule`, at(40), at(160)),
    );
    expect(saved.body.offAirIntervals).toMatchObject([
      preview.body.offAirBefore,
    ]);
    expect(
      (saved.body.entries as { mediaItemId: string; startsAt: string }[]).map(
        ({ mediaItemId, startsAt }) => ({ mediaItemId, startsAt }),
      ),
    ).toEqual([
      { mediaItemId: "item-002", startsAt: iso(at(22)) },
      { mediaItemId: movie, startsAt: iso(at(60)) },
      { mediaItemId: "item-003", startsAt: iso(at(150)) },
    ]);
  });

  it("continues a random order nothing on the channel plays any more, as saving does", async () => {
    const { server, db, clock, dependencies } =
      await startScheduleScenarioServer({
        items: Array.from({ length: 12 }, () => ({ durationMs: 60 * MINUTE })),
        source: "random",
      });
    clock.set(at(5 * 60));
    await db
      .updateTable("programming_source_assignments")
      .set({ playback_mode: "chronological" })
      .execute();
    await dependencies.schedules.regenerate(CHANNEL_ID, recordingLog());
    const special = {
      startsAt: iso(at(10 * 60)),
      endsAt: iso(at(14 * 60)),
      source: {
        kind: "collection",
        mediaCollectionId: collectionFixture.id,
        playbackMode: "random",
      },
    };

    const preview = await send(server, "POST", PREVIEW, special);
    await saveReservation(server, "POST", RESERVATIONS, special);

    const aired = (await readScheduleEntries(db, CHANNEL_ID)).filter(
      (entry) => entry.playback_mode === "random" && entry.starts_at >= at(600),
    );
    expect(aired).toHaveLength(4);
    expect(
      (preview.body.programs as { mediaItemId: string }[]).map(
        ({ mediaItemId }) => mediaItemId,
      ),
    ).toEqual(aired.map((entry) => entry.media_item_id));
  });

  it("writes nothing and leaves the schedule revision unchanged", async () => {
    const { server, db, movie } = await scheduled();
    const before = await readScheduleEntries(db, CHANNEL_ID);
    const revision = (await readOnlyScheduleState(db)).schedule_revision;

    await send(server, "POST", PREVIEW, movieAt(movie, at(60)));

    expect((await readOnlyScheduleState(db)).schedule_revision).toBe(revision);
    await expect(readScheduleEntries(db, CHANNEL_ID)).resolves.toEqual(before);
    await expect(send(server, "GET", RESERVATIONS)).resolves.toMatchObject({
      body: [],
    });
  });

  it("shows the unused time inside an explicit range as off-air time", async () => {
    const { server, movie } = await scheduled();

    const preview = await send(
      server,
      "POST",
      PREVIEW,
      movieAt(movie, at(60), at(180)),
    );

    expect(preview.body).toMatchObject({
      endKind: "explicit",
      offAirInside: { startsAt: iso(at(150)), endsAt: iso(at(180)) },
    });
  });

  it("reports why a reservation could not be saved instead of previewing it", async () => {
    const { server, movie } = await scheduled();

    const preview = await send(server, "POST", PREVIEW, movieAt(movie, at(10)));

    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      commitment: "exact",
      conflicts: [
        {
          code: "reservation_crosses_airing",
          airingEndsAt: iso(at(22)),
        },
      ],
    });
    expect(preview.body.programs).toBeUndefined();
  });

  it("refuses to preview a reservation with nothing to air on a channel with no assignments", async () => {
    // No assignment, and an empty collection, leave nothing to generate.
    const { server, db } = await startScheduleScenarioServer({ source: null });
    await insertCollectionOfItems(db, "empty", []);

    const preview = await send(server, "POST", PREVIEW, {
      startsAt: iso(at(60)),
      endsAt: iso(at(120)),
      source: {
        kind: "collection",
        mediaCollectionId: "empty",
        playbackMode: "chronological",
      },
    });

    expect(preview.status).toBe(409);
    expectRefusal(preview.body, "channel_unschedulable", {
      channelId: CHANNEL_ID,
      reason: "no_programming_assignment",
    });
  });

  it("leaves reservation programs out of the rotation turns a programming preview shows", async () => {
    const { server, movie } = await scheduled();
    await saveReservation(server, "POST", RESERVATIONS, movieAt(movie, at(60)));

    const programming = await send(
      server,
      "GET",
      `/channels/${CHANNEL_ID}/programming-preview`,
    );

    const aired = (
      programming.body.turns as { programs: { mediaItemId: string }[] }[]
    ).flatMap((turn) => turn.programs.map(({ mediaItemId }) => mediaItemId));
    expect(aired.length).toBeGreaterThan(0);
    expect(aired).not.toContain(movie);
  });

  describe("beyond the horizon", () => {
    const DAY = 24 * 60 * MINUTE;
    const later = T0 + 5 * DAY;

    it("says the surrounding schedule is planned later and displaces nothing, previewing listed items exactly", async () => {
      const { server, movie } = await scheduled();

      const preview = await send(
        server,
        "POST",
        PREVIEW,
        movieAt(movie, later),
      );

      expect(preview.body).toMatchObject({
        beyondHorizon: true,
        programs: [
          { mediaItemId: movie, startsAt: iso(later), estimated: false },
        ],
        offAirBefore: null,
        deferredProgram: null,
      });
    });

    it("marks a collection's programs as estimated", async () => {
      const { server } = await scheduled();

      const preview = await send(server, "POST", PREVIEW, {
        startsAt: iso(later),
        endsAt: iso(later + 120 * MINUTE),
        source: {
          kind: "collection",
          mediaCollectionId: "movies",
          playbackMode: "chronological",
        },
      });

      expect(preview.body.beyondHorizon).toBe(true);
      expect(preview.body.programs).toMatchObject([
        { startsAt: iso(later), estimated: true },
      ]);
    });

    it("treats a special inside the horizon as planned", async () => {
      const { server } = await scheduled();

      const preview = await send(server, "POST", PREVIEW, {
        startsAt: iso(at(60)),
        endsAt: iso(at(180)),
        source: {
          kind: "collection",
          mediaCollectionId: "movies",
          playbackMode: "chronological",
        },
      });

      expect(preview.body.beyondHorizon).toBe(false);
      expect(preview.body.programs).toMatchObject([{ estimated: false }]);
    });
  });

  describe("a collection from the beginning", () => {
    // Eight films whose release order is the reverse of saved order, so the
    // ordinary rotation's next film is not the first one.
    async function films() {
      const context = await scheduled();
      return { ...context, ids: await insertFilmSeries(context.db, 8) };
    }

    const fromTheBeginning = (playbackMode: string) => ({
      startsAt: iso(at(60)),
      source: {
        kind: "collection_from_beginning",
        mediaCollectionId: "films",
        playbackMode,
      },
    });

    it("resolves every film once in release order, first film first, with a program-derived end", async () => {
      const { server, ids } = await films();

      const preview = await send(
        server,
        "POST",
        PREVIEW,
        fromTheBeginning("release"),
      );

      const firstReleased = [...ids].reverse();
      expect(preview.body).toMatchObject({
        mediaItemIds: firstReleased,
        endsAt: iso(at(60) + 8 * FILM_MS),
        endKind: "program_derived",
      });
      expect(
        (preview.body.programs as { mediaItemId: string }[]).map(
          (program) => program.mediaItemId,
        ),
      ).toEqual(firstReleased);
      const saved = await saveReservation(server, "POST", RESERVATIONS, {
        startsAt: iso(at(60)),
        source: {
          kind: "media_items",
          mediaItemIds: preview.body.mediaItemIds,
        },
      });
      expect(saved.status).toBe(201);
    });

    it("refuses a collection with an unavailable film, naming it", async () => {
      const { server, db } = await films();
      await db
        .updateTable("media_items")
        .set({ status: "missing" })
        .where("id", "=", "films-3")
        .execute();

      const preview = await send(
        server,
        "POST",
        PREVIEW,
        fromTheBeginning("release"),
      );

      expect(preview.body.conflicts).toMatchObject([
        { code: "reservation_media_unplayable", mediaItemIds: ["films-3"] },
      ]);
    });

    it("refuses random playback, and saving the collection itself, as invalid", async () => {
      const { server } = await films();

      const random = await send(
        server,
        "POST",
        PREVIEW,
        fromTheBeginning("random"),
      );
      const saved = await send(server, "POST", RESERVATIONS, {
        ...fromTheBeginning("release"),
        expectedProgrammingRevision: null,
        requestKey: "save-1",
      });

      expect(random.body.error.code).toBe("invalid_request");
      expect(saved.body.error.code).toBe("invalid_request");
    });
  });

  it("previews an edit without the special it replaces", async () => {
    const { server, movie } = await scheduled();
    const saved = await saveReservation(
      server,
      "POST",
      RESERVATIONS,
      movieAt(movie, at(60)),
    );

    const asNew = await send(server, "POST", PREVIEW, movieAt(movie, at(90)));
    const asEdit = await send(server, "POST", PREVIEW, {
      ...movieAt(movie, at(90)),
      replacesReservationId: saved.body.id,
    });

    expect(asNew.body.conflicts).toMatchObject([
      { code: "reservation_overlap" },
    ]);
    expect(asEdit.body).toMatchObject({
      conflicts: [],
      programs: [{ mediaItemId: movie, startsAt: iso(at(90)) }],
    });
  });
});
