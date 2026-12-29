import type { ClipType } from "../http/contracts/media.js";

/**
 * The owner's word for each clip type, in the order a list of them reads.
 * Every screen that names a type reads it here, so `station_id` never reaches
 * a screen and the words cannot drift apart.
 */
export const CLIP_TYPE_LABELS: Record<ClipType, string> = {
  show: "Show",
  commercial: "Commercial",
  filler: "Filler",
  promo: "Promo",
  bumper: "Bumper",
  station_id: "Station ID",
  infomercial: "Infomercial",
};
