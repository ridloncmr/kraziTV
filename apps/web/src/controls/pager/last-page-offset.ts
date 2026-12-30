/**
 * Where a list's last page starts, for a list that shrank below the page on
 * screen, so the owner steps back to rows instead of reading an empty page.
 */
export function lastPageOffset(total: number, limit: number): number {
  return Math.max(0, Math.ceil(total / limit) - 1) * limit;
}
