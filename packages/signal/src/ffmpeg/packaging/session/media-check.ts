import type { ScheduledTask, TimerScheduler } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

/**
 * How long a prepared program's media check may take before its FFmpeg
 * process starts anyway. A stalled network mount must not hold the
 * preparation, so an unanswered check means FFmpeg itself finds out.
 */
const MEDIA_CHECK_TIMEOUT_MS = 2_000;

/**
 * Answers whether a program's media can be read, within the check's
 * timeout; off-air time reads nothing. A check that errors or stays unanswered
 * counts as present, so only a clear "missing" skips FFmpeg.
 */
export async function isItemMediaPresent(
  item: SignalPlayoutItem,
  {
    isMediaPresent,
    timers,
  }: {
    isMediaPresent: (mediaPath: string) => Promise<boolean>;
    timers: TimerScheduler;
  },
): Promise<boolean> {
  if (item.kind === "off_air") return true;
  let timer: ScheduledTask | undefined;
  const unanswered = new Promise<boolean>((resolve) => {
    timer = timers.setTimeout(() => resolve(true), MEDIA_CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      isMediaPresent(item.mediaPath).catch(() => true),
      unanswered,
    ]);
  } finally {
    timer?.cancel();
  }
}
