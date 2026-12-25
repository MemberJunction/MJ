import type { EntityInfo, UserInfo } from '@memberjunction/core';
import {
  TagCloudEngine,
  type DisplayRecord,
} from '@memberjunction/display-core';
import type { TagCloudColorScheme, TagCloudWeightOp } from '../types/view-config-schemas.js';
import type { ViewingRecord } from '../types/view-metadata.types.js';
import { NormalizeViewingRecordKey } from '../utils/record.util.js';
import { ToDisplayRecord } from '../schema/sql-type-mapping.util.js';

/** Default maximum distinct tags rendered in a Tag Cloud. */
const DEFAULT_MAX_TAGS = 60; // UX density: keeps word-cloud layout legible and non-overlapping

/** Configuration for {@link TagCloudAggregatorEngine.Build}. */
export interface TagCloudConfig {
  /** Entity text/enum/tag field to extract tokens from. */
  FieldName: string;
  /** Optional numeric field whose sum/avg weights each tag (defaults to frequency count). */
  WeightField?: string;
  /** Weight aggregation operator (`'count' | 'sum' | 'avg'`, default `'count'`). */
  WeightOp?: TagCloudWeightOp;
  /** Maximum top tags returned (default `60`). */
  MaxTags?: number;
  /** Minimum record frequency required for a tag to appear (default `1`). */
  MinFrequency?: number;
  /** Delimiter characters used to split multi-tag field strings (default `',;|'`). */
  SplitDelimiters?: string;
  /** Color scheme token preset. */
  ColorScheme?: TagCloudColorScheme;
}

/** Single weighted tag entry ready for `<mj-word-cloud>` or TSX/JSX word clouds. */
export interface TagCloudItem {
  /** Normalized display tag text. */
  Tag: string;
  /** Computed weight driving font size. */
  Weight: number;
  /** Normalized weight in `0..1` range across the cloud. */
  NormalizedWeight: number;
  /** Count of source records containing this tag. */
  RecordCount: number;
  /** Matching records for instant client-side drill-down. */
  MatchingRecords: ViewingRecord[];
}

/** Result of {@link TagCloudAggregatorEngine.Build}. */
export interface TagCloudProjection {
  FieldName: string;
  WeightField?: string;
  WeightOp: TagCloudWeightOp;
  Items: TagCloudItem[];
  TotalRecords: number;
  DistinctTagCount: number;
  RestrictedByFls: boolean;
}

/** Pre-joined tagged-item row shape from `MJ: Tagged Items` for `sourceMode === 'tagged_items'`. */
export interface TaggedItemRecordLink {
  TagName: string;
  RecordID: string;
  Weight?: number;
}

/** Options controlling tagged-item aggregation in {@link TagCloudAggregatorEngine.BuildFromTaggedItems} and {@link TagCloudAggregatorEngine.AggregateTaggedItems}. */
export interface TaggedItemsAggregationOptions {
  /** Maximum top tags returned (default `60`). */
  MaxTags?: number;
  /** Minimum authorized record frequency required for a tag to appear (default `1`). */
  MinFrequency?: number;
  /** Weight aggregation operator (`'count' | 'sum' | 'avg'`). */
  WeightOp?: TagCloudWeightOp;
  /** Optional numeric field on matched authorized records used to weight tags when `WeightOp` is `'sum'` or `'avg'`. */
  WeightField?: string;
  /** Optional entity metadata for FLS read-denial checks on `WeightField`. */
  EntityInfo?: EntityInfo | null;
  /** Optional user context for FLS read-denial checks on `WeightField`. */
  User?: UserInfo | null;
}

/** Authorized record set input for {@link TagCloudAggregatorEngine.AggregateTaggedItems}. */
export interface AuthorizedTaggedRecordSource {
  Records: readonly ViewingRecord[];
  PkFieldNames: readonly string[];
}

function buildDisplayRecordLookup(records: readonly ViewingRecord[]): {
  DisplayRecords: DisplayRecord[];
  OriginByDisplay: WeakMap<DisplayRecord, ViewingRecord>;
} {
  const displayRecords: DisplayRecord[] = [];
  const originByDisplay = new WeakMap<DisplayRecord, ViewingRecord>();
  for (const rec of records) {
    const dr = ToDisplayRecord(rec as Record<string, unknown>);
    displayRecords.push(dr);
    originByDisplay.set(dr, rec);
  }
  return { DisplayRecords: displayRecords, OriginByDisplay: originByDisplay };
}

