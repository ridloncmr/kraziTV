import { findCalendarProblem } from "@krazitv/krazi-brain";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import {
  sendApiError,
  sendChannelNotFound,
  sendInvalidRequest,
} from "../../http/api-error.js";
import {
  idParams,
  memberSourceField,
  refuseRepeatedSources,
  timeWindowField,
} from "../../http/request-schemas.js";
import { sendMemberRefused } from "../../programming-assignments/routes/assignment-refusals.js";
import { configurationChange } from "../../schedules/channel-input-change.js";
import type { ScheduleService } from "../../schedules/schedule-service.js";
import type { BucketRepository } from "../persistence/bucket-repository.js";
import { BUCKETS } from "../contracts.js";

// Hours obey the calendar rule a programming rule's window does; left out,
// the member may air any time.
const hoursField = timeWindowField
  .superRefine((window, context) => {
    const problem = findCalendarProblem({
      dates: { kind: "any" },
      weekdays: null,
      window,
    });
    if (problem !== null) {
      context.addIssue({
        code: "custom",
        message: problem.message,
        // The rule names its own field `window`; here that is `hours`.
        path: problem.field.slice(1),
      });
    }
  })
  .nullable()
  .default(null);

// Replaces the whole bucket, members in saved order; none turns it off.
const bucketBody = z.strictObject({
  members: z
    .array(z.strictObject({ source: memberSourceField, hours: hoursField }))
    .superRefine((members, context) =>
      refuseRepeatedSources(
        members.map(({ source }) => source),
        context,
      ),
    ),
});

const bucketParams = idParams.extend({ bucket: z.string() });

/** Registers the routes that read a channel's buckets and replace one; validation and status mapping live only here. */
export function registerBucketRoutes(
  server: FastifyInstance,
  buckets: BucketRepository,
  schedules: ScheduleService,
): void {
  server.get("/channels/:id/buckets", async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const resolved = await buckets.readForChannel(id);
    if (resolved === undefined) return sendChannelNotFound(reply, id);
    // The clips themselves can number thousands, so the API only counts them.
    return resolved.map(({ bucket, members, clips }) => ({
      bucket,
      clipCount: clips.length,
      totalDurationMs: clips.reduce((sum, clip) => sum + clip.durationMs, 0),
      members,
    }));
  });

  server.put("/channels/:id/buckets/:bucket", async (request, reply) => {
    const { id, bucket: name } = bucketParams.parse(request.params);
    const bucket = BUCKETS.find((known) => known === name);
    if (bucket === undefined) {
      return sendApiError(
        reply,
        404,
        "bucket_not_found",
        "A channel has no such bucket",
        { bucket: name },
      );
    }
    const body = bucketBody.safeParse(request.body);
    if (!body.success) {
      return sendInvalidRequest(reply, body.error);
    }
    const result = await schedules.applyInputChange(
      request.log,
      // What this bucket holds changed, as a collection's membership does.
      "membership_changed",
      configurationChange(id, "replaced", (trx, now) =>
        buckets.replace(trx, id, bucket, body.data.members, now),
      ),
    );
    switch (result.kind) {
      case "replaced":
      case "unchanged":
        return result.contents;
      case "channel_not_found":
        return sendChannelNotFound(reply, id);
      default:
        return sendMemberRefused(reply, result);
    }
  });
}
