/**
 * Pure L0 Tag/Word Cloud aggregation engine with field tokenization,
 * numeric weight ops (`count | sum | avg`), normalized sizing, and restricted-record intersection.
 */

import type { DisplayFieldValue, DisplayRecord } from '../types/dataset-schema.js';
import type { TagCloudColorScheme, TagCloudWeightOp } from '../types/display-config.js';

const DEFAULT_MAX_TAGS = 60; // UX density: keeps word clouds legible and non-overlapping
const DEFAULT_SPLIT_DELIMITERS = ',;|';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Configuration for {@link TagCloudEngine.Build}. */
export interface TagCloudConfig {
  FieldName: string;
  WeightField?: string;
  WeightOp?: TagCloudWeightOp;
  MaxTags?: number;
  MinFrequency?: number;
  SplitDelimiters?: string;
  ColorScheme?: TagCloudColorScheme;
}

/** Single weighted tag entry. */
export interface TagCloudItem {
  Tag: string;
  Weight: number;
  NormalizedWeight: number;
  RecordCount: number;
  MatchingRecords: DisplayRecord[];
}

/** Result returned by {@link TagCloudEngine.Build}. */
export interface TagCloudProjection {
  FieldName: string;
  WeightField?: string;
  WeightOp: TagCloudWeightOp;
  Items: TagCloudItem[];
  TotalRecords: number;
  DistinctTagCount: number;
  RestrictedByFls: boolean;
}

/** Pre-joined tagged-item link row. */
export interface TaggedItemLink {
  TagName: string;
  RecordID: string;
  Weight?: number;
}

interface TagAccumulator {
  Label: string;
  Count: number;
  NumericCount: number;
  Sum: number;
  Records: DisplayRecord[];
}

