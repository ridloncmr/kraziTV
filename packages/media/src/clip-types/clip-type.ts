/** What a media item can be for, as stored and as the API sends it. */
export const CLIP_TYPES = [
  "show",
  "commercial",
  "filler",
  "promo",
  "bumper",
  "station_id",
  "infomercial",
] as const;

export type ClipType = (typeof CLIP_TYPES)[number];

/**
 * Whether files of this type air in breaks, unlisted in the guide. An
 * infomercial is not a clip: it is a program with its own guide listing.
 */
export function isClip(type: ClipType): boolean {
  return type !== "show" && type !== "infomercial";
}
