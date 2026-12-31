import { expect, test } from "@playwright/test";
import {
  DEFAULT_BROADCAST_PROFILE,
  type BroadcastProfile,
  type PlanReason as PlannedReason,
} from "../../../packages/signal/src/krazi-morph/contracts.js";
import { planPackaging } from "../../../packages/signal/src/krazi-morph/plan-packaging.js";
import type {
  ItemFailure as PackagingFailure,
  SignalPlayoutItem,
} from "../../../packages/signal/src/signal-packager/contracts.js";
import type {
  CurrentEncoder,
  EncoderCheckResult,
} from "../../../packages/signal/src/video-encoder/contracts.js";
import { ControlledChannelStreams } from "../../server/src/testing/controlled-channel-streams.js";
import {
  encoderStateOver,
  vaapiCheckResult,
} from "../../server/src/testing/encoder-states.js";
import { seedScheduleScenario } from "../../server/src/testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../server/src/testing/test-environment.js";
import { VideoEncoderService } from "../../server/src/video-encoder/video-encoder-service.js";
import type {
  ItemFailure,
  PlanReason,
} from "../src/http/contracts/broadcast.js";
import { sendingWords } from "../src/live-monitor/broadcast/broadcast-words.js";
import { cartoonBroadcast } from "../src/testing/admin-fixtures.js";
import { declineTmdbReminder } from "../src/testing/declined-tmdb-reminder.js";
import {
  detachBrowserApi,
  injectBrowserApi,
} from "../src/testing/injected-api.js";

// Every reason kraziMorph can give, and every failure a stand-in can cover,
// must have words here, or this file fails the typecheck: the web app's
// contract is its own copy of both unions.
const toWireReason = (reason: PlannedReason): PlanReason => reason;
const toWireFailure = (failure: PackagingFailure): ItemFailure => failure;

const CHANNEL_ID = "channel-fixture-001";
const { sourceFacts } = cartoonBroadcast.item;
const CARTOON = {
  kind: "program",
  channelId: CHANNEL_ID,
  scheduleEntryId: "entry-001",
  mediaItemId: "item-001",
  mediaPath: "/media/movies/item-001.mkv",
  hasAudio: true,
  hasVideo: true,
  sourceFacts,
  sourceHints: null,
  canvasSource: null,
  clipLoudness: null,
  startsAt: 0,
  startOffsetMs: 0,
  mediaOffsetMs: 0,
  airsAt: 0,
  playDurationMs: 1_200_000,
  blackTailMs: 0,
  stopsMidMedia: false,
} satisfies SignalPlayoutItem;
const PROCESSOR: CurrentEncoder = { hardware: null, because: "none_found" };

/** Plans the cartoon as kraziMorph does after a channel's first program. */
function planCartoon(
  profile: Partial<BroadcastProfile> = {},
  encoder = PROCESSOR,
) {
  return planPackaging(CARTOON, {
    profile: { ...DEFAULT_BROADCAST_PROFILE, ...profile },
    encoder,
    startsSession: false,
    previous: undefined,
  });
}

test.afterEach(async ({ page }) => {
  await detachBrowserApi(page);
  await cleanUpTestEnvironment();
});

