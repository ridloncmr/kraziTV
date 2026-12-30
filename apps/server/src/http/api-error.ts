import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { WriteAuthorityBusyError } from "../database/writes/immediate-transaction.js";
import { toApiTimestamp } from "./api-timestamp.js";

type ApiErrorCode =
  | "airing_off_air_conflict"
  | "already_set_up"
  | "break_check_not_waiting"
  | "break_point_past_end"
  | "bucket_not_found"
  | "bucket_out_of_date"
  | "channel_disabled"
  | "channel_not_found"
  | "channel_number_duplicate"
  | "channel_runtime_cleanup_failed"
  | "channel_unschedulable"
  | "channels_airing"
  | "channels_left_unschedulable"
  | "episode_not_in_series"
  | "folder_no_answer"
  | "folder_not_found"
  | "folder_unreadable"
  | "forbidden_origin"
  | "internal_error"
  | "invalid_password"
  | "invalid_request"
  | "invalid_tmdb_key"
  | "mapping_changed"
  | "match_not_ambiguous"
  | "match_not_matched"
  | "match_not_rejectable"
  | "match_not_rejected"
  | "media_collection_automatic"
  | "media_collection_in_use"
  | "media_collection_manual"
  | "media_collection_not_assigned"
  | "media_collection_not_found"
  | "media_item_in_use"
  | "media_item_not_found"
  | "media_item_not_show"
  | "media_item_unavailable"
  | "media_root_disabled"
  | "media_root_duplicate"
  | "media_root_not_found"
  | "media_root_path_immutable"
  | "media_root_removal_pending"
  | "media_root_unavailable"
  | "no_current_playout"
  | "not_disc_track"
  | "not_found"
  | "playout_unavailable"
  | "preview_failed"
  | "preview_stale"
  | "programming_assignment_not_found"
  | "programming_assignment_order_mismatch"
  | "programming_member_assigned"
  | "programming_rule_not_found"
  | "programming_rule_order_mismatch"
  | "programming_rule_stretch_conflict"
  | "programming_rule_stretch_invalid"
  | "recommendation_decided"
  | "recommendation_unavailable"
  | "reservation_crosses_airing"
  | "reservation_does_not_fit"
  | "reservation_end_out_of_range"
  | "reservation_ended"
  | "reservation_in_past"
  | "reservation_media_unplayable"
  | "reservation_not_found"
  | "reservation_not_started"
  | "reservation_overlap"
  | "reservation_started"
  | "reservation_too_far"
  | "scan_cancelled"
  | "scan_in_progress"
  | "scan_not_found"
  | "schedule_busy"
  | "season_not_in_series"
  | "series_not_found"
  | "setup_required"
  | "stream_failed"
  | "stream_startup_timeout"
  | "stream_unavailable"
  | "tmdb_key_changed"
  | "tmdb_key_rejected"
  | "tmdb_key_required"
  | "tmdb_unreachable"
  | "too_many_attempts"
  | "track_not_in_folder"
  | "unauthenticated"
  | "unknown_avatar";

/**
 * Sends the one error envelope every API client can rely on. Details add
 * code-specific fields beside code and message, never replacing them.
 */
export function sendApiError(
  reply: FastifyReply,
  statusCode: number,
  code: ApiErrorCode,
  message: string,
  details: Readonly<Record<string, unknown>> = {},
): FastifyReply {
  return reply
    .status(statusCode)
    .send({ error: { ...details, code, message } });
}

/**
 * Every body failure shares one code. `details.fields` names each failing
 * field by its dotted path and Zod issue code, so the web app can say what
 * to change, with the limit or problem kind it words that change from; the
 * message lists the issues plainly for logs and tests, never as Zod's
 * decorated printout (release-polish spec 0002).
 */
export function sendInvalidRequest(
  reply: FastifyReply,
  error: z.ZodError,
): FastifyReply {
  const fields = error.issues.map((issue) => ({
    path: z.core.toDotPath(issue.path),
    code: issue.code,
    ...issueDetails(issue),
  }));
  const message = error.issues
    .map((issue, index) => {
      const path = fields[index]?.path ?? "";
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    })
    .join("; ");
  return sendApiError(reply, 400, "invalid_request", message, { fields });
}

/**
 * The values beside an issue's code that the web words a refusal from, so
 * it never keeps its own copy of the server's limits or matches prose
 * (release-polish decision 15): a numeric `maximum` or `minimum`, and the
 * `problemKind` a custom issue carries in its params. Only new keys, so a
 * client reading `path` and `code` alone is unaffected.
 */
