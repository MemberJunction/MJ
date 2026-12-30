---
"@memberjunction/display-core": patch
"@memberjunction/display-react": patch
"@memberjunction/react-runtime": patch
"@memberjunction/react-linter": patch
---

Add SQL paging, adaptive caching, and controlled sorting to React `<UserViewViewer>`, `<QueryViewer>`, and `<DataGrid>`:

- **`@memberjunction/display-core` & `@memberjunction/display-react`**: Add controlled `Page`, `PageSize`, `TotalRowCount`, `ExternalPagination`, `ExternalSort`, `OnPageChange`, and `OnSortChange` props to `MJGridController` and React `<DataGrid />`, render an accessible `"Showing X–Y of Total"` pagination bar (with first/prev/next/last buttons and page-size selector), suppress local re-sorting under `ExternalSort`, and synchronize controlled prop changes via `SyncKey` without feedback loops.
- **`@memberjunction/react-runtime`**: Add `UseAdaptivePagedDataset` (`viewer-paging-controller.ts`) and wire both `<UserViewViewer>` and `<QueryViewer>` to adaptive caching and SQL paging/sorting:
  - Initial load fetches up to `MaxCachedRows` (default `1,000`) and reads authoritative `TotalRowCount`.
  - Datasets within the limit stay in memory (`full` mode) for client-side paging and global sorting with zero extra server calls.
  - Datasets above the limit switch to SQL-paged mode (`partial` mode) using `startRow` + `maxRows` with FIFO oldest-first page cache eviction, route column sorts to SQL (`orderBy`), clear cached pages and return to page 1 on sort, display a visible partial-results notice, discard stale slow responses via a monotonic request sequence counter, reset to page 1 on filter/parameter/view/query changes, auto-recover unsorted if a saved query refuses `OrderBy`, and keep the grid usable with a Retry control when a page fetch fails.
  - Honor `PageSize` (and `MaxCachedRows`) on both `<UserViewViewer>` and `<QueryViewer>`, and forward controlled grid paging/sorting props through `<DataViewer>`.
- **`@memberjunction/react-linter`**: Update Gate G8 ambient TSX catalog declarations (`MJDisplayDataGridProps`, `MJDisplayDataViewerProps`, `MJDisplayUserViewViewerProps`, `MJDisplayQueryViewerProps`) for the new paging and sorting props.
