// Serves live channels over a scripted or real packager in tests only; production code must never import this module.
import {
  SystemRuntime,
  type ChannelStreamManagerContract,
  type TimerScheduler,
} from "@krazitv/signal";
import type { Kysely } from "kysely";
import { pino } from "pino";

import { composeChannelStreamManager } from "../channels/runtime/channel-stream-composition.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { PlayoutService } from "../playout/playout-service.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import type { composeVideoEncoding } from "../video-encoder/video-encoding-composition.js";
import { FIXTURE_TIME } from "./catalog-fixtures.js";
import { manualClock } from "./manual-clock.js";
import { sequentialIds } from "./record-sources.js";
import { RecordingSignalPackager } from "./recording-signal-packager.js";
import {
  seedScheduleScenario,
  type ScheduleScenarioOptions,
} from "./schedule-fixtures.js";
import { ScriptedSignalPackager } from "./scripted-signal-packager.js";
import { cleanUpTestEnvironment, startTestServer } from "./test-environment.js";

const MINUTE = 60_000;
/** Eight minutes into the second of the three chronological episodes. */
export const MID_SECOND = FIXTURE_TIME + 30 * MINUTE;
const EPISODES: ScheduleScenarioOptions = {
  items: [22, 23, 24].map((minutes) => ({ durationMs: minutes * MINUTE })),
  source: "chronological",
};

const managers: ChannelStreamManagerContract[] = [];

/** Settles managers before the database closes, because a worker reads playout. */
export async function cleanUpStreamingServers(): Promise<void> {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  await cleanUpTestEnvironment();
}

/**
 * Composes the real manager over the scenario, by default with a scripted
 * packager in place of FFmpeg, serving both tunes and administrative stops. The
 * schedule anchors at FIXTURE_TIME on startup; the clock then moves to
 * `MID_SECOND` unless told where. Clean up with `cleanUpStreamingServers`.
 */
export async function startStreamingServer(
  scenario: Partial<ScheduleScenarioOptions> = {},
  {
    composeEncoding,
    timers = new SystemRuntime(),
    dataDirectory,
    seed,
    startAt = MID_SECOND,
    ...options
  }: {
    startupTimeoutMs?: number;
    /** Runs the workers' sleeps and deadlines; real timers unless given. */
    timers?: TimerScheduler;
    /** Where the database lives, for a test that opens it a second time. */
    dataDirectory?: string;
    /** Adds rows to the scenario before the schedule is generated. */
    seed?: (db: Kysely<DatabaseSchema>) => Promise<void>;
    /** Where the clock stands once the server has started. */
    startAt?: number;
    /** Encodes with the real packager and its encoder setting instead. */
    composeEncoding?: (
      db: Kysely<DatabaseSchema>,
    ) => ReturnType<typeof composeVideoEncoding>;
  } = {},
) {
  const clock = manualClock(FIXTURE_TIME);
  const packager = new ScriptedSignalPackager();
  let recording = new RecordingSignalPackager(packager);
  const { server, db, dependencies } = await startTestServer({
    dataDirectory,
    seed: async (db) => {
      await seedScheduleScenario(db, { ...EPISODES, ...scenario });
      await seed?.(db);
    },
    overrides: (db, defaults) => {
      const schedules = new ScheduleService(db, {
        now: clock.now,
        createId: sequentialIds("entry"),
      });
      const playout = new PlayoutService(db, schedules);
      const encoding = composeEncoding?.(db);
      if (encoding !== undefined) {
        recording = new RecordingSignalPackager(encoding.packager);
      }
      const manager = composeChannelStreamManager({
        db,
        playout,
        channels: defaults.channels,
        log: pino({ level: "silent" }),
        programmingTimezone: "UTC",
        packager: recording,
        runtime: {
          now: clock.now,
          setTimeout: (callback, delayMs) =>
            timers.setTimeout(callback, delayMs),
        },
        ...options,
      });
      managers.push(manager);
      // One manager serves tunes and administrative stops, as in index.ts.
      return {
        schedules,
        playout,
        channelStreams: manager,
        channelRuntime: manager,
        ...(encoding && { videoEncoder: encoding.videoEncoder }),
      };
    },
  });
  await server.ready();
  clock.set(startAt);
  return { server, db, packager, recording, clock, dependencies };
}
