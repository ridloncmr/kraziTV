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
import { bucketFingerprint } from "../persistence/bucket-rows.js";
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

// Replaces the whole bucket, members in saved order; none turns it off. The
// fingerprint is required, so no screen can write from a list it never read.
const bucketBody = z.strictObject({
  fingerprint: z.string(),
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
    return resolved.map((contents) => {
      const { bucket, members, givesWindow } = contents;
      // An infomercial longer than its window never airs, so it adds no variety.
      const airing = contents.clipsInWindow ?? contents.clips;
      return {
        bucket,
        fingerprint: bucketFingerprint(members),
        clipCount: airing.length,
        totalDurationMs: airing.reduce((sum, clip) => sum + clip.durationMs, 0),
        members,
        // Left out of every other bucket's answer, where it is undefined.
        givesWindow,
      };
    });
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
      "bucket_changed",
      configurationChange(id, "replaced", (trx, now) =>
        buckets.replace(trx, id, bucket, body.data, now),
      ),
    );
    switch (result.kind) {
      case "replaced":
      case "unchanged":
        return result.contents;
      case "channel_not_found":
        return sendChannelNotFound(reply, id);
      case "out_of_date":
        return sendApiError(
          reply,
          409,
          "bucket_out_of_date",
          "The bucket no longer holds what this change was built from",
          { channelId: id, bucket },
        );
      default:
        return sendMemberRefused(reply, result);
    }
  });
}
