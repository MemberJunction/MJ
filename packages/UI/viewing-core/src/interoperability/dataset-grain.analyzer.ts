/**
 * L2 Dataset Row Grain Analyzer (`AnalyzeDatasetGrain`).
 * Classifies any `IMJDatasetSchema` / `IDatasetSchema` into one of four canonical row grains
 * (`single-entity`, `multi-entity-join`, `dimension-aggregation`, `computed-projection`),
 * separates Row Identity strategy from Entity Anchors, and extracts lineage-backed dimensions
 * and time-bucket descriptors for bidirectional View <-> Query drilldown discovery.
 */

import {
  InferDateBucketGranularityFromValue,
  TokenizeFieldName,
  type ChartDateBucket,
  type DisplayRecord,
  type IDatasetSchema,
  type RowBindingProvenance,
} from '@memberjunction/display-core';
import { GetDeniedFieldSet, IsMJDatasetSchema, type IMJDataFieldSchema, type IMJDatasetSchema } from '../schema/mj-dataset-schema.js';

/** Four canonical row grains across Views and Queries. */
export type DatasetRowGrain =
  | 'single-entity'
  | 'multi-entity-join'
  | 'dimension-aggregation'
  | 'computed-projection';

/** How an output column anchors a row to a canonical MJ entity. */
export type DatasetEntityAnchorKind = 'primary-key' | 'foreign-key' | 'polymorphic';

/** Row identity strategy used by grids for sort-invariant expansion and selection. */
export type RowIdentityStrategy = 'entity-pk' | 'query-unique-pk' | 'content-hash';

/** Named entity anchor exposed by a dataset row (0, 1, or many per row). */
export interface DatasetEntityAnchor {
  readonly EntityName: string;
  readonly EntityID?: string;
  readonly KeyField: string;
  readonly KeyDisplayName: string;
  readonly Kind: DatasetEntityAnchorKind;
  readonly IsUniquePerRow: boolean;
  readonly EntityIDFieldName?: string;
  readonly Confidence: 'metadata' | 'heuristic';
}

/** Non-summary dimension column exposed by a dataset, including entity lineage and detected date bucket granularity. */
export interface DimensionFieldDescriptor {
  readonly FieldName: string;
  readonly DisplayName: string;
  readonly DataType: IMJDataFieldSchema['DataType'];
  readonly SourceEntityID?: string;
  readonly SourceEntityName?: string;
  readonly SourceFieldName?: string;
  readonly DetectedDateBucket?: ChartDateBucket | null;
  readonly IsComputed: boolean;
  readonly Provenance: RowBindingProvenance;
}

/** Structural row-grain analysis of a View, Query, or Runtime dataset schema. */
export interface DatasetGrainAnalysis {
  readonly Grain: DatasetRowGrain;
  readonly Anchors: readonly DatasetEntityAnchor[];
  readonly Dimensions: readonly DimensionFieldDescriptor[];
  readonly SummaryFieldNames: readonly string[];
  readonly ComputedFieldNames: readonly string[];
  readonly IdentityStrategy: RowIdentityStrategy;
  readonly SummaryLabel: string;
}

const DATE_GRAIN_HEAD_MAP: ReadonlyMap<string, ChartDateBucket> = new Map<string, ChartDateBucket>([
  ['year', 'year'],
  ['fiscalyear', 'year'],
  ['cohortyear', 'year'],
  ['calendaryear', 'year'],
  ['quarter', 'quarter'],
  ['yearquarter', 'quarter'],
  ['fiscalquarter', 'quarter'],
  ['month', 'month'],
  ['ordermonth', 'month'],
  ['yearmonth', 'month'],
  ['calendarmonth', 'month'],
  ['week', 'week'],
  ['yearweek', 'week'],
  ['isoweek', 'week'],
  ['day', 'day'],
  ['orderday', 'day'],
  ['activityday', 'day'],
]);
const CYCLIC_TIME_UNIT_TOKENS: ReadonlySet<string> = new Set([
  'hour', 'day', 'week', 'month', 'quarter', 'year',
]);
const MAX_SAMPLE_VALUES_FOR_BUCKET_INFERENCE = 25; // Caps sample scan per column to keep UI grain analysis instantaneous

