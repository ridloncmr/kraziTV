import type { ChannelState, PlayoutItem } from "@krazitv/krazi-brain";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import {
  sendChannelDisabled,
  sendChannelNotFound,
  sendInvalidRequest,
  sendScheduleBusy,
  sendThroughOutOfRange,
} from "../../http/api-error.js";
import type { ChannelStreams } from "../../channels/contracts.js";
import { toApiTimestamp } from "../../http/api-timestamp.js";
import { resumeTime } from "../resume-message.js";
import {
  idParams,
  isoInstantField,
  windowQuery,
} from "../../http/request-schemas.js";
import { SCHEDULE_REQUEST_LIMIT_MS } from "../../schedules/schedule-coverage.js";
import type { PlayoutFailure } from "../contracts.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import type { VideoEncoderService } from "../../video-encoder/video-encoder-service.js";
import type { PlayoutService } from "../playout-service.js";
import { toApiBroadcast } from "./api-broadcast.js";

// Production callers omit `at`; tests and debugging pin the evaluation time.
const nowQuery = z.strictObject({ at: isoInstantField.optional() });

// Playout windows share the schedule route's limit, so both read the same span.
const playoutWindowQuery = windowQuery(SCHEDULE_REQUEST_LIMIT_MS);

/** Registers playout HTTP routes; validation and status mapping live only here. */
export function registerPlayoutRoutes(
  server: FastifyInstance,
  playout: PlayoutService,
  schedules: Pick<ScheduleService, "programmingTimezone">,
  channelStreams: Pick<ChannelStreams, "describe">,
  videoEncoder: Pick<VideoEncoderService, "report">,
): void {
  server.get("/channels/:id/now", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const query = nowQuery.safeParse(request.query);
    if (!query.success) {
      return sendInvalidRequest(reply, query.error);
    }

    const state = await playout.getCurrent(id, query.data.at, request.log);
    if (state.kind !== "current" && state.kind !== "no_current") {
      return sendPlayoutFailure(reply, id, state, "at");
    }
    // Asked after the schedule read, so it says what is sent as the answer
    // leaves. The runtime knows only the present, never a pinned `at`.
    const broadcast =
      query.data.at === undefined ? channelStreams.describe(id) : undefined;
    return {
      ...toApiChannelState(state, schedules.programmingTimezone()),
      broadcast:
        broadcast === undefined
          ? null
          : toApiBroadcast(broadcast, videoEncoder.report()),
    };
  });

  server.get("/channels/:id/playout", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const query = playoutWindowQuery.safeParse(request.query);
    if (!query.success) {
      return sendInvalidRequest(reply, query.error);
    }

    const timeline = await playout.getTimeline(
      id,
      query.data.start,
      query.data.end,
      request.log,
    );
    if (timeline.kind !== "timeline") {
      return sendPlayoutFailure(reply, id, timeline, "end");
    }
    return {
      channelId: timeline.channelId,
      scheduleRevision: timeline.scheduleRevision,
      items: timeline.items.map((item) =>
        toApiPlayoutItem(item, schedules.programmingTimezone()),
      ),
    };
  });
}

// Maps each playout failure to its status; a busy writer thrown by the
// coverage write is mapped by the shared error handler instead. `throughParam`
// names the query parameter that set the coverage instant.
function sendPlayoutFailure(
  reply: FastifyReply,
  channelId: string,
  failure: PlayoutFailure,
  throughParam: "at" | "end",
) {
  switch (failure.kind) {
    case "not_found":
      return sendChannelNotFound(reply, channelId);
    case "disabled":
      return sendChannelDisabled(reply, channelId);
    case "through_out_of_range":
      return sendThroughOutOfRange(reply, throughParam, failure.latestThrough);
    case "unavailable":
      return sendScheduleBusy(reply);
  }
}

// Builds the public shape field by field, so internal packaging inputs such
// as the media path and audio fact can never leak into a response.
function toApiChannelState(state: ChannelState, timeZone: string) {
  const base = {
    channelId: state.channelId,
    scheduleRevision: state.scheduleRevision,
    evaluatedAt: toApiTimestamp(state.evaluatedAt),
  };
  if (state.kind === "current") {
    return {
      ...base,
      currentItem: {
        ...toApiPlayoutItem(state.currentItem, timeZone),
        offsetMs: state.currentItem.offsetMs,
      },
      nextItem: state.nextItem && toApiPlayoutItem(state.nextItem, timeZone),
      program: state.program && {
        title: state.program.title,
        startsAt: toApiTimestamp(state.program.startsAt),
        endsAt: toApiTimestamp(state.program.endsAt),
        returnsAt:
          state.program.returnsAt === null
            ? null
            : toApiTimestamp(state.program.returnsAt),
      },
      nextProgram:
        state.nextProgram?.type === "program"
          ? {
              ...state.nextProgram,
              startsAt: toApiTimestamp(state.nextProgram.startsAt),
            }
          : state.nextProgram && toApiPlayoutItem(state.nextProgram, timeZone),
    };
  }
  return {
    ...base,
    currentItem: null,
    nextItem: null,
    program: null,
    nextProgram: null,
    reason: state.reason,
    ...(state.reason === "media_unavailable"
      ? { scheduleEntryId: state.scheduleEntryId }
      : {}),
  };
}

// Converts one item's instants; durations and offsets stay in milliseconds.
// Planned off-air time carries only its interval, whose end is the resume time,
// also worded in the programming timezone for the Program Guide.
function toApiPlayoutItem(item: PlayoutItem, timeZone: string) {
  if (item.type === "off_air") {
    return {
      type: item.type,
      startsAt: toApiTimestamp(item.startsAt),
      endsAt: toApiTimestamp(item.endsAt),
      resumeTime: resumeTime(item.endsAt, timeZone),
    };
  }
  return {
    type: item.type,
    scheduleEntryId: item.scheduleEntryId,
    ...(item.type === "clip" ? { clipKind: item.clipKind } : {}),
    mediaItemId: item.mediaItemId,
    title: item.title,
    startsAt: toApiTimestamp(item.startsAt),
    endsAt: toApiTimestamp(item.endsAt),
    durationMs: item.durationMs,
    startOffsetMs: item.startOffsetMs,
    createdAt: toApiTimestamp(item.createdAt),
    updatedAt: toApiTimestamp(item.updatedAt),
  };
}
