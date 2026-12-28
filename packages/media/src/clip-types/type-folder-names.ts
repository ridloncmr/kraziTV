import type { ClipType } from "./clip-type.js";

// Fixed in code, as the extras folder names are: a missed name costs the owner
// one trip to the folder's menu, and new names join this table.
const TYPE_FOLDERS = new Map<string, ClipType>([
  ["commercial", "commercial"],
  ["commercials", "commercial"],
  ["ad", "commercial"],
  ["ads", "commercial"],
  ["advert", "commercial"],
  ["adverts", "commercial"],
  ["advertisements", "commercial"],
  ["filler", "filler"],
  ["fillers", "filler"],
  ["promo", "promo"],
  ["promos", "promo"],
  ["bumper", "bumper"],
  ["bumpers", "bumper"],
  ["station id", "station_id"],
  ["station ids", "station_id"],
  ["idents", "station_id"],
  ["infomercial", "infomercial"],
  ["infomercials", "infomercial"],
]);

/**
 * The type a folder's name says it holds. The whole name must match, ignoring
 * case, so a film or show with `Ads` in its title is never taken for a folder
 * of them.
 */
export function clipTypeOfFolderName(folder: string): ClipType | undefined {
  return TYPE_FOLDERS.get(folder.toLowerCase());
}
