import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import type { TelemetryCollectionRequest } from '@memberjunction/health';
import { IntegrationEngineBase } from '@memberjunction/integration-engine-base';
import { ConnectorRunsTelemetryProvider } from '../telemetry/ConnectorRunsTelemetryProvider';

const USER = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;

/** A provider that records each RunView call and returns no rows. */
function recordingProvider(calls: RunViewParams[]): IMetadataProvider {
    const fake = {
        RunView: async (params: RunViewParams) => {
            calls.push(params);
            return { Success: true, Results: [] };
        },
        RunViews: async (params: RunViewParams[]) => params.map((p) => { calls.push(p); return { Success: true, Results: [] }; }),
    };
    return fake as unknown as IMetadataProvider;
}

describe('ConnectorRunsTelemetryProvider window', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reads runs through the given provider, from the window start inclusive to the window end exclusive', async () => {
        vi.spyOn(IntegrationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        const calls: RunViewParams[] = [];
        const from = new Date('2026-12-11T09:00:00.000Z');
        const to = new Date('2026-12-11T10:00:00.000Z');
        const request = { From: from, ToExclusive: to, ContextUser: USER, Provider: recordingProvider(calls) } as TelemetryCollectionRequest;

        await new ConnectorRunsTelemetryProvider().CollectRows(request);

        expect(calls).toHaveLength(1);
        expect(calls[0].ExtraFilter).toContain(`EndedAt >= '${from.toISOString()}'`);
        expect(calls[0].ExtraFilter).toContain(`EndedAt < '${to.toISOString()}'`);
    });
});
