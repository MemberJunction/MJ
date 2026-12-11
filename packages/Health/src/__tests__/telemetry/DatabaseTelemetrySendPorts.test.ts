import { afterEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { DatabaseTelemetrySendPorts, RunTelemetrySendJob } from '../../telemetry/DatabaseTelemetrySendPorts';
import { TELEMETRY_ENDPOINT_ENV } from '../../telemetry/TelemetryEndpoint';
import { FakeTelemetryDB } from './fake-telemetry-db';

const SYSTEM = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;
const CONFIG = 'MJ: Telemetry Configs';

function seededDB(): FakeTelemetryDB {
    const db = new FakeTelemetryDB();
    db.Seed(CONFIG, [{
        ID: 'C1', InstallID: '3F2504E0-4F89-11D3-9A0C-0305E82C3301', ConsentTier: 'HealthAndAggregatedUsage',
        EndpointURL: 'https://telemetry.memberjunction.org/v1/package', BatchCadenceMinutes: 60, KeyRegisteredAt: null, ConsentChangedAt: null,
    }]);
    return db;
}

describe('DatabaseTelemetrySendPorts endpoint', () => {
    afterEach(() => { delete process.env[TELEMETRY_ENDPOINT_ENV]; });

    it('builds no sink for an endpoint override that is not https', async () => {
        process.env[TELEMETRY_ENDPOINT_ENV] = 'http://receiver.example.test/v1/package';
        const ports = new DatabaseTelemetrySendPorts(SYSTEM, seededDB().Provider);
        await ports.GetConsent();
        expect(() => ports.Sink).toThrow(/https/);
    });
});

describe('RunTelemetrySendJob', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reads and writes as the system user, not the user the scheduler runs jobs as', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM);
        const db = seededDB();
        db.Seed(CONFIG, [{ ...db.Table(CONFIG)[0], ConsentTier: 'Off' }]);
        expect(await RunTelemetrySendJob(db.Provider, new Date('2026-12-11T10:23:00.000Z'))).toMatchObject({ Skipped: true });
        expect(db.RunViews.length).toBeGreaterThan(0);
        expect(new Set(db.RunViews.map((r) => r.UserID))).toEqual(new Set([SYSTEM.ID]));
    });

    it('sends nothing when this server has no system user', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(null);
        const db = seededDB();
        await expect(RunTelemetrySendJob(db.Provider, new Date('2026-12-11T10:23:00.000Z'))).rejects.toThrow(/system user/);
        expect(db.RunViews).toEqual([]);
    });
});