function readRowValueCaseInsensitive(row: DisplayRecord, fieldName: string): unknown {
  if (fieldName in row) return row[fieldName];
  const lower = fieldName.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === lower) return row[key];
  }
  return undefined;
}

function checkFieldUniqueInRows(fieldName: string, sampleRows?: readonly DisplayRecord[]): boolean {
  if (!sampleRows || sampleRows.length === 0) {
    return true;
  }
  const seen = new Set<string>();
  for (const row of sampleRows) {
    const val = readRowValueCaseInsensitive(row, fieldName);
    if (val === null || val === undefined || String(val).trim().length === 0) {
      return false;
    }
    const norm = String(val).trim().toLowerCase();
    if (seen.has(norm)) {
      return false;
    }
    seen.add(norm);
  }
  return true;
}

function detectDateBucketForField(
  field: IMJDataFieldSchema,
  sampleRows?: readonly DisplayRecord[],
): ChartDateBucket | null {
  if (sampleRows && sampleRows.length > 0) {
    let checked = 0;
    let detected: ChartDateBucket | null = null;
    for (const row of sampleRows) {
      if (checked >= MAX_SAMPLE_VALUES_FOR_BUCKET_INFERENCE) break;
      const raw = readRowValueCaseInsensitive(row, field.Name);
      if (raw === null || raw === undefined || String(raw).trim() === '') continue;
      checked++;
      const gran = InferDateBucketGranularityFromValue(String(raw));
      if (!gran) {
        detected = null;
        break;
      }
      if (!detected) {
        detected = gran;
      } else if (detected !== gran) {
        detected = null;
        break;
      }
    }
    if (detected) {
      return detected;
    }
  }

  const tokens = TokenizeFieldName(field.Name);
  if (tokens.length === 0) return null;
  // Reject cyclic ordinal-within-period columns like DayOfWeek, HourOfDay, DayOfMonth, MonthOfYear, WeekOfYear
  const ofIdx = tokens.indexOf('of');
  if (
    ofIdx > 0 &&
    ofIdx < tokens.length - 1 &&
    CYCLIC_TIME_UNIT_TOKENS.has(tokens[ofIdx - 1]!) &&
    CYCLIC_TIME_UNIT_TOKENS.has(tokens[ofIdx + 1]!)
  ) {
    return null;
  }
  const head = tokens[tokens.length - 1]!;
  return DATE_GRAIN_HEAD_MAP.get(head) ?? null;
}

function extractEntitySchemaAnchors(
  schema: IMJDatasetSchema,
  deniedLower: ReadonlySet<string>,
): DatasetEntityAnchor[] {
  const anchors: DatasetEntityAnchor[] = [];
  const entityName = schema.EntityInfo?.Name ?? schema.Name;
  const entityId = schema.EntityInfo?.ID;
  const keyFields = (schema.KeyFields ?? []).filter((k) => !deniedLower.has(k.toLowerCase()));
  const primaryKeyName = keyFields[0] ?? schema.EntityInfo?.FirstPrimaryKey?.Name; // first-pk-ok: primary anchor column fallback when KeyFields is empty
  if (entityName && primaryKeyName) {
    const keyFieldMeta = schema.Fields.find((f) => f.Name.toLowerCase() === primaryKeyName.toLowerCase());
    anchors.push({
      EntityName: entityName,
      ...(entityId ? { EntityID: entityId } : {}),
      KeyField: primaryKeyName,
      KeyDisplayName: keyFieldMeta?.DisplayName ?? primaryKeyName,
      Kind: 'primary-key',
      IsUniquePerRow: true,
      Confidence: 'metadata',
    });
  }
  return anchors;
}

function pushAnchorIfNew(
  anchors: DatasetEntityAnchor[],
  seenKeys: Set<string>,
  anchor: DatasetEntityAnchor,
): void {
  const dedupeKey = `${anchor.EntityName.trim().toLowerCase()}::${anchor.KeyField.trim().toLowerCase()}`;
  if (seenKeys.has(dedupeKey)) return;
  seenKeys.add(dedupeKey);
  anchors.push(anchor);
}

