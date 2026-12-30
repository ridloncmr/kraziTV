import type { MediaFolderRef } from "../http/contracts/media.js";

/** One folder on the way down from a media root, by the name its row showed. */
export interface FolderStep extends MediaFolderRef {
  name: string;
}
