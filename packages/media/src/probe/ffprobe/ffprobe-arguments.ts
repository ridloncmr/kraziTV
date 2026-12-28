const STREAM_FIELDS = [
  "codec_type",
  "codec_name",
  "profile",
  "level",
  "width",
  "height",
  "sample_aspect_ratio",
  "pix_fmt",
  "field_order",
  "avg_frame_rate",
  "channels",
  "sample_rate",
  "channel_layout",
];

/**
 * Builds the structured ffprobe argv for one file. Requesting only the fields
 * the parser reads keeps output small and well under the stdout limit.
 */
export function buildFfprobeArguments(path: string): string[] {
  return [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_entries",
    [
      "format=duration",
      `stream=${STREAM_FIELDS.join(",")}`,
      "stream_tags=language",
      // attached_pic tells real video from an audio file's cover art.
      "stream_disposition=attached_pic,forced,default",
      // Read from the header with the rest, so chapters cost no decoding.
      "chapter=start_time",
      "chapter_tags=title",
    ].join(":"),
    "-i",
    path,
  ];
}
