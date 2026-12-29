import type { Generated } from "kysely";

/** How looking for breaks in one media item last went. */
export interface MediaBreakScanTable {
  media_item_id: string;
  /** `unchecked` has a row only for what else is known, such as `no_breaks`. */
  state: "unchecked" | "checked" | "failed";
  /** The catalog's size and modified time for the file last checked, set as that check starts. */
  probed_file_size: number | null;
  probed_file_modified_at: number | null;
  /**
   * The rules of the last check that succeeded; null when none has for the
   * version of the file last checked, though candidates of an earlier one stay
   * until this version has had every try.
   */
  rules_version: number | null;
  /** From the last check that succeeded; null when it gave no one figure. */
  loudness_lufs: number | null;
  /** When the last check ended, whether or not it failed. */
  finished_at: number | null;
  /** How long the last check that succeeded took. */
  took_ms: number | null;
  /**
   * The checks started since the last one that succeeded, was asked for, or was
   * of another version of the file. Counted as each starts, so one that crashes
   * the server counts too.
   */
  tries: Generated<number>;
  /** Set only while `state` is `failed`. */
  failure_reason: string | null;
  /** 1 when the owner keeps the file whole. */
  no_breaks: Generated<number>;
  /** The catalog's size and modified time for the file when the owner last edited its break points. */
  edited_file_size: number | null;
  edited_file_modified_at: number | null;
}
