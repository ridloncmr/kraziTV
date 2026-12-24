import type { SignalLogger } from "../runtime/signal-logger.js";
import type {
  CheckedHeight,
  EncoderCandidate,
  EncoderCheckResult,
  EncoderEvidence,
  HardwareEncoder,
} from "./contracts.js";

/** Retries in a row that show the encoder, not the files, is failing. */
const RETRIES_BEFORE_DISABLING = 3;

const NOTHING_FOUND: EncoderCheckResult = {
  encoder: null,
  maxCeiling: 1080,
  candidates: [],
};

type EncoderStateOptions = {
  /** Runs one check, rejecting once its signal aborts. */
  detect: (signal: AbortSignal) => Promise<EncoderCheckResult>;
  logger: SignalLogger;
};

type EncoderStatus = {
  /** The encoder programs use now; null means software. */
  active: HardwareEncoder | null;
  /** The largest ceiling a channel may air at now. */
  maxCeiling: CheckedHeight;
  checking: boolean;
  disabledAfterFailure: boolean;
  /** What the last completed check found, kept while hardware is disabled. */
  candidates: readonly EncoderCandidate[];
};

/**
 * Remembers, for the whole server, which hardware encoder works and whether
 * programs may use it. In memory only: a restart checks again.
 */
export class EncoderState implements EncoderEvidence {
  private result = NOTHING_FOUND;
  private retriesInARow = 0;
  private disabled = false;
  private runningCheck: Promise<void> | undefined;
  private readonly stopping = new AbortController();

  /** Starts with software until the first check completes. */
  constructor(private readonly options: EncoderStateOptions) {}

  /** Answers from memory, so planning an item never waits for a check. */
  status(): EncoderStatus {
    const usable = this.disabled ? NOTHING_FOUND : this.result;
    return {
      active: usable.encoder,
      maxCeiling: usable.maxCeiling,
      checking: this.runningCheck !== undefined,
      disabledAfterFailure: this.disabled,
      candidates: this.result.candidates,
    };
  }

  /**
   * Checks the encoders again and re-enables hardware disabled by retries.
   * The last result stands until this one is complete. Callers during a check
   * share it, so only one ever loads the machine. Does nothing after `stop`.
   */
  check(): Promise<void> {
    if (this.stopping.signal.aborted) return Promise.resolve();
    this.runningCheck ??= this.runCheck().finally(() => {
      this.runningCheck = undefined;
    });
    return this.runningCheck;
  }

  /** Ends a running check and its FFmpeg process, and refuses later ones. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await this.runningCheck;
  }

  /** Clears the evidence of failure: a hardware process became ready. */
  recordHardwareReady(): void {
    this.retriesInARow = 0;
  }

  /**
   * Counts a hardware failure whose software retry became ready, which proves
   * the file was fine. Three in a row turn hardware off until the next check,
   * rather than one, so a graphics card at its limit of simultaneous encodes
   * keeps the channels it already has. A retry that finishes after hardware
   * stopped being used says nothing new.
   */
  recordSoftwareRetryReady(): void {
    if (this.status().active === null) return;
    this.retriesInARow += 1;
    if (this.retriesInARow < RETRIES_BEFORE_DISABLING) return;
    this.disabled = true;
    this.options.logger.warn("signal_hardware_encoder_disabled", {
      ...this.result.encoder,
      retriesInARow: this.retriesInARow,
    });
  }

  /** Replaces the result in one step, unless `stop` cancelled the check. */
  private async runCheck(): Promise<void> {
    const { signal } = this.stopping;
    let result: EncoderCheckResult;
    try {
      result = await this.options.detect(signal);
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    this.result = result;
    this.retriesInARow = 0;
    this.disabled = false;
    this.options.logger.info("signal_encoder_checked", {
      ...result.encoder,
      maxCeiling: result.maxCeiling,
    });
  }
}
