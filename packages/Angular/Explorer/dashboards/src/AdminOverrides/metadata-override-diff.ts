import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';

export type OverrideDiffLineKind = 'same' | 'changed' | 'added' | 'removed';

/** One aligned row in the side-by-side Core vs Override diff viewer. */
export interface OverrideDiffRow {
  readonly LineNumber: number;
  readonly LeftText: string;
  readonly RightText: string;
  readonly Kind: OverrideDiffLineKind;
}

/** Result of computing a side-by-side diff between `StoredCoreValue` and `OverrideValue`. */
export interface OverrideValueDiffResult {
  readonly IsJsonFormatted: boolean;
  readonly LeftFormatted: string;
  readonly RightFormatted: string;
  readonly Rows: readonly OverrideDiffRow[];
  readonly HasDifferences: boolean;
}

/** One visual node in the `Core -> Open App -> Install` chain for an override target. */
export interface OverrideLayerChainNode {
  readonly Override: MJMetadataOverrideEntity;
  readonly LayerLabel: string;
  readonly IsInstallLayer: boolean;
  readonly IsSelected: boolean;
  readonly IsWinner: boolean;
}

/** Returns true when an override's status requires administrator review in the Needs Attention tab. */
export function IsNeedsAttentionOverrideStatus(status: MJMetadataOverrideEntity['Status']): boolean {
  return status === 'CoreChanged' || status === 'Conflict' || status === 'Invalid' || status === 'Orphaned';
}

/** Formats a readable layer label (`Install` vs `Open App: <Name>`). */
export function FormatAdminOverrideLayerLabel(override: MJMetadataOverrideEntity): string {
  if (!override.ApplicationID) {
    return 'Install';
  }
  const appName = override.Application?.trim();
  return appName && appName.length > 0 ? `Open App: ${appName}` : `Open App (${override.ApplicationID})`;
}

function tryFormatJson(raw: string | null | undefined): { isJson: boolean; formatted: string } {
  if (raw === null || raw === undefined) {
    return { isJson: false, formatted: '(NULL)' };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { isJson: false, formatted: '(empty string)' };
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return { isJson: true, formatted: JSON.stringify(parsed, null, 2) };
    } catch {
      return { isJson: false, formatted: raw };
    }
  }
  return { isJson: false, formatted: raw };
}

/**
 * Builds a side-by-side line diff between `StoredCoreValue` (left) and `OverrideValue` (right),
 * automatically pretty-printing valid JSON payloads (including `JSONType` columns).
 */
export function BuildOverrideValueDiff(
  storedCoreValue: string | null | undefined,
  overrideValue: string | null | undefined,
  preferJson = false,
): OverrideValueDiffResult {
  const leftParsed = tryFormatJson(storedCoreValue);
  const rightParsed = tryFormatJson(overrideValue);
  const isJsonFormatted = preferJson ? (leftParsed.isJson || rightParsed.isJson) : (leftParsed.isJson || rightParsed.isJson);

  const leftFormatted = leftParsed.formatted;
  const rightFormatted = rightParsed.formatted;
  const leftLines = leftFormatted.split('\n');
  const rightLines = rightFormatted.split('\n');
  const maxLen = Math.max(leftLines.length, rightLines.length);

  const rows: OverrideDiffRow[] = [];
  let hasDifferences = false;

  for (let i = 0; i < maxLen; i++) {
    const leftText = i < leftLines.length ? leftLines[i] : '';
    const rightText = i < rightLines.length ? rightLines[i] : '';
    let kind: OverrideDiffLineKind = 'same';
    if (i >= leftLines.length) {
      kind = 'added';
      hasDifferences = true;
    } else if (i >= rightLines.length) {
      kind = 'removed';
      hasDifferences = true;
    } else if (leftText !== rightText) {
      kind = 'changed';
      hasDifferences = true;
    }
    rows.push({
      LineNumber: i + 1,
      LeftText: leftText,
      RightText: rightText,
      Kind: kind,
    });
  }

  return {
    IsJsonFormatted: isJsonFormatted,
    LeftFormatted: leftFormatted,
    RightFormatted: rightFormatted,
    Rows: rows,
    HasDifferences: hasDifferences,
  };
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  return 0;
}

