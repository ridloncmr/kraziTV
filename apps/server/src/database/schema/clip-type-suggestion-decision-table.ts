/** A file whose suggested clip type the owner declined, so it is not asked about again. */
export interface ClipTypeSuggestionDecisionTable {
  media_item_id: string;
  declined_at: number;
}
