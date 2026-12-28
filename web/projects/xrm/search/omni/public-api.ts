// @attome/xrm/search/omni — the client of the record search (`GET /api/v1/search`).
//
// Split out of `@attome/xrm/search` (U13) so the shell's search can use it
// without importing the search module's screens (the lab, gap queue, coverage
// and draft queue): D-314's rule that one entry point never pulls a sibling's
// screens into its own chunk. `@attome/xrm/search` re-exports everything here.
export { DEBOUNCE_MS, MIN_QUERY_LENGTH, SearchService, groupHits } from './search.service';
export type { HitGroup, SearchHit, SearchPassage, SearchResponse } from './search.service';
export { SearchPassageComponent } from './search-passage/search-passage.component';
