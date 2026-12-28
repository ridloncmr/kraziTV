import type {
  PlayoutClip,
  PlayoutEntry,
  PlayoutItem,
  PlayoutMedia,
} from "./contracts.js";

type PlayableFacts = {
  status: "available";
  durationMs: number;
  hasAudio: boolean;
};

/**
 * Media is playable when it is available, has a positive integer duration,
 * and has a known audio fact packaging needs. It shares the schedulable
 * integer check but has no duration floor. Exported so the server can
 * refuse to reserve what could never be transmitted.
 */
export function isPlayableMedia<
  Media extends Pick<PlayoutMedia, "status" | "durationMs" | "hasAudio">,
>(media: Media): media is Media & PlayableFacts {
  return (
    media.status === "available" &&
    Number.isSafeInteger(media.durationMs) &&
    (media.durationMs ?? 0) > 0 &&
    media.hasAudio !== null
  );
}

/**
 * Expands an entry into the items it airs, in order and with no gap: the
 * program's segments, each starting where the last one stopped, and the clips
 * between and after them (ADR 0025). The one expansion every playout read uses.
 * The entry is read with its cut, which ends the item it falls in and drops
 * those after it.
 *
 * An entry with breaks keeps every item, playable or not, and works its
 * segments out from its stored length: dropping or moving one because the
 * catalog changed would end the broadcast for everyone watching, while the
 * stand-in can air over what cannot play. An entry with no breaks is one item,
 * or none when its media is not playable.
 */
export function expandEntry(
  entry: PlayoutEntry,
  channelId: string,
  scheduleRevision: number,
): Exclude<PlayoutItem, { type: "off_air" }>[] {
  const base = {
    channelId,
    scheduleRevision,
    scheduleEntryId: entry.id,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.breaks.length === 0) {
    if (!isPlayableMedia(entry.media)) return [];
    return [
      {
        ...base,
        ...toMediaFields(entry),
        type: "program",
        position: 0,
        startsAt: entry.startsAt,
        endsAt: entry.endsAt,
        durationMs: entry.media.durationMs,
        startOffsetMs: 0,
      },
    ];
  }

  let startsAt = entry.startsAt;
  return listParts(entry).flatMap((part, position) => {
    const partStartsAt = startsAt;
    startsAt += part.airtimeMs;
    if (partStartsAt >= entry.endsAt) return [];
    const times = {
      position,
      startsAt: partStartsAt,
      endsAt: Math.min(startsAt, entry.endsAt),
    };
    if (part.clip === null) {
      return {
        ...base,
        ...toMediaFields(entry),
        ...times,
        type: "program" as const,
        durationMs: entry.durationMs,
        startOffsetMs: part.startOffsetMs,
      };
    }
    return {
      ...base,
      ...toClipFields(part.clip, entry.endsAt),
      ...times,
      type: "clip" as const,
      clipKind: part.clip.kind,
      show: {
        sourceFacts: entry.media.sourceFacts,
        sourceHints: entry.media.sourceHints,
      },
    };
  });
}

/** Finds the entry holding the airtime at `at`, playable or not. */
export function findEntryAt(
  at: number,
  entries: readonly PlayoutEntry[],
): PlayoutEntry | undefined {
  return entries.find((entry) => entry.startsAt <= at && at < entry.endsAt);
}

/** One stretch of an entry's airtime: a clip, or a segment of its program. */
type EntryPart =
  | { clip: null; airtimeMs: number; startOffsetMs: number }
  | { clip: PlayoutClip; airtimeMs: number };

/** Lists an entry's segments and clips in airing order, as if nothing cut it. */
function listParts({ breaks, durationMs }: PlayoutEntry): EntryPart[] {
  const parts: EntryPart[] = [];
  let playedMs = 0;
  // The added empty break after the program makes its last segment run to its
  // end when no stored break follows it.
  for (const { offsetMs, clips } of [
    ...breaks,
    { offsetMs: null, clips: [] },
  ]) {
    const stopsAtMs = offsetMs ?? durationMs;
    if (stopsAtMs > playedMs) {
      parts.push({
        clip: null,
        airtimeMs: stopsAtMs - playedMs,
        startOffsetMs: playedMs,
      });
      playedMs = stopsAtMs;
    }
    for (const clip of clips) {
      parts.push({ clip, airtimeMs: clip.durationMs });
    }
  }
  return parts;
}

/** What a held promo is called, having no show to name. */
const HELD_PROMO_TITLE = "Promo";

/**
 * What a clip airs: its whole file, or a promo's excerpt of the show it
 * advertises. A held promo has no file, so the stand-in airs over it, as over a
 * clip whose file is gone.
 */
function toClipFields(clip: PlayoutClip, entryEndsAt: number) {
  if (clip.mediaItemId !== null) {
    return {
      ...toMediaFields(clip),
      durationMs: clip.durationMs,
      startOffsetMs: 0,
      promo: null,
    };
  }
  if (clip.promo === null) {
    return {
      mediaItemId: null,
      title: HELD_PROMO_TITLE,
      mediaPath: null,
      hasAudio: true,
      hasVideo: true,
      sourceFacts: null,
      sourceHints: null,
      durationMs: clip.durationMs,
      startOffsetMs: 0,
      promo: null,
    };
  }
  const { mediaItemId, showName, startsAt, excerptStartMs } = clip.promo;
  return {
    ...toMediaFields({ mediaItemId, title: showName, media: clip.media }),
    // The excerpt's end, not the file's: a file since found shorter must not
    // change what the entry airs.
    durationMs: excerptStartMs + clip.durationMs,
    startOffsetMs: excerptStartMs,
    promo: {
      showName,
      airing:
        startsAt !== null && clip.isStillScheduled
          ? { startsAt, isNext: startsAt === entryEndsAt }
          : null,
    },
  };
}

/**
 * The fields packaging reads from a program's or clip's file. An unknown stream
 * counts as present: media cataloged before video detection keeps its video
 * until a rescan, and a wrong guess about sound airs the stand-in.
 */
function toMediaFields({
  mediaItemId,
  title,
  media,
}: Pick<PlayoutEntry, "mediaItemId" | "title" | "media">) {
  return {
    mediaItemId,
    title,
    mediaPath: media.path,
    hasAudio: media.hasAudio ?? true,
    hasVideo: media.hasVideo ?? true,
    sourceFacts: media.sourceFacts,
    sourceHints: media.sourceHints,
  };
}
