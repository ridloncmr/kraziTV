import { useEffect, useRef, useState } from "react";
import { apiBlob, resourcePath } from "../../../http/api-client.js";
import type { MediaItem } from "../../../http/contracts/media.js";

/** How much the server plays on each side of a break. */
const BREAK_SIDE_MS = 5_000;
/** The longest clip the server makes. */
const CLIP_MS = 30_000;

/**
 * Where in a file the owner is looking, and the clip playing there if one is.
 * A clip is fetched whole and played from memory, because the server sends no
 * byte ranges for a player to seek by. Looking elsewhere drops the clip, also
 * one still being made. Starts in the middle, since a file's first picture is
 * often black.
 */
export function useBreakPreview({ id }: MediaItem, durationMs: number) {
  const lastMs = Math.max(0, durationMs - 1);
  const [positionMs, setPositionMs] = useState(Math.floor(lastMs / 2));
  const [clip, setClip] = useState<{ url: string; startMs: number }>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const wanted = useRef<AbortController>(undefined);
  useEffect(() => () => wanted.current?.abort(), []);
  useEffect(
    () => () => {
      if (clip) URL.revokeObjectURL(clip.url);
    },
    [clip],
  );

  /** Keeps an instant inside the file, in the whole milliseconds the server takes. */
  function inFile(ms: number): number {
    return Math.min(lastMs, Math.max(0, Math.round(ms)));
  }
  /** Shows the picture at an instant, in place of any clip. */
  function seek(ms: number) {
    wanted.current?.abort();
    setClip(undefined);
    setLoading(false);
    setFailed(false);
    setPositionMs(inFile(ms));
  }
  /** Where the clip has got to, or the shown picture without one. */
  function now(): number {
    return clip && video.current
      ? inFile(clip.startMs + video.current.currentTime * 1_000)
      : positionMs;
  }
  /** Fetches a clip that starts at an instant and plays it, unless something else was wanted first. */
  function play(query: string, startMs: number) {
    wanted.current?.abort();
    const own = new AbortController();
    wanted.current = own;
    setClip(undefined);
    setLoading(true);
    setFailed(false);
    apiBlob(
      `${resourcePath("media-items", id)}/break-previews/clip?${query}`,
      own.signal,
    ).then(
      (blob) => {
        if (own.signal.aborted) return;
        setLoading(false);
        setPositionMs(startMs);
        setClip({ url: URL.createObjectURL(blob), startMs });
      },
      () => {
        if (own.signal.aborted) return;
        setLoading(false);
        setFailed(true);
      },
    );
  }

  return {
    positionMs,
    clip,
    loading,
    failed,
    video,
    seek,
    now,
    /** Plays on from where the owner is looking. */
    playFromHere: () => {
      const fromMs = now();
      setPositionMs(fromMs);
      play(`fromMs=${fromMs}&lengthMs=${CLIP_MS}`, fromMs);
    },
    /** Plays the seconds on both sides of a break, as they will air. */
    playAcross: (instantMs: number) => {
      setPositionMs(inFile(instantMs));
      play(`acrossMs=${instantMs}`, Math.max(0, instantMs - BREAK_SIDE_MS));
    },
    /** Follows the clip as it plays. */
    follow: () => setPositionMs(now()),
    /** Says so when the browser cannot play what it was given. */
    cannotPlay: () => {
      setClip(undefined);
      setFailed(true);
    },
  };
}
