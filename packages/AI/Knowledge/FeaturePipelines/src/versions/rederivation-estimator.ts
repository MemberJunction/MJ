/**
 * @fileoverview The cost estimate of a Feature Pipeline's re-derivation after a version change.
 *
 * After a template, prompt, model, parameter or spec change the pipeline computes under a new version, and every open
 * value written under another version is stale. Before its first prompt call a run estimates what re-deriving them
 * costs: how many values and records are affected, how many distinct inputs are already in the Dedup Cache under the
 * new pin (no call), how many calls remain, and their projected cost at the mean `Cost` of the pipeline prompt's newest
 * {@link RederivationEstimator.COST_SAMPLE_SIZE} priced `MJ: AI Prompt Runs`. Every read runs on the caller's provider as
 * the caller. The estimate is stored once, in the run's own `MJ: Process Runs.ResultSummary`.
 * @module @memberjunction/feature-pipelines
 */
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJAIPromptRunEntity, MJFeatureValueCacheEntity, MJFeatureValueEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { RecordIDs } from '@memberjunction/record-set-processor-base';

/** The version a pipeline now computes under, with the Dedup Cache key parts of its pin (what a cache hit must match). */
export interface RederivationChange {
    /** The pipeline version the run writes under; open values of any other version are stale. */
    ToVersion: number;
    PromptID: string;
    PromptVersionHash: string;
    ConstraintHash: string;
    AIModelID: string | null;
    ParametersHash: string | null;
}

/** What re-deriving a pipeline's stale values is projected to cost (stored as JSON in the run's `ResultSummary`). */
export interface RederivationEstimate {
    /** Open Pipeline Champion values under another version (one per record and feature). */
    affectedValues: number;  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
    /** Records holding at least one such value: the units one call re-derives. */
    affectedRecords: number;  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
    /** Distinct inputs whose answer under the new pin is already in the Dedup Cache. */
    expectedCacheHits: number;  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
    /** Prompt calls the re-derivation needs: one per distinct input not in the cache. */
    projectedCalls: number;  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
    /** `projectedCalls` × `basis.meanCostPerCall`. */
    projectedUsd: number;  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
    /** The prompt runs the mean cost was taken over. */
    basis: { meanCostPerCall: number; sampleSize: number };  // case-violation-ok-legacy-back-compat: stored ResultSummary JSON key
}

/** A stale value's columns as a read returns them: its record and the fields the caller asked for. */
export type StaleFeatureValueRow<K extends keyof MJFeatureValueEntity> = Pick<MJFeatureValueEntity, 'RecordID' | K>;

/** One stale value's identity, as the estimate reads it. */
type StaleValueRow = StaleFeatureValueRow<'InputHash'>;

/** Estimates the cost of re-deriving a pipeline's stale values. */
export class RederivationEstimator {
    /** How many of the prompt's newest priced runs the mean cost is taken over (a recent sample that tracks price changes). */
    public static readonly COST_SAMPLE_SIZE = 200;
    /** How many input hashes one Dedup Cache read names (an `IN` list kept well under SQL Server's parameter ceiling). */
    public static readonly CACHE_READ_CHUNK = 500;

    /**
     * The estimate for re-deriving `recordProcessId`'s stale values under `change`.
     * @throws Error when a read fails (a failed read is not an empty one)
     */
    public static async Estimate(recordProcessId: string, change: RederivationChange, provider: IMetadataProvider, contextUser: UserInfo): Promise<RederivationEstimate> {
        const stale = await RederivationEstimator.readStaleValues(recordProcessId, change.ToVersion, provider, contextUser);
        const records = new Set(stale.map((v) => RecordIDs.Key(v.RecordID)));
        const inputs = RederivationEstimator.distinctInputs(stale);
        const hits = inputs.Hashes.length === 0 ? 0 : await RederivationEstimator.countCacheHits(recordProcessId, change, inputs.Hashes, provider, contextUser);
        const basis = stale.length === 0 ? { meanCostPerCall: 0, sampleSize: 0 } : await RederivationEstimator.meanCost(change.PromptID, provider, contextUser);
        const projectedCalls = inputs.Hashes.length - hits + inputs.Unhashed;
        return {
            affectedValues: stale.length,
            affectedRecords: records.size,
            expectedCacheHits: hits,
            projectedCalls,
            projectedUsd: projectedCalls * basis.meanCostPerCall,
            basis,
        };
    }

    /**
     * The stale values of a Record Process: its open Pipeline Champion values written under another version than
     * `currentVersion`, of records that hold no open value of `currentVersion`. A write under the current version never
     * closes the record's old-version rows (they are another identity), so a record already re-derived is recognised by
     * its current-version row, never by its old rows being gone. Records are matched by {@link RecordIDs.Key}. Every
     * stale value is returned (a record with several features returns several rows), in `orderBy` order when given.
     * @throws Error when a read fails (a failed read is not an empty one)
     */
    public static async ReadStaleValues<K extends keyof MJFeatureValueEntity>(
        recordProcessId: string, currentVersion: number, fields: readonly K[], provider: IMetadataProvider, contextUser: UserInfo, orderBy?: string,
    ): Promise<StaleFeatureValueRow<K>[]> {
        const open = `RecordProcessID='${EscapeSQLString(recordProcessId)}' AND EffectiveTo IS NULL AND Source='Pipeline' AND Role='Champion'`;
        const version = Math.trunc(currentVersion);
        const [old, current] = await RunView.FromMetadataProvider(provider).RunViews<StaleFeatureValueRow<K>>([
            { EntityName: 'MJ: Feature Values', ExtraFilter: `${open} AND (PipelineVersion IS NULL OR PipelineVersion<>${version})`,
                Fields: ['RecordID', ...fields], OrderBy: orderBy, ResultType: 'simple', IgnoreMaxRows: true, BypassCache: true },
            { EntityName: 'MJ: Feature Values', ExtraFilter: `${open} AND PipelineVersion=${version}`,
                Fields: ['RecordID'], ResultType: 'simple', IgnoreMaxRows: true, BypassCache: true },
        ], contextUser);
        for (const r of [old, current]) {
            if (!r?.Success) throw new Error(`RederivationEstimator: reading the stale Feature Values of Record Process '${recordProcessId}' failed: ${r?.ErrorMessage || 'unknown error'}`);
        }
        const rederived = new Set<string>((current.Results || []).map((row) => RecordIDs.Key(row.RecordID)));
        return (old.Results || []).filter((row) => !rederived.has(RecordIDs.Key(row.RecordID)));
    }

