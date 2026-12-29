import type {
  SignalPlayoutItem,
  SignalPreparation,
} from "../../../signal-packager/contracts.js";
import type { FfmpegSignalSession } from "./ffmpeg-signal-session.js";

type PreparationState = "pending" | "discarding" | "committed" | "discarded";

/**
 * The next item's FFmpeg process, started ahead of its boundary with its
 * output held, until the worker commits or discards it (ADR 0016).
 */
export class FfmpegSignalPreparation implements SignalPreparation {
  private state: PreparationState = "pending";

  /** Binds the item to the session that started its process and owns its decision. */
  constructor(
    private readonly owner: FfmpegSignalSession,
    readonly item: SignalPlayoutItem,
  ) {}

  /**
   * Irrevocably makes the held process the session's output. Refused from the
   * moment a discard starts, even one that fails, because its process has been
   * killed and would put nothing on air.
   */
  commit(): void {
    if (this.state === "discarding") {
      throw new Error("Preparation is being discarded");
    }
    if (this.state !== "pending") {
      throw new Error(`Preparation was already ${this.state}`);
    }
    this.state = "committed";
    this.owner.commitPreparation(this);
  }

  /**
   * Stops the held process and drops its output. A failed stop leaves the
   * preparation discarding, so a retry finishes it and nothing else starts
   * meanwhile.
   */
  async discard(): Promise<void> {
    if (this.state === "committed" || this.state === "discarded") return;
    this.state = "discarding";
    await this.owner.discardPreparation(this);
    this.state = "discarded";
  }
}
