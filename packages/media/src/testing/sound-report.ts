/** One detector's stretch in seconds, with a null end when FFmpeg never printed one. */
type ReportedStretch = [start: number, end: number | null];

/**
 * What FFmpeg prints to stderr for one filter graph of the break scan's sound
 * decode, as FFmpeg 6.1 writes it: `silencedetect`'s own unlabelled lines, the
 * labelled copies the parser reads, and the loudness summary.
 */
export function soundReport(
  quiet: ReportedStretch[],
  deep: ReportedStretch[],
  loudness: string,
): string {
  const events = [
    ...quiet.flatMap((stretch) => edgeLines("quiet", stretch)),
    ...deep.flatMap((stretch) => edgeLines("deep", stretch)),
  ].sort((a, b) => a.at - b.at);
  return [
    ...events.flatMap(({ lines }) => lines),
    "[Parsed_ebur128_5 @ 0x64480cbc7d00] Summary:",
    "",
    "  Integrated loudness:",
    `    I:         ${loudness} LUFS`,
    "    Threshold: -25.1 LUFS",
    "",
    "  Loudness range:",
    "    LRA:         1.2 LU",
    "    Threshold: -35.7 LUFS",
    "    LRA low:   -15.9 LUFS",
    "    LRA high:  -14.7 LUFS",
    "",
  ].join("\n");
}

/** The lines for one stretch's start and end, each with the time it is printed at. */
function edgeLines(
  label: "quiet" | "deep",
  [start, end]: ReportedStretch,
): { at: number; lines: string[] }[] {
  const own = "[silencedetect @ 0x64480cc72c00]";
  const copy = `[ametadata@${label} @ 0x64480cbd7d40]`;
  const started = {
    at: start,
    lines: [
      `${own} silence_start: ${start}`,
      `${copy} frame:146  pts:149496  pts_time:${start}`,
      `${copy} lavfi.silence_start=${start}`,
    ],
  };
  if (end === null) return [started];
  const lasted = Number((end - start).toFixed(6));
  return [
    started,
    {
      at: end,
      lines: [
        `${own} silence_end: ${end} | silence_duration: ${lasted}`,
        `${copy} frame:188  pts:192504  pts_time:${end}`,
        `${copy} lavfi.silence_end=${end}`,
        `${copy} lavfi.silence_duration=${lasted}`,
      ],
    },
  ];
}
