import { describe, expect, it } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
import { ShareLayerPackager } from '../../telemetry/ShareLayerPackager';
import { BaseTelemetryPayloadProvider, type TelemetryCollectionRequest, type TelemetryRow } from '../../telemetry/BaseTelemetryPayloadProvider';

const EMPTY_SOURCE = { GetHealthBuckets: () => [], GetCountBuckets: () => [] };
const USER = { ID: 'U1' } as UserInfo;
const HOUR = new Date('2026-12-11T10:00:00.000Z');

@RegisterClass(BaseTelemetryPayloadProvider, 'TestSection')
class TestProvider extends BaseTelemetryPayloadProvider {
    public readonly SectionKey = 'TestSection';
    public readonly SchemaVersion = 1;
    public readonly RequiredConsentTier = 'HealthAndAggregatedUsage' as const;
    public readonly Tables = { Runs: { Count: { kind: 'count' } } } as const;
    public static LastRequest: TelemetryCollectionRequest | null = null;
    public async CollectRows(request: TelemetryCollectionRequest): Promise<Record<string, TelemetryRow[]>> {
        TestProvider.LastRequest = request;
        return { Runs: [{ Count: 3 }, { Count: -1 }] };
    }
}

describe('ShareLayerPackager sections', () => {
    it('adds a provider section at a tier that allows it and drops invalid rows', async () => {
        const pkg = await ShareLayerPackager.Instance.BuildPackageWithSectionsAsync(
            'HealthAndAggregatedUsage',
            { ToExclusive: HOUR, FromExclusiveBySection: { TestSection: new Date('2026-12-11T09:00:00.000Z') }, ContextUser: USER },
            EMPTY_SOURCE,
        );
        expect(pkg.Payload.Sections?.TestSection).toEqual({
            SchemaVersion: 1,
            WindowEndIso: '2026-12-11T10:00:00.000Z',
            Tables: { Runs: [{ Count: 3 }] },
            DroppedRowCount: 1,
        });
        expect(TestProvider.LastRequest?.FromExclusive?.toISOString()).toBe('2026-12-11T09:00:00.000Z');
        expect(JSON.parse(pkg.PayloadJson).Sections.TestSection.Tables.Runs).toEqual([{ Count: 3 }]);
    });

    it('leaves the section out at a lower tier', async () => {
        const pkg = await ShareLayerPackager.Instance.BuildPackageWithSectionsAsync(
            'HealthOnly', { ToExclusive: HOUR, FromExclusiveBySection: {}, ContextUser: USER }, EMPTY_SOURCE,
        );
        expect(pkg.Payload.Sections?.TestSection).toBeUndefined();
    });

    it('refuses tier Off', async () => {
        await expect(ShareLayerPackager.Instance.BuildPackageWithSectionsAsync(
            'Off', { ToExclusive: HOUR, FromExclusiveBySection: {}, ContextUser: USER }, EMPTY_SOURCE,
        )).rejects.toThrow(/Off/);
    });

    it('finds registered providers', () => {
        expect(ShareLayerPackager.Instance.GetPayloadProviders().map(p => p.SectionKey)).toContain('TestSection');
    });
});