function normalizeRecordKey(raw: string): string {
  const trimmed = raw.trim();
  return UUID_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/** Pure L0 Tag Cloud engine. */
export class TagCloudEngine {
  /** Builds a {@link TagCloudProjection} by tokenizing `config.FieldName` across `records`. */
  public static Build(
    records: readonly DisplayRecord[],
    config: TagCloudConfig,
    deniedFields?: ReadonlySet<string> | null,
  ): TagCloudProjection {
    const fieldName = config.FieldName.trim();
    const weightOp: TagCloudWeightOp = config.WeightOp ?? 'count';
    if (!fieldName) return { FieldName: '', WeightOp: weightOp, Items: [], TotalRecords: records.length, DistinctTagCount: 0, RestrictedByFls: false };

    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    const weightField = config.WeightField?.trim();
    if (denied.has(fieldName.toLowerCase()) || (weightField && denied.has(weightField.toLowerCase()))) {
      return { FieldName: fieldName, ...(weightField ? { WeightField: weightField } : {}), WeightOp: weightOp, Items: [], TotalRecords: 0, DistinctTagCount: 0, RestrictedByFls: true };
    }

    const delimiters = config.SplitDelimiters ?? DEFAULT_SPLIT_DELIMITERS;
    const splitRe = delimiters.length > 0 ? new RegExp(`[${delimiters.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}]+`) : null;
    const accMap = new Map<string, TagAccumulator>();

    for (const rec of records) {
      const tokens = this.extractTokens(rec[fieldName], splitRe);
      if (tokens.length === 0) continue;
      const weight = weightField ? this.toNum(rec[weightField]) : null;
      const seen = new Set<string>();
      for (const tok of tokens) {
        const key = tok.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        let acc = accMap.get(key);
        if (!acc) { acc = { Label: tok, Count: 0, NumericCount: 0, Sum: 0, Records: [] }; accMap.set(key, acc); }
        acc.Count++;
        acc.Records.push(rec);
        if (weight !== null) { acc.NumericCount++; acc.Sum += weight; }
      }
    }
    return this.finalize(fieldName, weightField, weightOp, accMap, records.length, config.MinFrequency ?? 1, config.MaxTags ?? DEFAULT_MAX_TAGS);
  }

  /** Aggregates tagged-item links strictly intersected with authorized `recordsById`. */
  public static BuildFromTaggedItems(
    links: readonly TaggedItemLink[],
    recordsById: ReadonlyMap<string, DisplayRecord>,
    options?: { MaxTags?: number; MinFrequency?: number; WeightOp?: TagCloudWeightOp; WeightField?: string },
  ): TagCloudProjection {
    const weightOp: TagCloudWeightOp = options?.WeightOp ?? 'count';
    const normalized = new Map<string, DisplayRecord>();
    const distinctRecords = new Set<DisplayRecord>();
    for (const [k, rec] of recordsById.entries()) {
      normalized.set(normalizeRecordKey(k), rec);
      distinctRecords.add(rec);
    }

    const accMap = new Map<string, TagAccumulator>();
    const seenPerTag = new Map<string, Set<DisplayRecord>>();
    for (const link of links) {
      const rec = normalized.get(normalizeRecordKey(link.RecordID));
      if (!rec) continue;
      const label = link.TagName.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      let seen = seenPerTag.get(key);
      if (!seen) { seen = new Set(); seenPerTag.set(key, seen); }
      if (seen.has(rec)) continue;
      seen.add(rec);
      let acc = accMap.get(key);
      if (!acc) { acc = { Label: label, Count: 0, NumericCount: 0, Sum: 0, Records: [] }; accMap.set(key, acc); }
      acc.Count++;
      acc.Records.push(rec);
      const w = options?.WeightField ? this.toNum(rec[options.WeightField]) : (typeof link.Weight === 'number' && Number.isFinite(link.Weight) ? link.Weight : null);
      if (w !== null) { acc.NumericCount++; acc.Sum += w; }
    }
    return this.finalize('__tagged_items__', options?.WeightField, weightOp, accMap, distinctRecords.size, options?.MinFrequency ?? 1, options?.MaxTags ?? DEFAULT_MAX_TAGS, true);
  }

  private static finalize(
    fieldName: string, weightField: string | undefined, weightOp: TagCloudWeightOp,
    accMap: ReadonlyMap<string, TagAccumulator>, totalRecords: number, minFreq: number, maxTags: number,
    allowLinkWeights: boolean = false,
  ): TagCloudProjection {
    const safeMin = Math.max(1, minFreq);
    const safeMax = Math.max(1, maxTags);
    const scored = Array.from(accMap.values())
      .filter((a) => a.Count >= safeMin)
      .map((a) => ({
        Acc: a,
        Weight:
          weightOp === 'count'
            ? a.Count
            : !weightField && !(allowLinkWeights && a.NumericCount > 0)
              ? a.Count
              : a.NumericCount === 0
                ? 0
                : weightOp === 'avg'
                  ? a.Sum / a.NumericCount
                  : a.Sum,
      }))
      .filter((e) => e.Weight > 0)
      .sort((a, b) => b.Weight - a.Weight || a.Acc.Label.localeCompare(b.Acc.Label));

    const sliced = scored.slice(0, safeMax);
    const maxW = sliced.reduce((m, e) => Math.max(m, e.Weight), 0);
    const minW = sliced.reduce((m, e) => Math.min(m, e.Weight), Infinity);
    const span = maxW - minW;

    return {
      FieldName: fieldName,
      ...(weightField ? { WeightField: weightField } : {}),
      WeightOp: weightOp,
      Items: sliced.map((e) => ({
        Tag: e.Acc.Label,
        Weight: e.Weight,
        NormalizedWeight: span > 0 ? (e.Weight - minW) / span : 1,
        RecordCount: e.Acc.Count,
        MatchingRecords: e.Acc.Records,
      })),
      TotalRecords: totalRecords,
      DistinctTagCount: scored.length,
      RestrictedByFls: false,
    };
  }

  private static extractTokens(raw: DisplayFieldValue, splitRe: RegExp | null): string[] {
    if (raw === null || raw === undefined) return [];
    if (Array.isArray(raw)) return raw.map((v) => String(v ?? '').trim()).filter(Boolean);
    const s = String(raw).trim();
    if (!s) return [];
    return splitRe ? s.split(splitRe).map((t) => t.trim()).filter(Boolean) : [s];
  }

  private static toNum(raw: DisplayFieldValue): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    const num = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(num) ? num : null;
  }
}