function restoreProjection(
  projection: ReturnType<typeof TagCloudEngine.Build>,
  originByDisplay: WeakMap<DisplayRecord, ViewingRecord>,
): TagCloudProjection {
  return {
    ...projection,
    Items: projection.Items.map((item) => ({
      ...item,
      MatchingRecords: item.MatchingRecords.map(
        (dr) => originByDisplay.get(dr) ?? (dr as ViewingRecord),
      ),
    })),
  };
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `TagCloudEngine`.
 * Adds `EntityInfo`/`UserInfo` FLS denial resolution and `MJ: Tagged Items` composite-PK indexing.
 */
export class TagCloudAggregatorEngine {
  /**
   * Builds a {@link TagCloudProjection} by tokenizing `config.FieldName` across `records`.
   */
  public static Build(
    records: readonly ViewingRecord[],
    config: TagCloudConfig,
    entityInfo?: EntityInfo | null,
    user?: UserInfo | null
  ): TagCloudProjection {
    const denied = entityInfo && user ? entityInfo.GetEffectiveDeniedReadFields(user) : undefined;
    const { DisplayRecords, OriginByDisplay } = buildDisplayRecordLookup(records);
    const result = TagCloudEngine.Build(DisplayRecords, config, denied);
    return restoreProjection(result, OriginByDisplay);
  }

  /**
   * Builds a {@link TagCloudProjection} from `MJ: Tagged Items` links strictly intersected with
   * the authorized, loaded `recordsById` map BEFORE accumulating frequency or measure weights.
   * Links pointing to records outside the active view or unauthorized records are completely ignored.
   */
  public static BuildFromTaggedItems(
    links: readonly TaggedItemRecordLink[],
    recordsById: ReadonlyMap<string, ViewingRecord>,
    maxTagsOrOptions: number | TaggedItemsAggregationOptions = DEFAULT_MAX_TAGS
  ): TagCloudProjection {
    const opts: TaggedItemsAggregationOptions =
      typeof maxTagsOrOptions === 'number' ? { MaxTags: maxTagsOrOptions } : maxTagsOrOptions;
    const weightField = opts.WeightField?.trim();
    const weightOp: TagCloudWeightOp = opts.WeightOp ?? 'count';

    if (weightField && opts.EntityInfo && opts.User) {
      const denied = opts.EntityInfo.GetEffectiveDeniedReadFields(opts.User);
      if (denied.has(weightField.toLowerCase())) {
        return {
          FieldName: '__tagged_items__',
          WeightField: weightField,
          WeightOp: weightOp,
          Items: [],
          TotalRecords: 0,
          DistinctTagCount: 0,
          RestrictedByFls: true,
        };
      }
    }

    const displayByKey = new Map<string, DisplayRecord>();
    const originByDisplay = new WeakMap<DisplayRecord, ViewingRecord>();
    const displayByOrigin = new WeakMap<ViewingRecord, DisplayRecord>();

    for (const [rawKey, rec] of recordsById.entries()) {
      const normKey = NormalizeViewingRecordKey(rawKey);
      if (!normKey) continue;
      let dr = displayByOrigin.get(rec);
      if (!dr) {
        dr = ToDisplayRecord(rec as Record<string, unknown>);
        displayByOrigin.set(rec, dr);
        originByDisplay.set(dr, rec);
      }
      displayByKey.set(normKey, dr);
    }

    const normalizedLinks: TaggedItemRecordLink[] = [];
    for (const link of links) {
      const normId = typeof link.RecordID === 'string' ? NormalizeViewingRecordKey(link.RecordID) : '';
      if (!normId) continue;
      normalizedLinks.push({ ...link, RecordID: normId });
    }

    const effectiveWeightOp: TagCloudWeightOp =
      opts.WeightOp ?? (weightField || normalizedLinks.some((l) => typeof l.Weight === 'number') ? 'sum' : 'count');

    const result = TagCloudEngine.BuildFromTaggedItems(normalizedLinks, displayByKey, {
      MaxTags: opts.MaxTags,
      MinFrequency: opts.MinFrequency,
      WeightOp: effectiveWeightOp,
      WeightField: weightField,
    });
    return restoreProjection(result, originByDisplay);
  }

  /**
   * Aggregates `MJ: Tagged Items` links strictly intersected with an authorized loaded record set
   * (either a pre-indexed `Map<recordId, ViewingRecord>` or `{ Records, PkFieldNames }`).
   */
  public static AggregateTaggedItems(
    links: readonly TaggedItemRecordLink[],
    authorizedSource: ReadonlyMap<string, ViewingRecord> | AuthorizedTaggedRecordSource,
    options?: TaggedItemsAggregationOptions
  ): TagCloudProjection {
    if (authorizedSource instanceof Map) {
      return this.BuildFromTaggedItems(links, authorizedSource, options);
    }
    const source = authorizedSource as AuthorizedTaggedRecordSource;
    const byId = new Map<string, ViewingRecord>();
    for (const rec of source.Records) {
      if (source.PkFieldNames.length === 1) {
        const pkName = source.PkFieldNames[0];
        const rawVal = rec[pkName];
        if (rawVal !== null && rawVal !== undefined && String(rawVal).trim().length > 0) {
          const normalizedVal = NormalizeViewingRecordKey(String(rawVal));
          if (normalizedVal) {
            byId.set(normalizedVal, rec);
            byId.set(`${pkName}|${normalizedVal}`, rec);
          }
        }
      } else if (source.PkFieldNames.length > 1) {
        const parts: string[] = [];
        for (const pkName of source.PkFieldNames) {
          const rawVal = rec[pkName];
          if (rawVal !== null && rawVal !== undefined && String(rawVal).trim().length > 0) {
            parts.push(`${pkName}|${NormalizeViewingRecordKey(String(rawVal))}`);
          }
        }
        if (parts.length === source.PkFieldNames.length) {
          byId.set(parts.join('||'), rec);
        }
      }
    }
    return this.BuildFromTaggedItems(links, byId, options);
  }
}
