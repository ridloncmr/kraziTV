/**
 * One break of a schedule entry, decided when the entry was generated and
 * deleted with it.
 */
export interface ScheduleEntryBreakTable {
  schedule_entry_id: string;
  /** In airing order, from 0. */
  position: number;
  /** The offset into the program's media, or null for the break after it. */
  offset_ms: number | null;
}
