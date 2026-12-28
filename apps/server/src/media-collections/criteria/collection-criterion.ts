import {
  currentPathPlatform,
  normalizeMediaPath,
  type PathPlatform,
} from "@krazitv/media";
import { z } from "zod";

import type { MediaFolderRef } from "../../media-items/contracts.js";
import type { CollectionCriterion, ListedCriterion } from "../contracts.js";

// Shared by request bodies and stored rows, so the two never disagree on
// what a criterion is. Only a folder is requested in another shape.
const LISTED_KINDS = [
  z.strictObject({
    kind: z.literal("series"),
    tmdbId: z.number().int().positive(),
  }),
  z.strictObject({
    kind: z.literal("franchise"),
    tmdbId: z.number().int().positive(),
  }),
  z.strictObject({ kind: z.literal("tag"), tagId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("genre"), name: z.string().min(1) }),
] as const;

/** A criterion a request may preview, change to, or decide a recommendation on. */
export const listedCriterionSchema: z.ZodType<ListedCriterion> =
  z.discriminatedUnion("kind", LISTED_KINDS);

/**
 * A criterion a new collection may start from. A folder is named with its
 * media root, so the server can check it holds a cataloged file; only its
 * path is stored, since a root added again gets a new ID.
 */
export const newCriterionSchema: z.ZodType<
  ListedCriterion | ({ kind: "folder" } & MediaFolderRef)
> = z.discriminatedUnion("kind", [
  ...LISTED_KINDS,
  z.strictObject({
    kind: z.literal("folder"),
    mediaRootId: z.string().min(1),
    path: z.string().min(1),
  }),
]);

const storedCriterionSchema: z.ZodType<CollectionCriterion> =
  z.discriminatedUnion("kind", [
    ...LISTED_KINDS,
    z.strictObject({ kind: z.literal("folder"), path: z.string().min(1) }),
  ]);

/**
 * The JSON a collection stores its criterion as, in fixed key order. A
 * folder keeps its path's own casing here, since its label shows it.
 */
export function storedCriterion(criterion: CollectionCriterion): string {
  switch (criterion.kind) {
    case "tag":
      return JSON.stringify({ kind: criterion.kind, tagId: criterion.tagId });
    case "genre":
      return JSON.stringify({ kind: criterion.kind, name: criterion.name });
    case "folder":
      return JSON.stringify({ kind: criterion.kind, path: criterion.path });
    default:
      return JSON.stringify({ kind: criterion.kind, tmdbId: criterion.tmdbId });
  }
}

/**
 * The criterion's canonical JSON, the same for any two equal criteria, which
 * is also a recommendation's identity. It is the stored JSON for every kind
 * but a folder, whose path follows the platform's case rule.
 */
export function criterionKey(
  criterion: CollectionCriterion,
  platform: PathPlatform = currentPathPlatform(),
): string {
  if (criterion.kind !== "folder") return storedCriterion(criterion);
  const { path } = criterion;
  return storedCriterion({
    kind: "folder",
    path: normalizeMediaPath(path, platform)?.pathKey ?? path,
  });
}

/**
 * Reads a stored criterion, or undefined when it is not one this version
 * understands. Never throws, so one unreadable row cannot break a listing
 * or a maintenance pass over every other collection.
 */
export function readStoredCriterion(
  stored: string,
): CollectionCriterion | undefined {
  try {
    const parsed = storedCriterionSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
