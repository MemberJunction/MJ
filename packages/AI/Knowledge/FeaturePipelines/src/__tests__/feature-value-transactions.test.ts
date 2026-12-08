/**
 * PR 5 code review F-029 (D5-28, D5-40, D5-41): the open-row locks and the re-derivation lease hold only inside a
 * transaction, so a provider that cannot open one is refused before anything runs — never run with its locks voided
 * (PR 4's `ProviderTransactions` rule). The provider below can run saved queries and views but has no
 * `BeginEntityTransaction`.
 */
import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { FeatureValueCacheService, type RecordFeatureValuesParams } from '../cache/FeatureValueCacheService';
import { FeatureValueTransactionUnsupportedError } from '../cache/feature-value-locks';
import { RederivationLease } from '../versions/rederivation-lease';

const runQuery = vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', QueryID: '', QueryName: '' }));
const runView = vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' }));
/** Runs queries and views, cannot open a transaction. */
const provider = { RunQuery: runQuery, RunView: runView, RunViews: vi.fn(async () => []) } as Partial<IMetadataProvider> as IMetadataProvider;
const user = {} as UserInfo;

function write(): RecordFeatureValuesParams {
    return {
        recordProcessID: 'RP-1', entityID: 'ENT-1', recordID: 'r-1', pipelineVersion: 1, promptVersionHash: 'h', aiModelID: 'M-1',
        parametersHash: 'p', inputHash: 'in-1', source: 'Pipeline', outputs: [{ featureName: 'Level', value: 'Director' }],
        contextUser: user, provider,
    };
}

describe('F-029: a provider that cannot open a transaction is refused', () => {
    it('RecordFeatureValues throws FeatureValueTransactionUnsupportedError and takes no lock', async () => {
        runQuery.mockClear();
        await expect(FeatureValueCacheService.Instance.RecordFeatureValues(write())).rejects.toBeInstanceOf(FeatureValueTransactionUnsupportedError);
        expect(runQuery).not.toHaveBeenCalled();
    });

    it('RederivationLease.Acquire throws FeatureValueTransactionUnsupportedError and takes no lock', async () => {
        runQuery.mockClear();
        await expect(RederivationLease.Acquire('RP-1', 'RUN-1', provider, user)).rejects.toBeInstanceOf(FeatureValueTransactionUnsupportedError);
        expect(runQuery).not.toHaveBeenCalled();
    });
});
