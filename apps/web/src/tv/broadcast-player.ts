import type Mpegts from "mpegts.js";
import { apiRequest } from "../http/api-client.js";

/** Why the picture stopped: what the TV says over its screen. */
export type BroadcastProblem =
  | { kind: "refused"; status: number }
  | { kind: "unreachable" }
  | { kind: "ended" }
  | { kind: "unplayable" };

/** One channel's broadcast signal playing into a video element. */
export interface BroadcastPlayback {
  /** Starts the picture; rejects when the browser wants a click first. */
  play(): Promise<void>;
  /** Stops reading the stream, which ends this viewer's subscription. */
  stop(): void;
}

/**
 * Plays a channel's MPEG-TS stream into `video` through mpegts.js, which
 * remuxes it for Media Source Extensions. The stream is live, so the player
 * never chases the live edge: the server's join backlog (ADR 0018) fills the
 * buffer. Splices already run forward (ADR 0021), so it seeks only past the
 * holes the browser leaves where the picture changes size. mpegts.js
 * loads on the first tune, so the desktop never downloads it unless TV
 * plays. Every way the stream can stop arrives once through `onProblem`,
 * and nothing arrives after `stop`.
 */
export function startBroadcast(
  video: HTMLVideoElement,
  url: string,
  onProblem: (problem: BroadcastProblem) => void,
): BroadcastPlayback {
  let reported = false;
  /** Reports only the first problem, since one stop can raise several events. */
  const report = (problem: BroadcastProblem) => {
    if (reported) return;
    reported = true;
    onProblem(problem);
  };
  // Held once loaded, so stopping destroys it at once, before a later
  // player can attach to the same video element.
  let loaded: Mpegts.Player | undefined;
  const stopSkipping = skipPictureHoles(video);
  const player = import("mpegts.js").then(
    ({ default: mpegts }) => {
      // Stopped while loading, or a browser without live Media Source
      // playback, as some phones are: nothing to start.
      if (reported) return undefined;
      if (!mpegts.getFeatureList().mseLivePlayback) {
        report({ kind: "unplayable" });
        return undefined;
      }
      loaded = load(mpegts, video, url, report);
      return loaded;
    },
    () => {
      // The code itself could not be fetched, so kraziTV is out of reach.
      report({ kind: "unreachable" });
      return undefined;
    },
  );
  return {
    play: async () => {
      await (await player)?.play();
    },
    stop: () => {
      reported = true;
      stopSkipping();
      loaded?.destroy();
      loaded = undefined;
    },
  };
}

/**
 * How close before a hole a player that cannot go on counts as stuck at it,
 * in seconds. Chromium never starts on fewer than about three frames before a
 * hole; this covers three down to twelve frames a second.
 */
const STUCK_LEAD_S = 0.25;

/**
 * Moves the player past a hole in the picture once its clock gets there.
 * Where the picture changes size, mpegts.js appends the old program's last
 * frames after the new size's initialization segment, and Chromium drops
 * them, which can leave a hole. The picture stops there while the clock runs
 * on with the sound, so a clock already past it is sought in place: that
 * restarts the picture without parting it from the sound. Live data only
 * arrives in order, so a hole with picture after it never fills, while late
 * data leaves nothing after the clock and is waited for. Each hole is skipped
 * once, and a paused player is left alone until it plays. Returns how to
 * stop, because the video element outlives this broadcast.
 */
function skipPictureHoles(video: HTMLVideoElement): () => void {
  let skippedTo = 0;
  const skip = () => {
    if (video.paused) return;
    const { buffered, currentTime } = video;
    const cannotGoOn = video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA;
    const reach = currentTime + (cannotGoOn ? STUCK_LEAD_S : 0);
    // Newest first, so a clock past several holes is sought once.
    for (let index = buffered.length - 1; index > 0; index -= 1) {
      if (reach < buffered.end(index - 1)) continue;
      const next = buffered.start(index);
      if (next > skippedTo) {
        skippedTo = next;
        video.currentTime = Math.max(next, currentTime);
      }
      return;
    }
  };
  const listening = new AbortController();
  // The clock ticks only while it runs. A player stuck before it ever ran
  // says that it waits, or that more data, perhaps the hole, arrived.
  for (const event of ["timeupdate", "waiting", "progress"])
    video.addEventListener(event, skip, { signal: listening.signal });
  return () => listening.abort();
}

/**
 * Says why a stream broke off without an HTTP answer. A restarted or stopped
 * channel drops its viewers' connections, which the browser reports exactly
 * as it reports a lost server, so the server is asked whether it still
 * answers.
 */
async function explainBrokenStream(): Promise<BroadcastProblem> {
  try {
    await apiRequest("/health");
    return { kind: "ended" };
  } catch {
    return { kind: "unreachable" };
  }
}

/** Creates the player, maps its events onto problems, and starts loading the stream. */
function load(
  mpegts: typeof Mpegts,
  video: HTMLVideoElement,
  url: string,
  report: (problem: BroadcastProblem) => void,
): Mpegts.Player {
  const player = mpegts.createPlayer(
    { type: "mpegts", isLive: true, url },
    { enableWorker: false, liveBufferLatencyChasing: false },
  );
  player.on(
    mpegts.Events.ERROR,
    (type: string, detail: string, info?: { code?: number }) => {
      if (type !== mpegts.ErrorTypes.NETWORK_ERROR) {
        report({ kind: "unplayable" });
      } else if (
        detail === mpegts.ErrorDetails.NETWORK_STATUS_CODE_INVALID &&
        typeof info?.code === "number"
      ) {
        report({ kind: "refused", status: info.code });
      } else {
        void explainBrokenStream().then(report);
      }
    },
  );
  player.on(mpegts.Events.LOADING_COMPLETE, () => report({ kind: "ended" }));
  player.attachMediaElement(video);
  player.load();
  return player;
}