/** Deterministic conflict winner comparator matching server `CompareCompetingOverrideLeaves`. */
export function CompareAdminOverridePrecedence(a: MJMetadataOverrideEntity, b: MJMetadataOverrideEntity): number {
  const updatedDiff = toTimestampMs(b.__mj_UpdatedAt) - toTimestampMs(a.__mj_UpdatedAt);
  if (updatedDiff !== 0) {
    return updatedDiff;
  }
  const createdDiff = toTimestampMs(b.__mj_CreatedAt) - toTimestampMs(a.__mj_CreatedAt);
  if (createdDiff !== 0) {
    return createdDiff;
  }
  const aId = NormalizeUUID(a.ID);
  const bId = NormalizeUUID(b.ID);
  if (bId > aId) return 1;
  if (bId < aId) return -1;
  return 0;
}

function sameTargetField(a: MJMetadataOverrideEntity, b: MJMetadataOverrideEntity): boolean {
  const sameEntity = a.EntityID && b.EntityID
    ? UUIDsEqual(a.EntityID, b.EntityID)
    : a.EntityName.toLowerCase() === b.EntityName.toLowerCase();
  return (
    sameEntity &&
    a.RecordID.trim().toLowerCase() === b.RecordID.trim().toLowerCase() &&
    a.FieldName.trim().toLowerCase() === b.FieldName.trim().toLowerCase()
  );
}

/**
 * Resolves the ancestor->leaf layer chain and any competing sibling overrides sharing the exact
 * same `(EntityID, RecordID, FieldName)` target as `selected`.
 */
export function BuildOverrideLayerTopology(
  allOverrides: readonly MJMetadataOverrideEntity[],
  selected: MJMetadataOverrideEntity,
): {
  Chain: OverrideLayerChainNode[];
  CompetingSiblings: MJMetadataOverrideEntity[];
  WinnerID: string;
  RootOverride: MJMetadataOverrideEntity;
} {
  const group = allOverrides.filter((o) => sameTargetField(o, selected));
  const participating = group.filter((o) => o.Status !== 'Disabled');
  const pool = participating.length > 0 ? participating : [selected];

  const byId = new UUIDMap<MJMetadataOverrideEntity>();
  const childByParentId = new UUIDMap<MJMetadataOverrideEntity>();
  const referencedParents = new UUIDSet();
  for (const row of pool) {
    byId.Set(row.ID, row);
  }
  for (const row of pool) {
    if (row.ParentID && byId.Has(row.ParentID)) {
      referencedParents.Add(row.ParentID);
      if (!childByParentId.Has(row.ParentID)) {
        childByParentId.Set(row.ParentID, row);
      }
    }
  }

  const leaves = pool.filter((row) => !referencedParents.Has(row.ID));
  const sortedLeaves = [...(leaves.length > 0 ? leaves : pool)].sort(CompareAdminOverridePrecedence);
  const winner = sortedLeaves[0] ?? selected;

  // Walk ancestor chain from selected (or winner if selected is Disabled) up to root.
  const chainEntities: MJMetadataOverrideEntity[] = [];
  const visited = new UUIDSet();
  let cursor: MJMetadataOverrideEntity | undefined = selected;
  while (cursor && !visited.Has(cursor.ID)) {
    visited.Add(cursor.ID);
    chainEntities.unshift(cursor);
    cursor = cursor.ParentID ? byId.Get(cursor.ParentID) : undefined;
  }

  // Also walk downward from selected to its descendant if selected is an ancestor.
  let descendant = childByParentId.Get(selected.ID);
  while (descendant && !visited.Has(descendant.ID)) {
    visited.Add(descendant.ID);
    chainEntities.push(descendant);
    descendant = childByParentId.Get(descendant.ID);
  }

  const chain: OverrideLayerChainNode[] = chainEntities.map((item) => ({
    Override: item,
    LayerLabel: FormatAdminOverrideLayerLabel(item),
    IsInstallLayer: !item.ApplicationID,
    IsSelected: UUIDsEqual(item.ID, selected.ID),
    IsWinner: UUIDsEqual(item.ID, winner.ID),
  }));

  const competingSiblings = sortedLeaves.length > 1 ? sortedLeaves : [];
  const rootOverride = chainEntities[0] ?? selected;

  return {
    Chain: chain,
    CompetingSiblings: competingSiblings,
    WinnerID: winner.ID,
    RootOverride: rootOverride,
  };
}
