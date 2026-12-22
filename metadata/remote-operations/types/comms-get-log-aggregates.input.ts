/** Input for `Communications.GetLogAggregates` (server-side count_only aggregations for Monitor, Providers, and Bulk Runs). */
export interface CommsGetLogAggregatesInput {
  /** Which dashboard surface's aggregations to compute. */
  Scope: 'Monitor' | 'Providers' | 'Runs';
  /** Lookback window in hours for `Monitor` and `Providers` scopes (defaults to 24, clamped to 1..720). */
  WindowHours?: number;
  /** When true in `Monitor` scope, includes dry-run log rows; otherwise restricts to live rows (`IsDryRun = 0`). */
  IncludeDryRun?: boolean;
  /** Provider IDs to aggregate in `Monitor` or `Providers` scope. */
  ProviderIDs?: string[];
  /** Communication Run IDs to aggregate in `Runs` scope. */
  RunIDs?: string[];
}
