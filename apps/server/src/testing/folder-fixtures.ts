// Libraries laid out in folders, for tests only; production code must never import this module.
import type { Insertable } from "kysely";

import type { MediaItemTable } from "../database/schema/media-item-table.js";
import type { MediaRootTable } from "../database/schema/media-root-table.js";
import { itemFixtureAt, rootFixture } from "./catalog-fixtures.js";

/**
 * Files three levels deep under rootFixture, listed out of order, the ID of
 * each being its path below the root. "TV" and "TV Shows" share a name prefix,
 * and so does the root file "TV.mkv".
 */
export const THREE_LEVEL_LIBRARY: Insertable<MediaItemTable>[] = [
  "zoo.mkv",
  "TV Shows/Weeds/Season 1/s01e02.mkv",
  "TV/pilot.mkv",
  "TV Shows/Weeds/Season 1/s01e01.mkv",
  "TV Shows/Weeds/Specials/christmas.mkv",
  "TV Shows/Weeds/trailer.mkv",
  "TV Shows/Firefly/s01e01.mkv",
  "TV.mkv",
  "Ads/cola.mp4",
].map((path) => itemFixtureAt(path, `${rootFixture.path}/${path}`));

/** A root as a Windows server stores it, named beyond ASCII and beyond one UTF-16 unit. */
export const windowsRootFixture: Insertable<MediaRootTable> = {
  ...rootFixture,
  id: "windows",
  path: "D:\\Média 📺",
  path_key: "d:\\média 📺",
};

/** Files under windowsRootFixture whose first two folders differ only in case, the ID of each being its path. */
export const WINDOWS_LIBRARY: Insertable<MediaItemTable>[] = [
  "D:\\Média 📺\\TV Shows\\Weeds\\a.mkv",
  "D:\\Média 📺\\tv shows\\WEEDS\\b.mkv",
  "D:\\Média 📺\\TV\\c.mkv",
].map((path) =>
  itemFixtureAt(path, path, {
    media_root_id: windowsRootFixture.id,
    path_key: path.toLowerCase(),
  }),
);