function extractQueryAnchors(
  fields: readonly IMJDataFieldSchema[],
  sampleRows?: readonly DisplayRecord[],
): DatasetEntityAnchor[] {
  const anchors: DatasetEntityAnchor[] = [];
  const seen = new Set<string>();

  // Pass 1: Primary key anchors (highest priority)
  for (const field of fields) {
    const mj = field.MJ;
    if (mj?.IsSummary || mj?.IsComputed) continue;
    if (field.IsKey && mj?.SourceEntityName) {
      pushAnchorIfNew(anchors, seen, {
        EntityName: mj.SourceEntityName,
        ...(mj.SourceEntityID ? { EntityID: mj.SourceEntityID } : {}),
        KeyField: field.Name,
        KeyDisplayName: field.DisplayName || field.Name,
        Kind: 'primary-key',
        IsUniquePerRow: checkFieldUniqueInRows(field.Name, sampleRows),
        Confidence: 'metadata',
      });
    }
  }

  // Pass 2: Standard FK & polymorphic anchors
  for (const field of fields) {
    const mj = field.MJ;
    if (mj?.IsSummary || mj?.IsComputed) continue;
    if (mj?.RelatedEntityName) {
      pushAnchorIfNew(anchors, seen, {
        EntityName: mj.RelatedEntityName,
        ...(mj.RelatedEntityID ? { EntityID: mj.RelatedEntityID } : {}),
        KeyField: field.Name,
        KeyDisplayName: field.DisplayName || field.Name,
        Kind: 'foreign-key',
        IsUniquePerRow: checkFieldUniqueInRows(field.Name, sampleRows),
        Confidence: 'metadata',
      });
    } else if (mj?.EntityIDFieldName && mj.SourceEntityName) {
      pushAnchorIfNew(anchors, seen, {
        EntityName: mj.SourceEntityName,
        ...(mj.SourceEntityID ? { EntityID: mj.SourceEntityID } : {}),
        KeyField: field.Name,
        KeyDisplayName: field.DisplayName || field.Name,
        Kind: 'polymorphic',
        IsUniquePerRow: checkFieldUniqueInRows(field.Name, sampleRows),
        EntityIDFieldName: mj.EntityIDFieldName,
        Confidence: 'metadata',
      });
    }
  }

  return anchors;
}

function buildDimensions(
  fields: readonly IMJDataFieldSchema[],
  anchorKeySet: ReadonlySet<string>,
  sampleRows?: readonly DisplayRecord[],
): DimensionFieldDescriptor[] {
  const dimensions: DimensionFieldDescriptor[] = [];
  for (const field of fields) {
    const mj = field.MJ;
    if (mj?.IsSummary || field.IsAggregate) continue;
    if (field.Name.startsWith('__mj_')) continue;
    const dateBucket = detectDateBucketForField(field, sampleRows);
    const isComputed = Boolean(mj?.IsComputed);
    const isAnchor = anchorKeySet.has(field.Name.toLowerCase());
    const provenance: RowBindingProvenance = isAnchor
      ? 'exact-key'
      : dateBucket
        ? 'date-bucket-range'
        : !isComputed && (mj?.SourceEntityID || mj?.SourceEntityName)
          ? 'exact-attribute'
          : 'computed-explicit';

    dimensions.push({
      FieldName: field.Name,
      DisplayName: field.DisplayName || field.Name,
      DataType: field.DataType,
      ...(mj?.SourceEntityID ? { SourceEntityID: mj.SourceEntityID } : {}),
      ...(mj?.SourceEntityName ? { SourceEntityName: mj.SourceEntityName } : {}),
      ...(mj?.SourceFieldName ? { SourceFieldName: mj.SourceFieldName } : {}),
      ...(dateBucket ? { DetectedDateBucket: dateBucket } : {}),
      IsComputed: isComputed,
      Provenance: provenance,
    });
  }
  return dimensions;
}

function buildSummaryLabel(
  grain: DatasetRowGrain,
  anchors: readonly DatasetEntityAnchor[],
  dimensions: readonly DimensionFieldDescriptor[],
): string {
  if (grain === 'single-entity' && anchors.length > 0) {
    return `Keyed by ${anchors[0]!.EntityName}`;
  }
  if (grain === 'multi-entity-join' && anchors.length > 0) {
    const names = Array.from(new Set(anchors.map((a) => a.EntityName))).slice(0, 3);
    return `Multi-entity: ${names.join(', ')}`;
  }
  if (grain === 'dimension-aggregation') {
    const dimNames = dimensions.slice(0, 3).map((d) => d.DisplayName);
    return dimNames.length > 0 ? `Grouped by ${dimNames.join(', ')}` : 'Dimension aggregation';
  }
  return 'Computed projection';
}

