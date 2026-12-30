// Wire shapes of media collections, their members, and recommendations.
import type { ClipType, MediaItem } from "./media.js";
/** What an automatic collection matches on: one TMDB series or movie franchise, one tag, one genre, or one folder by its full path on the server. */
export type CollectionCriterion =
  | { kind: "series" | "franchise"; tmdbId: number }
  | { kind: "tag"; tagId: string }
  | { kind: "genre"; name: string }
  | { kind: "folder"; path: string };
export interface MediaCollection {
  id: string;
  name: string;
  /** `automatic` collections keep their own membership; `manual` ones change only by edits. */
  maintenanceMode: "manual" | "automatic";
  criterion: CollectionCriterion | null;
  /** The criterion's basis as the server names it, such as the series name. */
  criterionLabel: string | null;
  /** When maintenance last brought membership up to date; null when manual. */
  maintainedAt: string | null;
  /** Why the latest maintenance failed; members are as of `maintainedAt`. */
  maintenanceError: string | null;
  /** True when the last update kept or skipped items whose TMDB data expired. */
  maintenanceIncomplete: boolean | null;
}
/** `GET /media-collections`: one listed collection with how many members it includes and what they are for. */
export interface MediaCollectionSummary extends MediaCollection {
  memberCount: number;
  /** Members whose file is missing; they stay included but cannot air. */
  missingCount: number;
  /** The types its members have, each once. */
  clipTypes: ClipType[];
}
/** `GET /media-collections/tags`: one tag on cataloged items a criterion can name. */
export interface CatalogTag {
  tagId: string;
  name: string;
  itemCount: number;
}
/** `GET /media-collections/genres`: one accepted standard genre a criterion can name. */
export interface CatalogGenre {
  name: string;
  itemCount: number;
}
/** `GET /media-collections/series` or `/franchises`: one cataloged group a criterion can name. */
export interface CatalogGroup {
  tmdbId: number;
  name: string;
  itemCount: number;
}
export interface CollectionMember {
  mediaItemId: string;
  title: string;
  path: string;
  status: MediaItem["status"];
  durationMs: number | null;
  position: number;
  /** What the file is for; a clip never airs as a program from an automatic collection. */
  clipType: ClipType;
}
/** `GET /media-collections/:id/exclusions`: an item kept out, and whether it would match if restored. */
export interface ExcludedItem extends Omit<
  CollectionMember,
  "position" | "clipType"
> {
  /** Null while expired TMDB data leaves whether it matches unknown. */
  qualifies: boolean | null;
}
/** `GET /media-collections/recommendations`: one suggested series or franchise collection. */
export interface Recommendation {
  criterion: { kind: "series" | "franchise"; tmdbId: number };
  name: string;
  reason: string;
  memberCount: number;
  members: CollectionMember[];
  /** Distinct numbered seasons a series has cataloged, specials left out; null for a franchise. */
  seasonCount: number | null;
  /** The manual collection an acceptance saved, if any; one an automatic collection maintains is never listed. */
  collectionId: string | null;
  decision: "accepted" | "dismissed" | null;
}
/** `GET /media-collections/:id/conversion`: what converting an automatic collection to manual would do. */
export interface CollectionConversion {
  /** Clips kept for breaks that would air as programs, those whose files cannot air left out. */
  newlyAiringCount: number;
}

/** `GET /media-collections/:id/status`: how many members can air, and the causes the strip words for the rest. */
export interface CollectionStatus {
  schedulable: boolean;
  schedulableCount: number;
  memberCount: number;
  /** Clips an automatic collection picked up by itself, which air only in breaks. */
  passedOverCount: number;
  /** Members whose file is missing. */
  missingCount: number;
  /** Members whose file the last scan could not read. */
  couldNotReadCount: number;
  /** Available members below kraziBrain's duration floor. */
  tooShortCount: number;
}
