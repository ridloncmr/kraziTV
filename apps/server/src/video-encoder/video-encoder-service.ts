import type {
  CurrentEncoder,
  EncoderCheckResult,
  EncoderState,
} from "@krazitv/signal";
import type { Kysely, Selectable } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { ServerSettingsTable } from "../database/schema/server-settings-table.js";

type VideoEncoderChoice = Selectable<ServerSettingsTable>["video_encoder"];

/** The encoder setting as the settings routes answer it. */
type VideoEncoderReport = {
  choice: VideoEncoderChoice;
  /** What programs encode with now; null means the processor. */
  active: NonNullable<CurrentEncoder["hardware"]>["name"] | null;
  /** The largest ceiling a channel airs at now. */
  maxCeiling: EncoderCheckResult["maxCeiling"];
  checking: boolean;
  disabledAfterFailure: boolean;
  /** What the last check found, whatever the choice. */
  candidates: EncoderCheckResult["candidates"];
};

/**
 * Joins the owner's encoder choice to what the encoder check found. The choice
 * is kept in memory beside its stored copy, because planning an item asks for
 * the encoder and cannot wait for the database.
 */
export class VideoEncoderService {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #state: EncoderState;
  #choice: VideoEncoderChoice = "auto";

  // The state is injected so tests never run a real encoder check.
  constructor(db: Kysely<DatabaseSchema>, state: EncoderState) {
    this.#db = db;
    this.#state = state;
  }

  /** Reads the stored choice; run before the first item is planned. */
  async load(): Promise<void> {
    const row = await this.#db
      .selectFrom("server_settings")
      .select("video_encoder")
      .executeTakeFirstOrThrow();
    this.#choice = row.video_encoder;
  }

  /** Stores the choice, which applies from the next item each channel plans. */
  async save(choice: VideoEncoderChoice): Promise<void> {
    await this.#db
      .updateTable("server_settings")
      .set({ video_encoder: choice })
      .execute();
    this.#choice = choice;
  }

  /** Answers what a program planned now encodes with, and why. */
  currentEncoder(): CurrentEncoder {
    if (this.#choice === "software") {
      return { hardware: null, because: "software_only" };
    }
    const { active, maxCeiling, disabledAfterFailure } = this.#state.status();
    if (disabledAfterFailure) {
      return { hardware: null, because: "disabled_after_failure" };
    }
    return active === null
      ? { hardware: null, because: "none_found" }
      : { hardware: active, maxCeiling };
  }

  /**
   * Describes the setting for the owner. `active` and `maxCeiling` say what
   * programs get now, so both are software's under **Software only**, while
   * `candidates` still says what the check found.
   */
  report(): VideoEncoderReport {
    const { checking, disabledAfterFailure, candidates } = this.#state.status();
    const encoder = this.currentEncoder();
    return {
      choice: this.#choice,
      active: encoder.hardware?.name ?? null,
      maxCeiling: encoder.hardware === null ? 1080 : encoder.maxCeiling,
      checking,
      disabledAfterFailure,
      candidates,
    };
  }

  /** Checks for a hardware encoder again, sharing a check already running. */
  check(): Promise<void> {
    return this.#state.check();
  }

  /** Ends a running check for good, so no FFmpeg process outlives the server. */
  stop(): Promise<void> {
    return this.#state.stop();
  }
}
