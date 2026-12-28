import { apiRequest, resourcePath } from "../http/api-client.js";
import type { ScanStatus } from "../http/contracts/scan.js";

/** The scan route of one media root, shared by start, poll, and cancel. */
export function scanPath(rootId: string): string {
  return `${resourcePath("media-roots", rootId)}/scan`;
}

/**
 * Starts a scan of one root that reads only its new and changed files (spec
 * 0013). A refusal, a busy root's `409` `scan_in_progress` included, is the
 * caller's to handle: one follows the running job, another skips the root.
 */
export function startNewFilesScan(
  rootId: string,
  signal?: AbortSignal,
): Promise<ScanStatus> {
  return apiRequest<ScanStatus>(scanPath(rootId), {
    method: "POST",
    body: { kind: "new_files" },
    signal,
  });
}
