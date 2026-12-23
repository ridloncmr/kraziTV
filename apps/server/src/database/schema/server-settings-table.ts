import type { Generated } from "kysely";

export interface ServerSettingsTable {
  /** Always 1: the table holds exactly one row. */
  id: number;
  /** The owner's TMDB API Read Access Token, or null when none is set (ADR 0013). */
  tmdb_api_key: string | null;
  /** The programming timezone schedules were last generated in, or null before the first startup records it. */
  programming_timezone: string | null;
  /** Whether programs may use the graphics chip (`auto`) or never do. */
  video_encoder: Generated<"auto" | "software">;
}
