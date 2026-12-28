import {
  sanitizeDiagnosticText,
  truncateDiagnosticText,
} from "@krazitv/process";

const MAX_MESSAGE_LENGTH = 300;

/**
 * A failure to look for breaks in one file, or to show one. The constructor
 * sanitizes and bounds the message, so it is safe to store and show as the
 * reason.
 */
export class BreakDetectionError extends Error {
  /** Enforces the storable-message invariant at the single point of creation. */
  constructor(message: string, options?: ErrorOptions) {
    super(
      truncateDiagnosticText(
        sanitizeDiagnosticText(message),
        MAX_MESSAGE_LENGTH,
      ),
      options,
    );
    this.name = "BreakDetectionError";
  }
}
