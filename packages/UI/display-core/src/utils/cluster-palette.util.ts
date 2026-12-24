/**
 * Canonical CSS design-token color palette for Cluster Scatter visualizations.
 * Shared across L1 DOM controller and L1A/L1R wrappers so no hardcoded hex colors exist.
 */
export const CLUSTER_PALETTE_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-info)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-color-accent-purple, var(--mj-brand-primary))',
  'var(--mj-color-accent-teal, var(--mj-status-info))',
];
