import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { IsNeedsAttentionOverrideStatus } from './metadata-override-diff';

/** Valid tabs in the Admin Metadata Overrides dashboard. */
export const ADMIN_METADATA_OVERRIDES_TABS = ['needs-attention', 'active', 'disabled', 'all'] as const;

/** Tab union for `AdminMetadataOverridesResourceComponent`. */
export type AdminMetadataOverridesTab = (typeof ADMIN_METADATA_OVERRIDES_TABS)[number];

/** Maximum number of override summaries published into agent context. */
const MAX_AGENT_CONTEXT_OVERRIDES = 25;

/** Type guard for validating tab query parameters and agent tool inputs. */
export function IsValidAdminMetadataOverridesTab(value: string | null | undefined): value is AdminMetadataOverridesTab {
  return typeof value === 'string' && (ADMIN_METADATA_OVERRIDES_TABS as readonly string[]).includes(value);
}

/** Input snapshot for building bounded read-only agent context. */
export interface AdminMetadataOverridesContextInput {
  readonly ActiveTab: AdminMetadataOverridesTab;
  readonly EntityFilter: string;
  readonly SearchQuery: string;
  readonly AllOverrides: readonly MJMetadataOverrideEntity[];
  readonly FilteredOverrides: readonly MJMetadataOverrideEntity[];
  readonly SelectedOverride: MJMetadataOverrideEntity | null;
  readonly IsLoading: boolean;
}

/**
 * Builds a bounded, read-only agent context object for `AdminMetadataOverridesResourceComponent`.
 * Never includes sensitive values or exposes mutation tools.
 */
export function BuildAdminMetadataOverridesAgentContext(
  input: AdminMetadataOverridesContextInput,
): Record<string, unknown> {
  const needsAttentionCount = input.AllOverrides.filter((o) => IsNeedsAttentionOverrideStatus(o.Status)).length;
  const activeCount = input.AllOverrides.filter((o) => o.Status === 'Active').length;
  const disabledCount = input.AllOverrides.filter((o) => o.Status === 'Disabled').length;
  const coreChangedCount = input.AllOverrides.filter((o) => o.Status === 'CoreChanged').length;
  const conflictCount = input.AllOverrides.filter((o) => o.Status === 'Conflict').length;
  const invalidCount = input.AllOverrides.filter((o) => o.Status === 'Invalid').length;
  const orphanedCount = input.AllOverrides.filter((o) => o.Status === 'Orphaned').length;

  const visibleSlice = input.FilteredOverrides.slice(0, MAX_AGENT_CONTEXT_OVERRIDES).map((o) => ({
    ID: o.ID,
    EntityName: o.EntityName,
    FieldName: o.FieldName,
    Status: o.Status,
    Layer: o.ApplicationID ? (o.Application || 'Open App') : 'Install',
  }));

  const entityNames = Array.from(new Set(input.AllOverrides.map((o) => o.EntityName))).sort();

  return {
    Surface: 'AdminMetadataOverrides',
    ActiveTab: input.ActiveTab,
    EntityFilter: input.EntityFilter,
    SearchQuery: input.SearchQuery,
    IsLoading: input.IsLoading,
    TotalOverrideCount: input.AllOverrides.length,
    FilteredOverrideCount: input.FilteredOverrides.length,
    NeedsAttentionCount: needsAttentionCount,
    ActiveCount: activeCount,
    DisabledCount: disabledCount,
    CoreChangedCount: coreChangedCount,
    ConflictCount: conflictCount,
    InvalidCount: invalidCount,
    OrphanedCount: orphanedCount,
    AvailableEntityNames: entityNames.slice(0, MAX_AGENT_CONTEXT_OVERRIDES),
    AvailableEntityCount: entityNames.length,
    VisibleOverrides: visibleSlice,
    VisibleOverridesTruncated: input.FilteredOverrides.length > MAX_AGENT_CONTEXT_OVERRIDES,
    SelectedOverride: input.SelectedOverride
      ? {
          ID: input.SelectedOverride.ID,
          EntityName: input.SelectedOverride.EntityName,
          RecordID: input.SelectedOverride.RecordID,
          FieldName: input.SelectedOverride.FieldName,
          Status: input.SelectedOverride.Status,
          Layer: input.SelectedOverride.ApplicationID ? (input.SelectedOverride.Application || 'Open App') : 'Install',
          HasValidationError: Boolean(input.SelectedOverride.ValidationErrorMessage),
        }
      : null,
  };
}
