// Planned off-air time on the signal port (programming spec 0006, ADR 0024):
// the adapter words it in the programming timezone, following selection walks
// through it, and the coordinator revalidates it by its end.
import { DEFAULT_BROADCAST_PROFILE } from "@krazitv/signal";
import { afterEach, describe, expect, it, vi } from "vitest";

import { iso, send, windowUrl } from "../../testing/api-requests.js";
import {
  readGuideProgrammes,
  xmltvTimestamp,
} from "../../testing/xmltv-programmes.js";
import { minutesAfterFixtureTime } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  readOnlyScheduleState,
  readScheduleEntries,
} from "../../testing/schedule-fixtures.js";
import {
  insertMovie,
  reserveItems,
  saveReservation,
} from "../../testing/reservation-fixtures.js";
import { startScheduleScenarioServer } from "../../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import { resumeMessage } from "../../playout/resume-message.js";
import { SignalPlayoutAdapter } from "./signal-playout-adapter.js";
import { SqliteTransitionCoordinator } from "./sqlite-transition-coordinator.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const at = minutesAfterFixtureTime;
// The IDs seedScheduleScenario writes; its episodes run 22, 23, and 24 minutes.
const CHANNEL_ID = channelFixture.id;
// 01:00 UTC on 2024-01-01 is 7:00 PM the evening before in Chicago.
const TIME_ZONE = "America/Chicago";
const MESSAGE = "Programming resumes at 7:00 PM";

// The episodes air 0-22 and 22-45; the third would end at 69, so off-air time
// covers 45-60 before a 90-minute movie reserved at 60.
async function reservedAtSixty() {
  const context = await startScheduleScenarioServer();
  const movie = await insertMovie(context.db);
  const reservationUrl = await reserveItems(context.server, at(60), [movie]);
  const adapter = new SignalPlayoutAdapter(
    context.dependencies.playout,
    context.dependencies.channels,
    recordingLog(),
    TIME_ZONE,
  );
  const coordinator = new SqliteTransitionCoordinator(
    context.db,
    context.clock.now,
    { writeAuthorityWaitMs: 1_000 },
  );
  return {
    ...context,
    adapter,
    coordinator,
    reservationUrl,
  };
}

describe("resumeMessage", () => {
  it("words the resume time in the programming timezone, in 12-hour form with plain spaces", () => {
    expect(resumeMessage(at(60), TIME_ZONE)).toBe(MESSAGE);
    expect(resumeMessage(Date.parse("2024-01-01T20:30:00Z"), "UTC")).toBe(
      "Programming resumes at 8:30 PM",
    );
  });
});

describe("planned off-air time on the signal port", () => {
  it("answers a tune during off-air time with the off-air interval, its join offset, and its message", async () => {
    const { adapter, db } = await reservedAtSixty();

    const current = await adapter.getCurrent(CHANNEL_ID, at(50));

    expect(current).toEqual({
      status: "current",
      channelId: CHANNEL_ID,
      scheduleRevision: (await readOnlyScheduleState(db)).schedule_revision,
      evaluatedAt: at(50),
      mediaOffsetMs: 5 * MINUTE,
      item: {
        kind: "off_air",
        channelId: CHANNEL_ID,
        scheduleRevision: (await readOnlyScheduleState(db)).schedule_revision,
        startsAt: at(45),
        endsAt: at(60),
        message: MESSAGE,
      },
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
    });
  });

  it("walks following selection from the program into off-air time and from off-air time into the reserved program", async () => {
    const { adapter, db } = await reservedAtSixty();
    // Saving the reservation regenerated the second episode under a new ID.
    const second = (await readScheduleEntries(db, CHANNEL_ID)).find(
      (entry) => entry.ends_at === at(45),
    );

    const afterProgram = await adapter.getFollowing(
      CHANNEL_ID,
      { kind: "program", scheduleEntryId: second?.id ?? "" },
      2,
    );
    const afterOffAir = await adapter.getFollowing(
      CHANNEL_ID,
      { kind: "off_air", endsAt: at(60) },
      1,
    );

    expect(afterProgram).toMatchObject({
      status: "selected",
      items: [
        { kind: "off_air", startsAt: at(45), endsAt: at(60) },
        { kind: "program", mediaItemId: "movies-1", startsAt: at(60) },
      ],
    });
    expect(afterOffAir).toMatchObject({
      status: "selected",
      items: [{ kind: "program", mediaItemId: "movies-1", startsAt: at(60) }],
    });
  });

  it("reports off-air time as current on the now route instead of a schedule gap", async () => {
    const { server } = await reservedAtSixty();

    const now = await send(
      server,
      "GET",
      `/channels/${CHANNEL_ID}/now?at=${iso(at(50))}`,
    );

    expect(now.body).toMatchObject({
      currentItem: {
        type: "off_air",
        startsAt: iso(at(45)),
        endsAt: iso(at(60)),
        offsetMs: 5 * MINUTE,
      },
      nextItem: { type: "program", mediaItemId: "movies-1" },
    });
    expect(now.body.reason).toBeUndefined();
  });

  it("commits a prepared off-air interval at its boundary while it still ends where its cursor says", async () => {
    const { coordinator, clock, db } = await reservedAtSixty();
    clock.set(at(45));
    const commit = vi.fn();

    await expect(
      coordinator.commitPreparedTransition(
        {
          channelId: CHANNEL_ID,
          cursor: { kind: "off_air", endsAt: at(60) },
          scheduleRevision: (await readOnlyScheduleState(db)).schedule_revision,
        },
        commit,
      ),
    ).resolves.toBe("committed");
    expect(commit).toHaveBeenCalledOnce();
  });

  it("reports an off-air preparation stale after a reservation edit moves its end", async () => {
    const { coordinator, clock, db, server, reservationUrl } =
      await reservedAtSixty();
    const prepared = {
      channelId: CHANNEL_ID,
      cursor: { kind: "off_air" as const, endsAt: at(60) },
      scheduleRevision: (await readOnlyScheduleState(db)).schedule_revision,
    };
    // The worker prepared the off-air interval; then the owner moved the movie
    // to 75.
    await saveReservation(server, "PATCH", reservationUrl, {
      startsAt: iso(at(75)),
      source: { kind: "media_items", mediaItemIds: ["movies-1"] },
    });
    clock.set(at(45));
    const commit = vi.fn();

    await expect(
      coordinator.commitPreparedTransition(prepared, commit),
    ).resolves.toBe("stale");
    // Even under the new revision, no off-air interval ends at 60 any more.
    await expect(
      coordinator.commitPreparedTransition(
        {
          ...prepared,
          scheduleRevision: (await readOnlyScheduleState(db)).schedule_revision,
        },
        commit,
      ),
    ).resolves.toBe("stale");
    expect(commit).not.toHaveBeenCalled();
  });
});

