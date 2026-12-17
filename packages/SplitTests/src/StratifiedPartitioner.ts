import { createHash } from 'node:crypto';

import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import type { SplitTestJsonValue } from '@memberjunction/split-tests-client';

/** Field value supported in stratification buckets during audience partitioning. */
export type StratumFieldValue = SplitTestJsonValue | Date | undefined;

/** Single audience record prepared for deterministic stratified partitioning. */
export interface StratifiableAudienceRecord {
  /** Compact canonical primary key string (matches `MJ: List Details.RecordID`). */
  RecordID: string;
  /** Optional field values keyed by field name for stratification bucketing. */
  StrataValues?: Record<string, StratumFieldValue>;
}

/** Variant allocation specification passed to {@link PartitionAudienceRecords}. */
export interface PartitionVariantSpec {
  /** Unique variant key within the split test. */
  VariantKey: string;
  /** True for the unexposed holdout arm. */
  IsHoldout: boolean;
  /** Relative or percentage traffic weight (used in `'Percentage'` mode). */
  TrafficWeight: number;
  /** Fixed quota count (used in `'Fixed Count'` mode). */
  FixedCount?: number | null;
}

/** Input parameters for {@link PartitionAudienceRecords}. */
export interface StratifiedPartitionParams {
  /** Audience records to partition. */
  Records: readonly StratifiableAudienceRecord[];
  /** Variant definitions (non-holdout and optional explicit holdout arm). */
  Variants: readonly PartitionVariantSpec[];
  /** Allocation mode (`'Percentage'` or `'Fixed Count'`). */
  AllocationMode: MJSplitTestEntity['AllocationMode'];
  /** Partition strategy (`'Stratified'` uses `StratifyByFields`; `'Random'` uses single stratum). */
  PartitionStrategy: MJSplitTestEntity['PartitionStrategy'];
  /** Field names used to form balanced strata. */
  StratifyByFields?: readonly string[];
  /** Percentage of audience reserved for holdout in `'Percentage'` mode (0..100). */
  HoldoutPct?: number;
  /** Fixed count reserved for holdout in `'Fixed Count'` mode. */
  HoldoutCount?: number | null;
  /** Deterministic salt (e.g. `SplitTest.Configuration.HashSalt ?? SplitTest.Slug`). */
  HashSalt: string;
}

/** Deterministic output of {@link PartitionAudienceRecords}. */
export interface StratifiedPartitionResult {
  /** Assigned record IDs keyed by non-holdout `VariantKey`. */
  VariantRecordIDs: Record<string, string[]>;
  /** Assigned record IDs placed into the holdout bucket. */
  HoldoutRecordIDs: string[];
  /** Excess record IDs left unassigned when `Fixed Count` quotas sum below audience size. */
  UnassignedRecordIDs: string[];
  /** Per-stratum allocation counts keyed by stratum key -> bucket key -> record count. */
  StrataBreakdown: Record<string, Record<string, number>>;
}

/** Variant candidate for deterministic hash-based single-subject assignment. */
export interface HashVariantCandidate {
  /** Variant ID. */
  VariantID: string;
  /** Variant key. */
  VariantKey: string;
  /** Non-negative traffic weight. */
  TrafficWeight: number;
}

const UINT53_DIVISOR = 0x20000000000000; // 2^53 — IEEE-754 double mantissa precision for uniform [0, 1) hash mapping
const HOLDOUT_BUCKET_KEY = '__holdout__';
const PERCENTAGE_BASE = 100; // Standard percentage denominator (0..100 -> 0..1)

/**
 * Hashes `(salt, subjectKey)` via SHA-256 into a deterministic floating-point
 * value uniformly distributed in `[0, 1)`.
 */
export function HashSubjectToUnitInterval(salt: string, subjectKey: string): number {
  const digest = createHash('sha256').update(`${salt}:${subjectKey}`, 'utf8').digest();
  // Take top 53 bits from the first 7 bytes (unsigned big-endian) for full double precision.
  const high21 = digest.readUInt32BE(0) >>> 11;
  const low32 = ((digest.readUInt32BE(0) & 0x7ff) * 0x200000) + (digest.readUInt32BE(4) >>> 11);
  const uint53 = high21 * 0x100000000 + low32;
  return uint53 / UINT53_DIVISOR;
}

/**
 * Deterministically selects a variant from weighted candidates using SHA-256 hashing.
 */
export function PickVariantByHash<T extends HashVariantCandidate>(
  salt: string,
  subjectKey: string,
  variants: readonly T[],
): T {
  if (variants.length === 0) {
    throw new Error('Cannot pick a variant from an empty variant list.');
  }
  const totalWeight = variants.reduce((sum, v) => sum + Math.max(0, v.TrafficWeight), 0);
  if (totalWeight <= 0) {
    const idx = Math.floor(HashSubjectToUnitInterval(salt, subjectKey) * variants.length);
    return variants[Math.min(idx, variants.length - 1)];
  }
  const threshold = HashSubjectToUnitInterval(salt, subjectKey) * totalWeight;
  let cumulative = 0;
  for (const variant of variants) {
    const weight = Math.max(0, variant.TrafficWeight);
    cumulative += weight;
    if (threshold < cumulative) {
      return variant;
    }
  }
  return variants[variants.length - 1];
}

