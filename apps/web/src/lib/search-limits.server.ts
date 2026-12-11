import "server-only";

export const PRESEARCH_KEYWORD_LIMIT = 2;
export const SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT = 5;

export interface SearchKeywordBudget {
  remaining: number;
}

export function createSupplementalSearchBudget(): SearchKeywordBudget {
  return {
    remaining: SUPPLEMENTAL_SEARCH_KEYWORD_LIMIT
  };
}
