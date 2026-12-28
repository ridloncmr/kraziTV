import { listPlannedOffAir } from "@krazitv/krazi-brain";

import { toApiTimestamp } from "../../http/api-timestamp.js";
import type {
  ReservationPreview,
  ReservationRefusal,
  SavedReservation,
} from "../contracts.js";

// How the reservation routes word their answers: each refusal's status and
// words, and the API shapes of a reservation and its preview.

/**
 * Describes each refusal once, for a save and a preview alike: a body naming
 * what does not exist or cannot fit is a 400; a range the schedule or
 * catalog refuses now is a 409. The message is for logs and tests; every ID
 * and instant the web app words for the owner travels in the details
 * (release-polish spec 0002).
 */
export function describeRefusal(refusal: ReservationRefusal): {
  status: 400 | 409;
  code: ReservationRefusal["kind"];
  message: string;
  [detail: string]: unknown;
} {
  switch (refusal.kind) {
    case "media_item_not_found":
      return {
        status: 400,
        code: refusal.kind,
        message: "Some media items are not in the catalog",
        mediaItemIds: refusal.mediaItemIds,
      };
    case "media_collection_not_found":
      return {
        status: 400,
        code: refusal.kind,
        message: "The media collection does not exist",
        mediaCollectionId: refusal.mediaCollectionId,
      };
    case "reservation_does_not_fit":
      return {
        status: 400,
        code: refusal.kind,
        message: "The listed programs do not fit before the reservation's end",
        programsEndAt: toApiTimestamp(refusal.programsEndAt),
      };
    case "reservation_in_past":
      return {
        status: 409,
        code: refusal.kind,
        message: "A reservation must start in the future",
        startsAt: toApiTimestamp(refusal.startsAt),
      };
    case "reservation_started":
      return {
        status: 409,
        code: refusal.kind,
        message:
          "A reservation that has started cannot be edited; delete it instead",
        startsAt: toApiTimestamp(refusal.startsAt),
      };
    case "reservation_not_started":
      return {
        status: 409,
        code: refusal.kind,
        message:
          "A special that has not started cannot end early; edit or cancel it instead",
        startsAt: toApiTimestamp(refusal.startsAt),
      };
    case "reservation_too_far":
      return {
        status: 409,
        code: refusal.kind,
        message: "A special can start at most a year ahead",
        latestStartsAt: toApiTimestamp(refusal.latestStartsAt),
      };
    case "preview_stale":
      return {
        status: 409,
        code: refusal.kind,
        message:
          "The schedule changed since this preview; preview again before saving",
      };
    case "reservation_ended":
      return {
        status: 409,
        code: refusal.kind,
        message: "This special has already ended",
        endsAt: toApiTimestamp(refusal.endsAt),
      };
    case "reservation_end_out_of_range":
      return {
        status: 409,
        code: refusal.kind,
        message:
          "A running special can only end from now through its current end",
        earliestEndsAt: toApiTimestamp(refusal.earliestEndsAt),
        latestEndsAt: toApiTimestamp(refusal.latestEndsAt),
      };
    case "airing_off_air_conflict":
      return {
        status: 409,
        code: refusal.kind,
        message:
          "The off-air interval airing now depends on this reservation, so changing it would change what airs",
        offAirEndsAt: toApiTimestamp(refusal.offAirEndsAt),
      };
    case "reservation_crosses_airing":
      return {
        status: 409,
        code: refusal.kind,
        message: "A reservation cannot start before what is airing ends",
        airingEndsAt: toApiTimestamp(refusal.airingEndsAt),
      };
    case "reservation_overlap":
      return {
        status: 409,
        code: refusal.kind,
        message: "The range overlaps another reservation",
        reservationId: refusal.reservationId,
        startsAt: toApiTimestamp(refusal.startsAt),
        endsAt: toApiTimestamp(refusal.endsAt),
      };
    case "reservation_media_unplayable":
      return {
        status: 409,
        code: refusal.kind,
        message:
          refusal.mediaItemIds.length === 0
            ? "This collection has nothing to air"
            : "Some media items cannot air",
        mediaItemIds: refusal.mediaItemIds,
      };
  }
}