function normalizeStratumValue(value: StratumFieldValue): string {
  if (value === null || value === undefined) {
    return '__null__';
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'string') {
    return value.trim().toLowerCase();
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/**
 * Builds the canonical stratum key for a record from `stratifyByFields`.
 */
export function BuildStratumKey(
  strataValues: Record<string, StratumFieldValue> | undefined,
  stratifyByFields: readonly string[],
): string {
  if (stratifyByFields.length === 0) {
    return '*';
  }
  return stratifyByFields
    .map((field) => `${field}=${normalizeStratumValue(strataValues?.[field])}`)
    .join('|');
}

function deterministicRecordOrderKey(hashSalt: string, stratumKey: string, recordId: string): string {
  return createHash('sha256')
    .update(`${hashSalt}:${stratumKey}:${recordId}`, 'utf8')
    .digest('hex');
}

interface AllocationBucket {
  BucketKey: string;
  IsHoldout: boolean;
  Share: number;
  RemainingQuota: number | null;
}

function buildAllocationBuckets(params: StratifiedPartitionParams): AllocationBucket[] {
  const nonHoldoutVariants = params.Variants.filter((v) => !v.IsHoldout);
  const explicitHoldout = params.Variants.find((v) => v.IsHoldout);

  if (params.AllocationMode === 'Fixed Count') {
    return buildFixedCountBuckets(nonHoldoutVariants, explicitHoldout, params.HoldoutCount);
  }
  return buildPercentageBuckets(nonHoldoutVariants, explicitHoldout, params.HoldoutPct ?? 0);
}

function buildPercentageBuckets(
  nonHoldoutVariants: readonly PartitionVariantSpec[],
  explicitHoldout: PartitionVariantSpec | undefined,
  holdoutPctInput: number,
): AllocationBucket[] {
  const clampedHoldoutPct = Math.max(0, Math.min(PERCENTAGE_BASE, holdoutPctInput));
  const holdoutShare = clampedHoldoutPct > 0
    ? clampedHoldoutPct / PERCENTAGE_BASE
    : explicitHoldout && explicitHoldout.TrafficWeight > 0
      ? Math.min(1, explicitHoldout.TrafficWeight / PERCENTAGE_BASE)
      : 0;
  const activeShareBudget = Math.max(0, 1 - holdoutShare);
  const totalActiveWeight = nonHoldoutVariants.reduce((sum, v) => sum + Math.max(0, v.TrafficWeight), 0);

  const buckets: AllocationBucket[] = [];
  if (holdoutShare > 0) {
    buckets.push({
      BucketKey: explicitHoldout?.VariantKey ?? HOLDOUT_BUCKET_KEY,
      IsHoldout: true,
      Share: holdoutShare,
      RemainingQuota: null,
    });
  }

  for (const variant of nonHoldoutVariants) {
    const share = totalActiveWeight > 0
      ? activeShareBudget * (Math.max(0, variant.TrafficWeight) / totalActiveWeight)
      : nonHoldoutVariants.length > 0
        ? activeShareBudget / nonHoldoutVariants.length
        : 0;
    buckets.push({
      BucketKey: variant.VariantKey,
      IsHoldout: false,
      Share: share,
      RemainingQuota: null,
    });
  }
  return buckets;
}

function buildFixedCountBuckets(
  nonHoldoutVariants: readonly PartitionVariantSpec[],
  explicitHoldout: PartitionVariantSpec | undefined,
  holdoutCountInput: number | null | undefined,
): AllocationBucket[] {
  const holdoutQuota = Math.max(0, Math.floor(holdoutCountInput ?? explicitHoldout?.FixedCount ?? 0));
  const variantQuotas = nonHoldoutVariants.map((v) => ({
    VariantKey: v.VariantKey,
    Quota: Math.max(0, Math.floor(v.FixedCount ?? 0)),
  }));
  const totalQuota = holdoutQuota + variantQuotas.reduce((sum, v) => sum + v.Quota, 0);

  const buckets: AllocationBucket[] = [];
  if (holdoutQuota > 0) {
    buckets.push({
      BucketKey: explicitHoldout?.VariantKey ?? HOLDOUT_BUCKET_KEY,
      IsHoldout: true,
      Share: totalQuota > 0 ? holdoutQuota / totalQuota : 0,
      RemainingQuota: holdoutQuota,
    });
  }
  for (const item of variantQuotas) {
    buckets.push({
      BucketKey: item.VariantKey,
      IsHoldout: false,
      Share: totalQuota > 0 ? item.Quota / totalQuota : 0,
      RemainingQuota: item.Quota,
    });
  }
  return buckets;
}

function groupAndSortStrata(
  records: readonly StratifiableAudienceRecord[],
  stratifyByFields: readonly string[],
  hashSalt: string,
): Array<{ StratumKey: string; RecordIDs: string[] }> {
  const seenIds = new Set<string>();
  const strataMap = new Map<string, Array<{ RecordID: string; SortHash: string }>>();

  for (const record of records) {
    if (seenIds.has(record.RecordID)) {
      continue;
    }
    seenIds.add(record.RecordID);
    const stratumKey = BuildStratumKey(record.StrataValues, stratifyByFields);
    const list = strataMap.get(stratumKey) ?? [];
    list.push({
      RecordID: record.RecordID,
      SortHash: deterministicRecordOrderKey(hashSalt, stratumKey, record.RecordID),
    });
    strataMap.set(stratumKey, list);
  }

  return Array.from(strataMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([stratumKey, entries]) => ({
      StratumKey: stratumKey,
      RecordIDs: entries
        .sort((a, b) => a.SortHash.localeCompare(b.SortHash) || a.RecordID.localeCompare(b.RecordID))
        .map((e) => e.RecordID),
    }));
}

/**
 * Partitions an audience record set deterministically across variants and holdout.
 *
 * Uses running cumulative deficit allocation across deterministically permuted strata
 * so both per-stratum balance and global variant/holdout proportions stay within +/-1
 * record of target weights, regardless of input record ordering.
 */
export function PartitionAudienceRecords(params: StratifiedPartitionParams): StratifiedPartitionResult {
  const effectiveStratifyFields = params.PartitionStrategy === 'Stratified'
    ? (params.StratifyByFields ?? [])
    : [];
  const buckets = buildAllocationBuckets(params);
  const variantRecordIds: Record<string, string[]> = {};
  for (const variant of params.Variants) {
    if (!variant.IsHoldout) {
      variantRecordIds[variant.VariantKey] = [];
    }
  }
  const holdoutRecordIds: string[] = [];
  const unassignedRecordIds: string[] = [];
  const strataBreakdown: Record<string, Record<string, number>> = {};

  if (buckets.length === 0 || params.Records.length === 0) {
    return {
      VariantRecordIDs: variantRecordIds,
      HoldoutRecordIDs: holdoutRecordIds,
      UnassignedRecordIDs: params.Records.map((r) => r.RecordID),
      StrataBreakdown: strataBreakdown,
    };
  }

  const strata = groupAndSortStrata(params.Records, effectiveStratifyFields, params.HashSalt);
  const runningDeficit = new Map<string, number>();
  for (const bucket of buckets) {
    runningDeficit.set(bucket.BucketKey, 0);
  }

  for (const stratum of strata) {
    const stratumCounts: Record<string, number> = {};
    strataBreakdown[stratum.StratumKey] = stratumCounts;

    for (const recordId of stratum.RecordIDs) {
      const eligible = buckets.filter((b) => b.Share > 0 && (b.RemainingQuota === null || b.RemainingQuota > 0));
      if (eligible.length === 0) {
        unassignedRecordIds.push(recordId);
        continue;
      }

      const eligibleShareSum = eligible.reduce((sum, b) => sum + b.Share, 0);
      let bestBucket = eligible[0];
      let bestScore = Number.NEGATIVE_INFINITY;

      for (const bucket of eligible) {
        const normalizedShare = eligibleShareSum > 0 ? bucket.Share / eligibleShareSum : 1 / eligible.length;
        const nextDeficit = (runningDeficit.get(bucket.BucketKey) ?? 0) + normalizedShare;
        runningDeficit.set(bucket.BucketKey, nextDeficit);
        if (nextDeficit > bestScore) {
          bestScore = nextDeficit;
          bestBucket = bucket;
        }
      }

      runningDeficit.set(bestBucket.BucketKey, (runningDeficit.get(bestBucket.BucketKey) ?? 0) - 1);
      if (bestBucket.RemainingQuota !== null) {
        bestBucket.RemainingQuota -= 1;
      }

      if (bestBucket.IsHoldout) {
        holdoutRecordIds.push(recordId);
      } else {
        const target = variantRecordIds[bestBucket.BucketKey] ?? [];
        target.push(recordId);
        variantRecordIds[bestBucket.BucketKey] = target;
      }
      stratumCounts[bestBucket.BucketKey] = (stratumCounts[bestBucket.BucketKey] ?? 0) + 1;
    }
  }

  return {
    VariantRecordIDs: variantRecordIds,
    HoldoutRecordIDs: holdoutRecordIds,
    UnassignedRecordIDs: unassignedRecordIds,
    StrataBreakdown: strataBreakdown,
  };
}
