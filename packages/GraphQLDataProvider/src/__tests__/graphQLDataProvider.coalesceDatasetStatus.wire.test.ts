import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('graphql-request', async () => {
    const wire = await import('./support/graphQLWire');
    return { gql: wire.FakeGql, GraphQLClient: wire.FakeGraphQLClient };
});

import { FakeGraphQLResponseError, GraphQLWire } from './support/graphQLWire';
import {
    BuildTestConfig,
    BuildTestUser,
    CreateWireTestProvider,
    ResetGraphQLProviderSingleton,
    WireTestGraphQLProvider,
} from './support/wireTestHarness';

function statusRow(name: string) {
    return { DatasetID: `id-${name}`, DatasetName: name, Success: true, Status: 'OK', LatestUpdateDate: null, EntityUpdateDates: null };
}

function deferred<T>() {
    let resolve!: (result: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((onSuccess, onError) => {
        resolve = onSuccess;
        reject = onError;
    });
    return { promise, resolve, reject };
}

describe('GraphQLDataProvider dataset-status coalescing', () => {
    let provider: WireTestGraphQLProvider;

    beforeEach(() => {
        GraphQLWire.Reset();
        provider = CreateWireTestProvider();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        expect(GraphQLWire.PendingResponderCount).toBe(0);
        ResetGraphQLProviderSingleton();
    });

    it('routes 20 interleaved same-name checks on A and one on B to their own providers', async () => {
        const other = CreateWireTestProvider(undefined, 'session-B');
        expect(other).not.toBe(provider);
        const status = (id: string) => {
            const row = { ...statusRow('Example'), DatasetID: id };
            return { GetMultipleDatasetStatusByName: [row], GetDatasetStatusByName: row };
        };
        const a = vi.spyOn(provider, 'ExecuteGQL').mockResolvedValue(status('A'));
        const b = vi.spyOn(other, 'ExecuteGQL').mockResolvedValue(status('B'));
        vi.useFakeTimers();
        const pending = Promise.all([
            provider.GetDatasetStatusByName('Example'),
            other.GetDatasetStatusByName('Example'),
            ...Array.from({ length: 19 }, () => provider.GetDatasetStatusByName('Example')),
        ]);
        await vi.runOnlyPendingTimersAsync();
        const results = await pending;
        expect(results.map(result => result.DatasetID)).toEqual(['A', 'B', ...Array<string>(19).fill('A')]);
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(1);
        expect(a.mock.calls[0][1]).toEqual({ DatasetName: 'Example' });
        expect(b.mock.calls[0][1]).toEqual({ DatasetName: 'Example' });
    });

    it('batches concurrent checks into one query and routes each result by dataset name', async () => {
        GraphQLWire.EnqueueResponse({ GetMultipleDatasetStatusByName: [statusRow('Beta'), statusRow('Alpha')] });

        const [alpha, beta, missing] = await Promise.all([
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Beta'),
            provider.GetDatasetStatusByName('Gamma'),
        ]);

        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastRequest.document).toContain('GetMultipleDatasetStatusByName');
        expect(alpha.DatasetID).toBe('id-Alpha');
        expect(beta.DatasetID).toBe('id-Beta');
        expect(missing).toMatchObject({ DatasetName: 'Gamma', Success: false, Status: 'Not found in batch response' });
    });

    it('uses exact names and the first returned match, with independent timestamps, arrays and misses', async () => {
        const timestamp = '2026-11-30T00:00:00Z';
        const row = {
            ...statusRow('Alpha'),
            LatestUpdateDate: timestamp,
            EntityUpdateDates: JSON.stringify([{ EntityName: 'Example', EntityID: 'id', UpdateDate: timestamp, RowCount: 1 }]),
        };
        GraphQLWire.EnqueueResponse({
            GetMultipleDatasetStatusByName: [statusRow('alpha'), row, { ...row, DatasetID: 'ignore-me' }],
        });
        const [first, missing, lower, second, anotherMissing] = await Promise.all(
            ['Alpha', 'Missing', 'alpha', 'Alpha', 'Missing'].map(name => provider.GetDatasetStatusByName(name))
        );
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(GraphQLWire.LastRequest.variables).toEqual({ DatasetNames: ['Alpha', 'Missing', 'alpha'] });
        expect(first.DatasetID).toBe('id-Alpha');
        expect(lower.DatasetID).toBe('id-alpha');
        first.LatestUpdateDate.setTime(0);
        first.EntityUpdateDates[0].RowCount = 2;
        first.EntityUpdateDates.pop();
        expect(second.LatestUpdateDate).toEqual(new Date(timestamp));
        expect(second.EntityUpdateDates).toMatchObject([{ RowCount: 1 }]);
        missing.Status = 'changed';
        expect(anotherMissing).toMatchObject({ Success: false, Status: 'Not found in batch response' });
    });

    it('keeps the metadata fast path local and never merges filtered calls', async () => {
        vi.useFakeTimers();
        const other = CreateWireTestProvider(undefined, 'session-B');
        const filters = [{ ItemCode: 'Test', Filter: 'Active = 1' }];
        const queued = provider.GetDatasetStatusByName('Example');
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('MJ_Metadata') });
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('Example') });
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('Example') });
        const direct = other.GetDatasetStatusByName('MJ_Metadata');
        const filtered = provider.GetDatasetStatusByName('Example', filters);
        expect(GraphQLWire.Requests).toMatchObject([
            { clientIndex: 1, variables: { DatasetName: 'MJ_Metadata' } },
            { clientIndex: 0, variables: { DatasetName: 'Example', ItemFilters: filters } },
        ]);
        await vi.runOnlyPendingTimersAsync();
        await Promise.all([queued, direct, filtered]);
        expect(GraphQLWire.Requests).toHaveLength(3);
        expect(GraphQLWire.LastRequest.variables).toEqual({ DatasetName: 'Example' });
    });

    it.each([
        { token: 'new-login' },
        { userAPIKey: 'different-user' },
        { mjAPIKey: 'different-system-key' },
        { url: 'http://localhost:5000/graphql' },
    ])('cancels before dispatch on Connect with %o and starts a clean window', async overrides => {
        vi.useFakeTimers();
        // Install the timezone header first so only the connection change can cancel these checks.
        await provider.Connect(provider.ConfigData);
        const old = Promise.allSettled([
            provider.GetDatasetStatusByName('Example'),
            provider.GetDatasetStatusByName('Example'),
        ]);
        await provider.Connect(BuildTestConfig(overrides));
        expect(await old).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
        expect(vi.getTimerCount()).toBe(0);
        expect(GraphQLWire.Requests).toHaveLength(0);
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('Example') });
        const fresh = provider.GetDatasetStatusByName('Example');
        await vi.runOnlyPendingTimersAsync();
        expect(await fresh).toMatchObject({ DatasetID: 'id-Example' });
        expect(GraphQLWire.Requests).toMatchObject([{ clientIndex: 1 }]);
    });

    it('detects in-place user, credential and organization changes without sending stale checks', async () => {
        vi.useFakeTimers();
        const user = vi.spyOn(provider, 'CurrentUser', 'get');
        const call = () => expect(provider.GetDatasetStatusByName('Example')).rejects.toThrow('provider context changed');
        const beforeUser = call();
        user.mockReturnValue(BuildTestUser(provider));
        await vi.runOnlyPendingTimersAsync();
        await beforeUser;
        const beforeToken = call();
        provider.ConfigData.Token = 'new-login';
        await vi.runOnlyPendingTimersAsync();
        await beforeToken;
        await provider.Connect(provider.ConfigData);
        const beforeAdd = call();
        provider.SetDynamicHeader('x-organization-id', 'A');
        await beforeAdd;
        const beforeRemoval = call();
        provider.RemoveDynamicHeader('x-organization-id');
        await beforeRemoval;
        expect(GraphQLWire.Requests).toHaveLength(0);
    });

    it('separates diagnostic windows without rejecting queued or in-flight work', async () => {
        vi.useFakeTimers();
        const late = deferred<{ GetDatasetStatusByName: ReturnType<typeof statusRow> }>();
        GraphQLWire.EnqueueResponder(() => late.promise);
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: { ...statusRow('Example'), DatasetID: 'recorded' } });
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: { ...statusRow('Example'), DatasetID: 'after' } });
        const before = provider.GetDatasetStatusByName('Example');
        provider.SetDynamicHeader('x-mj-diagnostic-session', 'capture');
        const during = provider.GetDatasetStatusByName('Example');
        await vi.runOnlyPendingTimersAsync();
        provider.RemoveDynamicHeader('x-mj-diagnostic-session');
        const after = provider.GetDatasetStatusByName('Example');
        late.resolve({ GetDatasetStatusByName: statusRow('Example') });
        await vi.runOnlyPendingTimersAsync();
        expect((await Promise.all([before, during, after])).map(r => r.DatasetID))
            .toEqual(['id-Example', 'recorded', 'after']);
        expect(GraphQLWire.Requests).toHaveLength(3);
    });

    it('rejects pending checks on logout and ignores a late success while the new queue is running', async () => {
        vi.useFakeTimers();
        const late = deferred<{ GetDatasetStatusByName: ReturnType<typeof statusRow> }>();
        GraphQLWire.EnqueueResponder(() => late.promise);
        const old = expect(provider.GetDatasetStatusByName('Example')).rejects.toThrow('provider context changed');
        await vi.runOnlyPendingTimersAsync();
        expect(GraphQLWire.Requests).toHaveLength(1);
        const queued = expect(provider.GetDatasetStatusByName('Example')).rejects.toThrow('provider context changed');
        provider.UnsubscribeFromCacheInvalidation();
        await Promise.all([old, queued]);
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: { ...statusRow('Example'), DatasetID: 'fresh' } });
        const fresh = provider.GetDatasetStatusByName('Example');
        late.resolve({ GetDatasetStatusByName: statusRow('Example') });
        await vi.runOnlyPendingTimersAsync();
        expect((await fresh).DatasetID).toBe('fresh');
        expect(GraphQLWire.Requests).toHaveLength(2);
    });

    it('cancels only outstanding fallback checks on reset and retains a completed sibling result', async () => {
        vi.useFakeTimers();
        const late = deferred<{ GetDatasetStatusByName: ReturnType<typeof statusRow> }>();
        GraphQLWire.EnqueueError(new Error('batch failed'));
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('Complete') });
        GraphQLWire.EnqueueResponder(() => late.promise);
        const results = Promise.allSettled(
            ['Complete', 'Pending', 'Pending'].map(name => provider.GetDatasetStatusByName(name))
        );
        await vi.runOnlyPendingTimersAsync();
        expect(GraphQLWire.Requests).toHaveLength(3);
        provider.ResetCacheSequenceState();
        expect(await results).toMatchObject([
            { status: 'fulfilled', value: { DatasetID: 'id-Complete' } },
            { status: 'rejected' },
            { status: 'rejected' },
        ]);
        late.resolve({ GetDatasetStatusByName: statusRow('Pending') });
        await vi.runAllTimersAsync();
        expect(GraphQLWire.Requests).toHaveLength(3);
    });

    it('applies mirrored organization changes to both providers without cancelling repeated unchanged headers', async () => {
        vi.useFakeTimers();
        const other = CreateWireTestProvider(provider.ConfigData, 'session-B');
        provider.SetDynamicHeader('x-organization-id', 'A');
        const pending = Promise.allSettled([
            provider.GetDatasetStatusByName('Alpha'),
            other.GetDatasetStatusByName('Alpha'),
        ]);
        provider.SetDynamicHeader('x-organization-id', 'A');
        expect(vi.getTimerCount()).toBe(2);
        provider.SetDynamicHeader('x-organization-id', 'B');
        expect(await pending).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
        expect(vi.getTimerCount()).toBe(0);
        expect(GraphQLWire.Requests).toHaveLength(0);
    });

    it.each(['batch failure', 'JWT_EXPIRED'])('prevents stale fallback and token retries on late %s', async failure => {
        vi.useFakeTimers();
        const late = deferred<never>();
        GraphQLWire.EnqueueResponder(() => late.promise);
        const refresh = vi.spyOn(provider, 'RefreshToken');
        const old = Promise.allSettled([
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Beta'),
        ]);
        await vi.runOnlyPendingTimersAsync();
        expect(GraphQLWire.LastRequest.variables).toEqual({ DatasetNames: ['Alpha', 'Beta'] });
        await provider.Connect(BuildTestConfig({ token: 'new-login' }));
        expect(await old).toMatchObject([{ status: 'rejected' }, { status: 'rejected' }]);
        late.reject(new FakeGraphQLResponseError(failure, failure));
        await vi.runAllTimersAsync();
        expect(refresh).not.toHaveBeenCalled();
        expect(GraphQLWire.Requests).toHaveLength(1);
    });

    it('still refreshes expired credentials and retries once within the same scope', async () => {
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('expired', 'JWT_EXPIRED'));
        GraphQLWire.EnqueueResponse({ GetDatasetStatusByName: statusRow('Example') });
        const result = await provider.GetDatasetStatusByName('Example');
        expect(result.DatasetID).toBe('id-Example');
        expect(GraphQLWire.Requests).toMatchObject([{ clientIndex: 0 }, { clientIndex: 1 }]);
    });

    it('does not replace new credentials or replay a status check when the old login finishes refreshing', async () => {
        vi.useFakeTimers();
        const token = deferred<string>();
        const refresh = vi.fn(() => token.promise);
        provider.ConfigData.Data.RefreshTokenFunction = refresh;
        GraphQLWire.EnqueueError(new FakeGraphQLResponseError('expired', 'JWT_EXPIRED'));
        const expired = expect(provider.GetDatasetStatusByName('Example')).rejects.toThrow('provider context changed');
        await vi.runOnlyPendingTimersAsync();
        expect(refresh).toHaveBeenCalledTimes(1);
        const notify = vi.fn();
        await provider.Connect(BuildTestConfig({ token: 'new-login', onAuthenticationError: notify }));
        await expired;
        token.resolve('old-login-refreshed');
        await vi.runAllTimersAsync();
        expect(provider.ConfigData.Token).toBe('new-login');
        expect(GraphQLWire.LastClient.Headers.authorization).toBe('Bearer new-login');
        expect(GraphQLWire.Requests).toHaveLength(1);
        expect(notify).not.toHaveBeenCalled();
    });

    it('falls back to one call per dataset when the batch fails, so each caller gets its own outcome', async () => {
        GraphQLWire.EnqueueError(new Error('batch failed'));
        const single = (_document: string, variables: Record<string, unknown> | null | undefined): unknown => {
            const name = variables?.['DatasetName'] as string;
            if (name === 'Broken') {
                throw new Error('broken dataset');
            }
            return { GetDatasetStatusByName: statusRow(name) };
        };
        GraphQLWire.EnqueueResponder(single);
        GraphQLWire.EnqueueResponder(single);

        const [ok, broken, okAgain, brokenAgain] = await Promise.allSettled([
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Broken'),
            provider.GetDatasetStatusByName('Alpha'),
            provider.GetDatasetStatusByName('Broken'),
        ]);

        expect(GraphQLWire.Requests).toHaveLength(3);
        expect(ok.status).toBe('fulfilled');
        expect((ok as PromiseFulfilledResult<{ DatasetID: string }>).value.DatasetID).toBe('id-Alpha');
        expect(broken.status).toBe('rejected');
        expect(okAgain).toMatchObject({ status: 'fulfilled', value: { DatasetID: 'id-Alpha' } });
        expect(brokenAgain.status).toBe('rejected');
    });
});
