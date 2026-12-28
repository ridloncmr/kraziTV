/**
 * A file the owner deleted from kraziTV that may still be on the drive, kept
 * after a purge removes its item so the quick look never calls it new. A
 * completed full scan of the root clears its entries.
 */
export interface DeletedMediaFileTable {
  media_root_id: string;
  path_key: string;
}