test("Live Monitor explains the broadcast in the owner's words", async ({
  page,
}) => {
  await declineTmdbReminder(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const streams = new ControlledChannelStreams();
  let found: EncoderCheckResult = {
    encoder: null,
    maxCeiling: 1080,
    candidates: [{ ...vaapiCheckResult.candidates[0], status: "failed" }],
  };
  const encoderState = encoderStateOver(() => Promise.resolve(found));
  await encoderState.check();
  const { server } = await startTestServer({
    seed: async (db) => {
      await seedScheduleScenario(db, {
        items: [{ durationMs: 1_200_000 }],
        source: "chronological",
      });
    },
    overrides: (db) => ({
      channelStreams: streams,
      videoEncoder: new VideoEncoderService(db, encoderState),
    }),
  });
  await injectBrowserApi(page, server);
  await page.goto("/");
  await page
    .getByLabel("Desktop programs")
    .getByRole("button", { name: "Live Monitor", exact: true })
    .click();
  const monitor = page.getByRole("region", {
    name: "Live Monitor",
    exact: true,
  });
  const panel = monitor.getByRole("group", { name: "Broadcast", exact: true });
  await expect(panel).toContainText(
    "Nothing is being sent; kraziTV encodes only while someone watches.",
  );

  const plan = planCartoon();
  const airing = {
    item: {
      kind: "program",
      scheduleEntryId: CARTOON.scheduleEntryId,
      mediaItemId: CARTOON.mediaItemId,
      startsAt: 0,
      sourceFacts,
    },
    plan,
    standIn: null,
  } as const;
  streams.broadcasts.set(CHANNEL_ID, airing);
  const refresh = monitor.getByRole("button", { name: "Refresh" });
  await refresh.click();

  await expect(panel.getByRole("definition").nth(0)).toHaveText(
    "640x480 4:3, 15 fps, MPEG-4, progressive (detected), stereo",
  );
  await expect(panel.getByRole("definition").nth(1)).toHaveText(
    "640x480, 15 fps, H.264 on the processor, Normal quality, Medium effort",
  );
  const reasons = panel.getByRole("listitem");
  await expect(reasons).toHaveCount(plan.reasons.length);
  await expect(reasons.nth(0)).toHaveText(
    "Picture size is Match each show, so the file keeps its size.",
  );
  await expect(
    panel.getByText(
      "No graphics chip found that can encode, so the processor does.",
      { exact: true },
    ),
  ).toBeVisible();
  // The server also answers a candidate's device path, never for the owner.
  await expect(panel).not.toContainText("/dev/");
  // Each reason lines up beside its label rather than under it.
  const label = await panel.getByText("Because").boundingBox();
  const first = await reasons.nth(0).boundingBox();
  expect(first!.x).toBeGreaterThan(label!.x + label!.width);
  expect(Math.abs(first!.y - label!.y)).toBeLessThan(4);

  streams.broadcasts.set(CHANNEL_ID, {
    ...airing,
    standIn: toWireFailure({ code: "media_unavailable" }),
  });
  // A chip that works, then keeps failing on files the processor can encode.
  found = vaapiCheckResult;
  await encoderState.check();
  for (let retry = 0; retry < 3; retry += 1)
    encoderState.recordSoftwareRetryReady();
  await refresh.click();
  await expect(
    panel.getByText("Showing the Programming offline card", { exact: true }),
  ).toBeVisible();
  await expect(reasons).toHaveText([
    "The program's file is missing or can't be opened. Check the Media Library.",
    "The graphics chip stopped encoding after repeated errors, so the processor is doing it. Test it again in Account Settings.",
  ]);
});

test("names every quality and effort kraziMorph can plan as the Broadcast tab does", () => {
  const encoders: [string, CurrentEncoder][] = [
    ["processor", PROCESSOR],
    ["graphics chip", { hardware: { name: "h264_nvenc" }, maxCeiling: 1080 }],
    ["graphics chip", { hardware: vaapiCheckResult.encoder, maxCeiling: 1080 }],
  ];
  const qualities = { better: "Sharper", normal: "Normal", smaller: "Lighter" };
  const efforts = {
    low: "Low",
    medium: "Medium",
    high: "High",
    highest: "Highest",
  };
  for (const [place, encoder] of encoders)
    for (const [quality, qualityName] of Object.entries(qualities))
      for (const [effort, effortName] of Object.entries(efforts)) {
        const profile = { quality, effort } as Partial<BroadcastProfile>;
        const plan = planCartoon(profile, encoder);
        const reasons = plan.reasons.map(toWireReason);
        const words = sendingWords({
          ...cartoonBroadcast,
          plan: { ...plan, reasons },
        });
        const effortWords =
          plan.video.encoder === "h264_vaapi" ? "" : `, ${effortName} effort`;
        expect(words).toBe(
          `640x480, 15 fps, H.264 on the ${place}, ${qualityName} quality${effortWords}`,
        );
      }
});
