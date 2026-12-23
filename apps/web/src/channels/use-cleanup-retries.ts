import { useSyncExternalStore } from "react";
import { ApiError } from "../http/api-error.js";

/**
 * A failed worker stop to retry. A lifecycle retry repeats its disable or
 * delete; a rebuild retry repeats its fresh rebuild under the same key, which
 * the server recognizes and does not rebuild again; a restart retry repeats
 * its restart, which changes nothing but the worker.
 */
export type CleanupRetry =
  | {
      id: string;
      operation: "disable" | "delete";
      committed: boolean;
      message: string;
    }
  | { id: string; operation: "rebuild"; key: string; message: string }
  | { id: string; operation: "restart"; message: string };
let retries: CleanupRetry[] = [];
const listeners = new Set<() => void>();

/** Retains pending operation references across program close, including already deleted channels. */
function remember(retry: CleanupRetry): void {
  retries = [
    ...retries.filter(
      (entry) => entry.id !== retry.id || entry.operation !== retry.operation,
    ),
    retry,
  ];
  for (const listener of listeners) listener();
}

/**
 * Whether a retry still owes a change to the channel itself, a disable or
 * delete, rather than only a worker stop.
 */
export function isLifecycleRetry(retry: CleanupRetry): boolean {
  return retry.operation === "disable" || retry.operation === "delete";
}

/** Any confirmed stop also settles an earlier rebuild's or restart's, which waited only for the worker. */
function settle(id: string, operation: CleanupRetry["operation"]): void {
  retries = retries.filter(
    (entry) =>
      entry.id !== id ||
      (entry.operation !== operation && isLifecycleRetry(entry)),
  );
  for (const listener of listeners) listener();
}

/** Subscribers own UI lifetime; retry references remain transient memory rather than domain persistence. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The immutable snapshot changes only when a backend response adds or settles cleanup. */
function snapshot(): CleanupRetry[] {
  return retries;
}

/** Failed lifecycle operations outlive a window; channel configuration remains exclusively API-backed. */
export function useCleanupRetries() {
  return {
    retries: useSyncExternalStore(subscribe, snapshot),
    remember,
    settle,
  };
}

/** Whether a request failed only because its runtime stop did not finish, which a cleanup retry reports. */
export function isCleanupFailure(error: Error | undefined): boolean {
  return (
    error instanceof ApiError && error.code === "channel_runtime_cleanup_failed"
  );
}
