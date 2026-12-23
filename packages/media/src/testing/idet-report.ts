/**
 * What FFmpeg's `idet` filter prints to stderr for these multi-frame counts.
 * The single-frame line above them disagrees on purpose, because the rule must
 * not read it.
 */
export function idetReport(
  topFirst: number,
  bottomFirst: number,
  progressive: number,
  undetermined: number,
): string {
  const prefix = "[Parsed_idet_0 @ 0x5fb38c97e600]";
  const pad = (count: number): string => String(count).padStart(6);
  return [
    `${prefix} Repeated Fields: Neither:    90 Top:     0 Bottom:     0`,
    `${prefix} Single frame detection: TFF:     7 BFF:     7 Progressive:    14 Undetermined:    72`,
    `${prefix} Multi frame detection: TFF:${pad(topFirst)} BFF:${pad(bottomFirst)} Progressive:${pad(progressive)} Undetermined:${pad(undetermined)}`,
    "",
  ].join("\n");
}
