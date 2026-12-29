import { displayCount } from "./display-count.js";

/** Counts files, such as `1 file` or `12,455 files`, the same in every program. */
export function filesWords(count: number): string {
  return `${displayCount(count)} ${count === 1 ? "file" : "files"}`;
}
