/**
 * Escapes a value placed in a filter option inside a `-vf` filtergraph:
 * first for the option parser (`\`, `'`, `:`), then for the filtergraph
 * parser (`\`, `'`, `[`, `]`, `,`, `;`), so any message or file path is
 * read as text, never as filter syntax. No shell is involved.
 */
export function escapeFilterValue(value: string): string {
  return value
    .replace(/[\\':]/g, (character) => `\\${character}`)
    .replace(/[\\'[\],;]/g, (character) => `\\${character}`);
}