describe("planned off-air time in playout reads", () => {
  it("lists off-air time in timeline windows that start and end inside it, from the program before it", async () => {
    const { dependencies } = await reservedAtSixty();
    const log = recordingLog();

    const startsInside = await dependencies.playout.getTimeline(
      CHANNEL_ID,
      at(50),
      at(70),
      log,
    );
    const endsInside = await dependencies.playout.getTimeline(
      CHANNEL_ID,
      at(30),
      at(50),
      log,
    );

    expect(startsInside).toMatchObject({
      items: [
        { type: "off_air", startsAt: at(45), endsAt: at(60) },
        { type: "program", mediaItemId: "movies-1" },
      ],
    });
    expect(endsInside).toMatchObject({
      items: [
        { type: "program", endsAt: at(45) },
        { type: "off_air", startsAt: at(45), endsAt: at(60) },
      ],
    });
  });

  it("walks several items through off-air time and reports an off-air cursor no off-air interval ends at as stale", async () => {
    const { dependencies, db } = await reservedAtSixty();
    const log = recordingLog();
    const first = (await readScheduleEntries(db, CHANNEL_ID))[0];

    const chain = await dependencies.playout.getFollowing(
      CHANNEL_ID,
      { kind: "program", scheduleEntryId: first?.id ?? "", position: 0 },
      3,
      log,
    );
    const stale = await dependencies.playout.getFollowing(
      CHANNEL_ID,
      { kind: "off_air", endsAt: at(55) },
      1,
      log,
    );

    expect(chain).toMatchObject({
      status: "selected",
      items: [
        { type: "program", startsAt: at(22) },
        { type: "off_air", startsAt: at(45), endsAt: at(60) },
        { type: "program", mediaItemId: "movies-1" },
      ],
    });
    expect(stale).toMatchObject({ status: "stale_entry", items: [] });
  });
});

describe("planned off-air time in guide output", () => {
  it("lists off-air time apart from schedule entries, with its resume time, and as an Off air XMLTV programme", async () => {
    const { server } = await reservedAtSixty();

    const window = await send(
      server,
      "GET",
      windowUrl(`/channels/${CHANNEL_ID}/schedule`, at(30), at(70)),
    );
    const guide = await server.inject("/plex/xmltv.xml");

    // The scenario server evaluates in UTC, so programming resumes at 1:00 AM.
    expect(window.body.offAirIntervals).toEqual([
      { startsAt: iso(at(45)), endsAt: iso(at(60)), resumeTime: "1:00 AM" },
    ]);
    expect(
      (window.body.entries as { startsAt: string }[]).map(
        (entry) => entry.startsAt,
      ),
    ).toEqual([iso(at(22)), iso(at(60))]);
    // Plex lists 45-60 as Off air between the episode and the movie (ADR 0022).
    const programmes = readGuideProgrammes(guide.body);
    expect(
      programmes.slice(0, 4).map(({ start, title }) => [start, title]),
    ).toEqual([
      [xmltvTimestamp(at(0)), expect.not.stringMatching(/^Off air$/)],
      [xmltvTimestamp(at(22)), expect.not.stringMatching(/^Off air$/)],
      [xmltvTimestamp(at(45)), "Off air"],
      [xmltvTimestamp(at(60)), expect.not.stringMatching(/^Off air$/)],
    ]);
    expect(guide.body).toContain(
      "<desc>Programming resumes at 1:00 AM.</desc>",
    );
  });

  it("words the off-air resume time on the now route", async () => {
    const { server } = await reservedAtSixty();

    const now = await send(
      server,
      "GET",
      `/channels/${CHANNEL_ID}/now?at=${iso(at(50))}`,
    );

    expect(now.body.currentItem).toMatchObject({
      type: "off_air",
      resumeTime: "1:00 AM",
    });
  });
});
