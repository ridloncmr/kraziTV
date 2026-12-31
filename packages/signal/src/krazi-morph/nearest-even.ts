/**
 * Rounds a length to the nearest even one, which H.264's 4:2:0 color needs of
 * every size and position. Never rounds a sliver down to nothing.
 */
export function nearestEven(value: number): number {
  return Math.max(2, 2 * Math.round(value / 2));
}
