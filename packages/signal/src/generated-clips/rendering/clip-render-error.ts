import {
  sanitizeDiagnosticText,
  truncateDiagnosticText,
} from "@krazitv/process";

const MAX_MESSAGE_LENGTH = 300;

/**
 * A clip that could not be made. The constructor sanitizes and bounds the
 * message, so it is safe to log.
 */
export class ClipRenderError extends Error {
  /**
   * Whether a working FFmpeg refused what it was given, such as a damaged
   * background, so the same clip would fail again. False when FFmpeg crashed,
   * could not run, was stopped, took too long, or could not write the file, which
   * says nothing about the clip.
   */
  readonly isClipAtFault: boolean;

  /** Takes who is at fault first, so no failure can leave it unsaid. */
  constructor(isClipAtFault: boolean, message: string, options?: ErrorOptions) {
    super(
      truncateDiagnosticText(
        sanitizeDiagnosticText(message),
        MAX_MESSAGE_LENGTH,
      ),
      options,
    );
    this.name = "ClipRenderError";
    this.isClipAtFault = isClipAtFault;
  }
}
