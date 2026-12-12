import type { EntityInfo, UserInfo } from '@memberjunction/core';
import type { TagCloudColorScheme, TagCloudWeightOp } from '../types/view-config-schemas.js';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Default maximum distinct tags rendered in a Tag Cloud. */
const DEFAULT_MAX_TAGS = 60; // UX density: keeps word-cloud layout legible and non-overlapping
/** Default delimiters splitting multi-value tag strings. */
const DEFAULT_SPLIT_DELIMITERS = ',;|';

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

interface TagAccumulator {
  DisplayLabel: string;
  Count: number;
  NumericCount: number;
  Sum: number;
  Records: ViewingRecord[];
}

/**
 * Framework-agnostic L0 engine aggregating entity field values or `MJ: Tagged Items` links
 * into normalized weighted tag clouds with FLS protection and instant drill-down record sets.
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
    const fieldName = config.FieldName?.trim();
    const weightOp: TagCloudWeightOp = config.WeightOp ?? 'count';
    if (!fieldName) {
      return {
        FieldName: '',
        WeightOp: weightOp,
        Items: [],
        TotalRecords: records.length,
        DistinctTagCount: 0,
        RestrictedByFls: false,
      };
    }

    const denied = entityInfo && user ? entityInfo.GetDeniedReadFields(user) : new Set<string>();
    const weightField = config.WeightField?.trim();
    if (
      denied.has(fieldName.toLowerCase()) ||
      (weightField && denied.has(weightField.toLowerCase()))
    ) {
      return {
        FieldName: fieldName,
        ...(weightField ? { WeightField: weightField } : {}),
        WeightOp: weightOp,
        Items: [],
        TotalRecords: 0,
        DistinctTagCount: 0,
        RestrictedByFls: true,
      };
    }

    const delimiters = config.SplitDelimiters ?? DEFAULT_SPLIT_DELIMITERS;
    const splitRegex = delimiters.length > 0
      ? new RegExp(`[${delimiters.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}]+`)
      : null;

    const accMap = new Map<string, TagAccumulator>();

    for (const rec of records) {
      const tokens = this.extractTokens(rec[fieldName], splitRegex);
      if (tokens.length === 0) continue;

      const weightNum = weightField ? this.toFiniteNumber(rec[weightField]) : null;
      const seenInRecord = new Set<string>();

      for (const token of tokens) {
        const normKey = token.toLowerCase();
        if (seenInRecord.has(normKey)) continue;
        seenInRecord.add(normKey);

        let acc = accMap.get(normKey);
        if (!acc) {
          acc = { DisplayLabel: token, Count: 0, NumericCount: 0, Sum: 0, Records: [] };
          accMap.set(normKey, acc);
        }
        acc.Count++;
        acc.Records.push(rec);
        if (weightNum !== null) {
          acc.NumericCount++;
          acc.Sum += weightNum;
        }
      }
    }

    const minFreq = Math.max(1, config.MinFrequency ?? 1);
    const maxTags = Math.max(1, config.MaxTags ?? DEFAULT_MAX_TAGS);

    const scored = Array.from(accMap.values())
      .filter((a) => a.Count >= minFreq)
      .map((a) => ({
        Acc: a,
        Weight: this.computeWeight(a, weightOp, Boolean(weightField)),
      }))
      .filter((entry) => entry.Weight > 0)
      .sort((a, b) => b.Weight - a.Weight || a.Acc.DisplayLabel.localeCompare(b.Acc.DisplayLabel));

    const totalDistinct = scored.length;
    const sliced = scored.slice(0, maxTags);
    const maxW = sliced.reduce((m, e) => Math.max(m, e.Weight), 0);
    const minW = sliced.reduce((m, e) => Math.min(m, e.Weight), Infinity);
    const span = maxW - minW;

    const items: TagCloudItem[] = sliced.map((entry) => ({
      Tag: entry.Acc.DisplayLabel,
      Weight: entry.Weight,
      NormalizedWeight: span > 0 ? (entry.Weight - minW) / span : 1,
      RecordCount: entry.Acc.Count,
      MatchingRecords: entry.Acc.Records,
    }));

    return {
      FieldName: fieldName,
      ...(weightField ? { WeightField: weightField } : {}),
      WeightOp: weightOp,
      Items: items,
      TotalRecords: records.length,
      DistinctTagCount: totalDistinct,
      RestrictedByFls: false,
    };
  }

  /**
   * Builds a {@link TagCloudProjection} from `MJ: Tagged Items` links joined to loaded records.
   */
  public static BuildFromTaggedItems(
    links: readonly TaggedItemRecordLink[],
    recordsById: ReadonlyMap<string, ViewingRecord>,
    maxTags: number = DEFAULT_MAX_TAGS
  ): TagCloudProjection {
    const accMap = new Map<string, TagAccumulator>();
    for (const link of links) {
      const label = link.TagName?.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      let acc = accMap.get(key);
      if (!acc) {
        acc = { DisplayLabel: label, Count: 0, NumericCount: 0, Sum: 0, Records: [] };
        accMap.set(key, acc);
      }
      acc.Count++;
      if (typeof link.Weight === 'number' && Number.isFinite(link.Weight)) {
        acc.NumericCount++;
        acc.Sum += link.Weight;
      }
      const matched = recordsById.get(link.RecordID.toLowerCase());
      if (matched) {
        acc.Records.push(matched);
      }
    }

    const scored = Array.from(accMap.values())
      .map((a) => ({ Acc: a, Weight: a.NumericCount > 0 ? a.Sum : a.Count }))
      .sort((a, b) => b.Weight - a.Weight || a.Acc.DisplayLabel.localeCompare(b.Acc.DisplayLabel));

    const sliced = scored.slice(0, Math.max(1, maxTags));
    const maxW = sliced.reduce((m, e) => Math.max(m, e.Weight), 0);
    const minW = sliced.reduce((m, e) => Math.min(m, e.Weight), Infinity);
    const span = maxW - minW;

    return {
      FieldName: '__tagged_items__',
      WeightOp: 'count',
      Items: sliced.map((entry) => ({
        Tag: entry.Acc.DisplayLabel,
        Weight: entry.Weight,
        NormalizedWeight: span > 0 ? (entry.Weight - minW) / span : 1,
        RecordCount: entry.Acc.Count,
        MatchingRecords: entry.Acc.Records,
      })),
      TotalRecords: recordsById.size,
      DistinctTagCount: scored.length,
      RestrictedByFls: false,
    };
  }

  private static extractTokens(raw: ViewingFieldValue, splitRegex: RegExp | null): string[] {
    if (raw === null || raw === undefined) return [];
    if (Array.isArray(raw)) {
      return raw.map((v) => String(v ?? '').trim()).filter((s) => s.length > 0);
    }
    const str = String(raw).trim();
    if (!str) return [];
    if (!splitRegex) return [str];
    return str
      .split(splitRegex)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  private static computeWeight(acc: TagAccumulator, op: TagCloudWeightOp, hasWeightField: boolean): number {
    if (!hasWeightField || op === 'count') return acc.Count;
    if (acc.NumericCount === 0) return 0;
    return op === 'avg' ? acc.Sum / acc.NumericCount : acc.Sum;
  }

  private static toFiniteNumber(raw: ViewingFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(num) ? num : null;
  }
}
