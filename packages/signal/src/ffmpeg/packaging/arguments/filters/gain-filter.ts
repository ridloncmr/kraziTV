// How high a raise may take a clip's peaks, where 0 dB is full scale. AAC gives
// sudden sounds higher peaks than it was given, by about 5 dB in a burst of noise
// on FFmpeg 6.1, and a viewer's player cuts off what passes full scale.
const RAISED_PEAK_DB = -6;

/**
 * Raises or lowers sound by a gain. Lowering changes everything alike. Raising
 * stops at `RAISED_PEAK_DB`: a peak that would pass it is raised only that far,
 * and one the file already had above it is left as it was. So no moment of a
 * clip comes out quieter for being raised, and no peak is pushed past full scale.
 */
export function gainFilter(gainDb: number): string {
  if (gainDb < 0) return `volume=${gainDb}dB`;
  const fullRaiseTo = (RAISED_PEAK_DB - gainDb).toFixed(1);
  const points = [
    `-90/${(gainDb - 90).toFixed(1)}`,
    `${fullRaiseTo}/${RAISED_PEAK_DB}`,
    `${RAISED_PEAK_DB}/${RAISED_PEAK_DB}`,
    "0/0",
  ];
  // No attack, so not even the first peak gets past, and no delay to the sound.
  return `compand=attacks=0:decays=0.05:points=${points.join("|")}`;
}