/**
 * Classifies any `IMJDatasetSchema` or pure L0 `IDatasetSchema` into one of the four canonical
 * row grains and extracts its entity anchors, dimension descriptors, and row identity strategy.
 */
export function AnalyzeDatasetGrain(
  schema: IMJDatasetSchema | IDatasetSchema | null | undefined,
  sampleRows?: readonly DisplayRecord[],
): DatasetGrainAnalysis {
  if (!schema) {
    return {
      Grain: 'computed-projection',
      Anchors: [],
      Dimensions: [],
      SummaryFieldNames: [],
      ComputedFieldNames: [],
      IdentityStrategy: 'content-hash',
      SummaryLabel: 'No schema loaded',
    };
  }

  const deniedLower = GetDeniedFieldSet(schema);
  const visibleFields: IMJDataFieldSchema[] = (schema.Fields as readonly IMJDataFieldSchema[]).filter(
    (f) => !deniedLower.has(f.Name.toLowerCase()) && !f.MJ?.IsDeniedByFLS,
  );
  const summaryFieldNames = visibleFields
    .filter((f) => Boolean(f.MJ?.IsSummary || f.IsAggregate))
    .map((f) => f.Name);
  const computedFieldNames = visibleFields
    .filter((f) => Boolean(f.MJ?.IsComputed))
    .map((f) => f.Name);

  if (IsMJDatasetSchema(schema) && schema.SourceKind === 'entity') {
    const anchors = extractEntitySchemaAnchors(schema, deniedLower);
    const anchorKeySet = new Set(anchors.map((a) => a.KeyField.toLowerCase()));
    const dimensions = buildDimensions(visibleFields, anchorKeySet, sampleRows);
    return {
      Grain: 'single-entity',
      Anchors: anchors,
      Dimensions: dimensions,
      SummaryFieldNames: summaryFieldNames,
      ComputedFieldNames: computedFieldNames,
      IdentityStrategy: 'entity-pk',
      SummaryLabel: buildSummaryLabel('single-entity', anchors, dimensions),
    };
  }

  const anchors = extractQueryAnchors(visibleFields, sampleRows);
  const anchorKeySet = new Set(anchors.map((a) => a.KeyField.toLowerCase()));
  const dimensions = buildDimensions(visibleFields, anchorKeySet, sampleRows);
  const distinctAnchorEntities = new Set(anchors.map((a) => a.EntityName.toLowerCase()));
  const pkAnchors = anchors.filter((a) => a.Kind === 'primary-key');

  let grain: DatasetRowGrain;
  let identityStrategy: RowIdentityStrategy = 'content-hash';

  if (pkAnchors.length === 1 && distinctAnchorEntities.size === 1 && pkAnchors[0]!.IsUniquePerRow) {
    grain = 'single-entity';
    identityStrategy = 'query-unique-pk';
  } else if (anchors.length > 0) {
    grain = 'multi-entity-join';
    const hasUniquePk = pkAnchors.length === 1 && pkAnchors[0]!.IsUniquePerRow;
    identityStrategy = hasUniquePk ? 'query-unique-pk' : 'content-hash';
  } else {
    const hasGroundedDimension = dimensions.some(
      (d) => (!d.IsComputed && Boolean(d.SourceEntityID || d.SourceEntityName)) || Boolean(d.DetectedDateBucket),
    );
    grain = hasGroundedDimension || (summaryFieldNames.length > 0 && dimensions.length > 0)
      ? 'dimension-aggregation'
      : 'computed-projection';
    identityStrategy = 'content-hash';
  }

  return {
    Grain: grain,
    Anchors: anchors,
    Dimensions: dimensions,
    SummaryFieldNames: summaryFieldNames,
    ComputedFieldNames: computedFieldNames,
    IdentityStrategy: identityStrategy,
    SummaryLabel: buildSummaryLabel(grain, anchors, dimensions),
  };
}