    /** The stale values the estimate counts: each one's record and input hash. */
    private static async readStaleValues(recordProcessId: string, toVersion: number, provider: IMetadataProvider, contextUser: UserInfo): Promise<StaleValueRow[]> {
        return RederivationEstimator.ReadStaleValues(recordProcessId, toVersion, ['InputHash'], provider, contextUser);
    }

    /** The distinct input hashes of the stale records (one per record), and the records that carry none (each its own call). */
    private static distinctInputs(stale: readonly StaleValueRow[]): { Hashes: string[]; Unhashed: number } {
        const hashByRecord = new Map<string, string | null>();
        for (const v of stale) {
            const record = RecordIDs.Key(v.RecordID);
            if (!hashByRecord.get(record)) hashByRecord.set(record, v.InputHash || null);
        }
        const hashes = new Set<string>();
        let unhashed = 0;
        for (const hash of hashByRecord.values()) {
            if (hash) hashes.add(hash);
            else unhashed++;
        }
        return { Hashes: [...hashes], Unhashed: unhashed };
    }

    /** How many of `hashes` the Dedup Cache already answers under the new pin (unexpired, this pipeline's or unscoped). */
    private static async countCacheHits(recordProcessId: string, change: RederivationChange, hashes: readonly string[], provider: IMetadataProvider, contextUser: UserInfo): Promise<number> {
        const hit = new Set<string>();
        const pin = [
            `PromptID='${EscapeSQLString(change.PromptID)}'`, `PromptVersionHash='${EscapeSQLString(change.PromptVersionHash)}'`, `ConstraintHash='${EscapeSQLString(change.ConstraintHash)}'`,
            change.AIModelID ? `AIModelID='${EscapeSQLString(change.AIModelID)}'` : 'AIModelID IS NULL',
            change.ParametersHash ? `ParametersHash='${EscapeSQLString(change.ParametersHash)}'` : 'ParametersHash IS NULL',
            `(RecordProcessID='${EscapeSQLString(recordProcessId)}' OR RecordProcessID IS NULL)`, '(ExpiresAt IS NULL OR ExpiresAt > GETUTCDATE())',
        ].join(' AND ');
        for (let i = 0; i < hashes.length; i += RederivationEstimator.CACHE_READ_CHUNK) {
            const chunk = hashes.slice(i, i + RederivationEstimator.CACHE_READ_CHUNK).map((h) => `'${EscapeSQLString(h)}'`).join(', ');
            const rows = await RederivationEstimator.read<Pick<MJFeatureValueCacheEntity, 'KeyHash'>>(provider, contextUser, {
                EntityName: 'MJ: Feature Value Caches', ExtraFilter: `${pin} AND KeyHash IN (${chunk})`, Fields: ['KeyHash'],
            });
            for (const r of rows) hit.add(r.KeyHash);
        }
        return hashes.filter((h) => hit.has(h)).length;
    }

    /** The mean `Cost` of the prompt's newest priced runs (0 over 0 runs). */
    private static async meanCost(promptId: string, provider: IMetadataProvider, contextUser: UserInfo): Promise<{ meanCostPerCall: number; sampleSize: number }> {
        const runs = await RederivationEstimator.read<Pick<MJAIPromptRunEntity, 'Cost'>>(provider, contextUser, {
            EntityName: 'MJ: AI Prompt Runs', ExtraFilter: `PromptID='${EscapeSQLString(promptId)}' AND Cost IS NOT NULL`,
            Fields: ['Cost'], OrderBy: 'RunAt DESC', MaxRows: RederivationEstimator.COST_SAMPLE_SIZE,
        });
        const costs = runs.map((r) => Number(r.Cost)).filter((c) => Number.isFinite(c));
        const total = costs.reduce((sum, c) => sum + c, 0);
        return { meanCostPerCall: costs.length === 0 ? 0 : total / costs.length, sampleSize: costs.length };
    }

    /** One read as the caller, past the RunView cache; a failed read throws. */
    private static async read<T>(provider: IMetadataProvider, contextUser: UserInfo, params: { EntityName: string; ExtraFilter: string; Fields: string[]; OrderBy?: string; MaxRows?: number }): Promise<T[]> {
        const r = await RunView.FromMetadataProvider(provider).RunView<T>({
            ...params, ResultType: 'simple', BypassCache: true, ...(params.MaxRows === undefined ? { IgnoreMaxRows: true } : {}),
        }, contextUser);
        if (!r.Success) throw new Error(`RederivationEstimator: reading ${params.EntityName} failed: ${r.ErrorMessage || 'unknown error'}`);
        return r.Results || [];
    }
}