/**
 * Explains a previewed reservation: its exact range, the programs it airs, the
 * planned off-air interval before it and inside its range, the ordinary program
 * deferred past it, and the ordinary program that resumes after it. The start
 * is an exact commitment, unlike a programming rule's soft calendar preference.
 * Beyond the horizon the ordinary programming around it is not planned yet, so
 * nothing is shown before it or displaced, and a collection's programs are
 * estimated: they depend on progress when generation reaches them (programming
 * spec 0007).
 */
export function toApiReservationPreview(
  channelId: string,
  preview: Extract<ReservationPreview, { kind: "preview" }>,
) {
  const reserved = preview.entries.filter(
    (entry) => entry.programmingBlockId === preview.reservationBlockId,
  );
  const offAir = listPlannedOffAir({
    channelId,
    scheduleRevision: preview.scheduleRevision ?? 0,
    reservations: preview.reservations,
    // Nothing before the boundary is previewed, so off-air time starts there at
    // the earliest.
    anchorTime: preview.boundary,
    window: { start: preview.boundary, end: preview.endsAt },
    entries: preview.entries,
  });
  const before = offAir.find(
    (interval) => interval.startsAt < preview.startsAt,
  );
  const inside = offAir.find(
    (interval) => interval.startsAt >= preview.startsAt,
  );
  const resumes = preview.beyondHorizon
    ? undefined
    : preview.entries.find(
        (entry) =>
          entry.startsAt >= preview.endsAt &&
          entry.programmingBlockId !== preview.reservationBlockId,
      );
  // The program a lead-in off-air interval pushed past the special is the one
  // resuming.
  const deferred = before === undefined ? undefined : resumes;
  const interval = (item: { startsAt: number; endsAt: number }) => ({
    startsAt: toApiTimestamp(item.startsAt),
    endsAt: toApiTimestamp(item.endsAt),
  });
  return {
    programmingRevision: preview.programmingRevision,
    commitment: "exact",
    startsAt: toApiTimestamp(preview.startsAt),
    endsAt: toApiTimestamp(preview.endsAt),
    endKind: preview.endKind,
    ...(preview.mediaItemIds === undefined
      ? {}
      : { mediaItemIds: preview.mediaItemIds }),
    beyondHorizon: preview.beyondHorizon,
    programs: reserved.map((entry) => ({
      mediaItemId: entry.mediaItemId,
      title: entry.title,
      ...interval(entry),
      estimated: preview.beyondHorizon && preview.sourceKind === "collection",
    })),
    offAirBefore:
      before === undefined || preview.beyondHorizon ? null : interval(before),
    offAirInside: inside === undefined ? null : interval(inside),
    deferredProgram:
      deferred === undefined
        ? null
        : { mediaItemId: deferred.mediaItemId, title: deferred.title },
    resumesWith:
      resumes === undefined
        ? null
        : {
            mediaItemId: resumes.mediaItemId,
            title: resumes.title,
            startsAt: toApiTimestamp(resumes.startsAt),
          },
    conflicts: [],
  };
}

/**
 * Projects a saved reservation for the API, with its status at `now`, the
 * server's clock: the browser never decides whether a special has started,
 * because its clock may be skewed, and the server refuses edits and early
 * ends by its own clock anyway.
 */
export function toApiReservation(reservation: SavedReservation, now: number) {
  return {
    id: reservation.id,
    channelId: reservation.channelId,
    startsAt: toApiTimestamp(reservation.startsAt),
    endsAt: toApiTimestamp(reservation.endsAt),
    endKind: reservation.endKind,
    interrupts: reservation.interrupts,
    source: reservation.source,
    status: reservationStatus(reservation, now),
    createdAt: toApiTimestamp(reservation.createdAt),
    updatedAt: toApiTimestamp(reservation.updatedAt),
  };
}

/** Where a reservation stands at `now`: not started, airing, or over. */
function reservationStatus(
  reservation: SavedReservation,
  now: number,
): "upcoming" | "running" | "ended" {
  if (reservation.startsAt > now) return "upcoming";
  return reservation.endsAt > now ? "running" : "ended";
}