function issueDetails(issue: z.core.$ZodIssue): Record<string, unknown> {
  const details: Record<string, unknown> = {};
  if (issue.code === "too_big" && typeof issue.maximum === "number") {
    details.maximum = issue.maximum;
  }
  if (issue.code === "too_small" && typeof issue.minimum === "number") {
    details.minimum = issue.minimum;
  }
  const problemKind: unknown =
    issue.code === "custom" ? issue.params?.problemKind : undefined;
  if (typeof problemKind === "string") details.problemKind = problemKind;
  return details;
}

/** One 404 shape for every route that addresses a channel, in any domain. */
export function sendChannelNotFound(
  reply: FastifyReply,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    404,
    "channel_not_found",
    "The channel does not exist",
    { channelId: id },
  );
}

/** One 409 shape for every route a disabled channel cannot serve, in any domain. */
export function sendChannelDisabled(
  reply: FastifyReply,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    409,
    "channel_disabled",
    "The channel is disabled",
    { channelId: id },
  );
}

/**
 * One retryable 503 for every schedule read or write that could not get or
 * keep write authority, whether the writer stayed busy or won a race.
 */
export function sendScheduleBusy(reply: FastifyReply): FastifyReply {
  return sendApiError(
    reply,
    503,
    "schedule_busy",
    "kraziTV is busy saving another change. Try again in a moment.",
    { retryable: true },
  );
}

/**
 * One 400 shape for every schedule or playout request whose coverage instant
 * lies past the request limit. `param` names the query or body field that
 * set the instant, in `details.fields` as a body failure would, so the
 * client knows which value to change.
 */
export function sendThroughOutOfRange(
  reply: FastifyReply,
  param: string,
  latestThrough: number,
): FastifyReply {
  const latest = toApiTimestamp(latestThrough);
  return sendApiError(
    reply,
    400,
    "invalid_request",
    `${param} must not be after ${latest}`,
    { fields: [{ path: param, code: "too_big" }], latestThrough: latest },
  );
}

/** One 404 shape for every route that addresses a media root, in any domain. */
export function sendMediaRootNotFound(
  reply: FastifyReply,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    404,
    "media_root_not_found",
    "The media root does not exist",
    { mediaRootId: id },
  );
}

/** One 404 shape for every route that names a folder holding no cataloged file. */
export function sendFolderNotFound(
  reply: FastifyReply,
  folder: { mediaRootId: string; path: string },
): FastifyReply {
  return sendApiError(
    reply,
    404,
    "folder_not_found",
    "No cataloged file is in this folder",
    { mediaRootId: folder.mediaRootId, path: folder.path },
  );
}

/** One 404 shape for every route that addresses a media item, in any domain. */
export function sendMediaItemNotFound(
  reply: FastifyReply,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    404,
    "media_item_not_found",
    "The media item does not exist",
    { mediaItemId: id },
  );
}

/** One 409 shape for every route that must read a file the last scan could not. */
export function sendMediaItemUnavailable(
  reply: FastifyReply,
  id: string,
): FastifyReply {
  return sendApiError(
    reply,
    409,
    "media_item_unavailable",
    "The last scan could not read this file",
    { mediaItemId: id },
  );
}

/**
 * Lists every unknown media item ID a request referenced in `details`, so
 * the client can point at exactly what to fix. A 400, not a 404: the
 * addressed resource exists, the body names items that do not. `details`
 * also locates them in a body that holds several, such as a batch's index.
 */
export function sendUnknownMediaItems(
  reply: FastifyReply,
  ids: readonly string[],
  details: Readonly<Record<string, unknown>> = {},
): FastifyReply {
  return sendApiError(
    reply,
    400,
    "media_item_not_found",
    "Some media items are not in the catalog",
    { ...details, mediaItemIds: ids },
  );
}

/**
 * Maps framework-level failures, such as malformed JSON or unknown routes, into
 * the same envelope so clients never parse Fastify's default error format.
 * A schedule writer that stayed busy is mapped here once, so every route that
 * writes the schedule answers it as retryable instead of a 500.
 */
export function registerApiErrorHandlers(server: FastifyInstance): void {
  server.setErrorHandler((error, request, reply) => {
    if (error instanceof WriteAuthorityBusyError) {
      return sendScheduleBusy(reply);
    }

    const statusCode =
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      typeof error.statusCode === "number"
        ? error.statusCode
        : 500;

    if (statusCode >= 400 && statusCode < 500) {
      const message = error instanceof Error ? error.message : "Bad request";
      return sendApiError(reply, statusCode, "invalid_request", message);
    }

    request.log.error(error);
    return sendApiError(reply, 500, "internal_error", "Internal server error");
  });

  // Unknown routes bypass the error handler, so they need their own envelope.
  server.setNotFoundHandler((request, reply) =>
    sendApiError(
      reply,
      404,
      "not_found",
      `Route ${request.method} ${request.url} does not exist`,
    ),
  );
}
