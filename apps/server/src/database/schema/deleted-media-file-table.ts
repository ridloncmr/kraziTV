/**
 * A file the owner deleted from kraziTV that may still be on the drive, kept
 * after a purge removes its item so the quick look never calls it new. The
 * entry goes when a completed full scan lists the file and brings it back.
 */
export interface DeletedMediaFileTable {
  media_root_id: string;
  path_key: string;
}
