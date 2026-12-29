import type { ClipType } from "@krazitv/media";

/** What the owner says one folder of a media root, or the root itself, holds. */
export interface MediaFolderTypeTable {
  media_root_id: string;
  path: string;
  path_key: string;
  clip_type: ClipType;
}
