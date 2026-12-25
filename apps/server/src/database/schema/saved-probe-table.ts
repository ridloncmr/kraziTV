/**
 * One file's probe result from a scan that has not committed. Never part of
 * the catalog: only the root's next scan reads it, and a commit deletes it.
 */
export interface SavedProbeTable {
  media_root_id: string;
  path_key: string;
  /** The `SOURCE_FACTS_VERSION` that probed it; other versions are not reused. */
  source_facts_version: number;
  /** The `MediaProbeResult` as JSON, including the file's size and modified time. */
  result: string;
}
