import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { CredentialEngine, CredentialNotFoundError, type ResolvedCredential } from '@memberjunction/credentials';
import type { MJCredentialEntity } from '@memberjunction/core-entities';
import { BaseTelemetryPayloadProvider, type TelemetryRow } from '../../telemetry/BaseTelemetryPayloadProvider';
import { TelemetryConsentStartup } from '../../telemetry/TelemetryConsentStartup';
import { GenerateSigningKeyHex, JobStatusForTier, ReadEnvironmentConsent, TelemetryConsentStore, TELEMETRY_ENV } from '../../telemetry/TelemetryConsentStore';
import { TELEMETRY_ENDPOINT_ENV } from '../../telemetry/TelemetryEndpoint';
import { TIER_LOWERED_ERROR } from '../../telemetry/TelemetrySendRunner';
import { FakeTelemetryDB } from './fake-telemetry-db';

@RegisterClass(BaseTelemetryPayloadProvider, 'StoreUsageSection')
class _StoreUsageSection extends BaseTelemetryPayloadProvider {
    public readonly SectionKey = 'StoreUsageSection';
    public readonly SchemaVersion = 1;
    public readonly RequiredConsentTier = 'HealthAndAggregatedUsage' as const;
    public readonly Tables = { Runs: { RunNumber: { kind: 'count' } } } as const;
    public async CollectRows(): Promise<Record<string, TelemetryRow[]>> {
        return { Runs: [] };
    }
}

@RegisterClass(BaseTelemetryPayloadProvider, 'StoreEventSection')
class _StoreEventSection extends BaseTelemetryPayloadProvider {
    public readonly SectionKey = 'StoreEventSection';
    public readonly SchemaVersion = 1;
    public readonly RequiredConsentTier = 'HealthAndMetadataEvents' as const;
    public readonly Tables = { Runs: { RunNumber: { kind: 'count' } } } as const;
    public async CollectRows(): Promise<Record<string, TelemetryRow[]>> {
        return { Runs: [] };
    }
}

const KEY = 'ab'.repeat(32);
const WATERMARK = 'MJ: Telemetry Watermarks';
const CONSENT_AT = new Date('2026-12-11T10:23:00.000Z');
const OLD_MARK = new Date('2026-01-01T00:00:00.000Z');

/** The stored watermarks by section key. */
function watermarksOf(db: FakeTelemetryDB): Record<string, string> {
    return Object.fromEntries(db.Table(WATERMARK).map((r) => [r.SectionKey as string, (r.LastSentThrough as Date).toISOString()]));
}
const INSTALL = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
const SYSTEM = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;
const CALLER = { ID: 'A0000000-0000-0000-0000-00000000000A' } as UserInfo;
const CONFIG = 'MJ: Telemetry Configs';
const JOB = 'MJ: Scheduled Jobs';
const JOB_ROW = { ID: 'AD2B8341-0F32-422D-BF48-F137FAE85FC1', Status: 'Disabled' };

/** A database with the config row at tier Off and the send job, where only the system user may write. */
function consentDB(): FakeTelemetryDB {
    const db = new FakeTelemetryDB();
    db.Seed(CONFIG, [ROW]);
    db.Seed(JOB, [JOB_ROW]);
    db.SystemUserID = SYSTEM.ID;
    return db;
}
const ROW = { ID: 'C1', InstallID: INSTALL, ConsentTier: 'Off', EndpointURL: 'https://telemetry.memberjunction.org/v1/package', BatchCadenceMinutes: 60, KeyRegisteredAt: null, ConsentChangedAt: null };

describe('ReadEnvironmentConsent', () => {
    it('gives null when MJ Central did not set a tier', () => {
        expect(ReadEnvironmentConsent({})).toBeNull();
    });
    it('reads the three values MJ Central sets', () => {
        expect(ReadEnvironmentConsent({ [TELEMETRY_ENV.Tier]: 'HealthAndAggregatedUsage', [TELEMETRY_ENV.InstallID]: INSTALL, [TELEMETRY_ENV.SigningKey]: KEY }))
            .toEqual({ ConsentTier: 'HealthAndAggregatedUsage', InstallID: INSTALL, SigningKeyHex: KEY });
    });
    it('refuses an unknown tier', () => {
        expect(() => ReadEnvironmentConsent({ [TELEMETRY_ENV.Tier]: 'Everything', [TELEMETRY_ENV.InstallID]: INSTALL, [TELEMETRY_ENV.SigningKey]: KEY })).toThrow(/tier/i);
    });
    it('refuses a short key', () => {
        expect(() => ReadEnvironmentConsent({ [TELEMETRY_ENV.Tier]: 'HealthOnly', [TELEMETRY_ENV.InstallID]: INSTALL, [TELEMETRY_ENV.SigningKey]: 'abcd' })).toThrow(/key/i);
    });
    it('refuses an install ID that is not a UUID', () => {
        expect(() => ReadEnvironmentConsent({ [TELEMETRY_ENV.Tier]: 'HealthOnly', [TELEMETRY_ENV.InstallID]: 'env-42', [TELEMETRY_ENV.SigningKey]: KEY })).toThrow(/install/i);
    });
});

describe('GenerateSigningKeyHex', () => {
    it('gives 32 random bytes as hex', () => {
        const a = GenerateSigningKeyHex();
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        expect(GenerateSigningKeyHex()).not.toBe(a);
    });
});

describe('JobStatusForTier', () => {
    it('turns the send job on for a tier other than Off', () => {
        expect(JobStatusForTier('HealthOnly')).toBe('Active');
        expect(JobStatusForTier('Off')).toBe('Disabled');
    });
});

describe('TelemetryConsentStore lock', () => {
    afterEach(() => { delete process.env[TELEMETRY_ENV.Tier]; delete process.env[TELEMETRY_ENV.InstallID]; delete process.env[TELEMETRY_ENV.SigningKey]; });
    it('refuses to change a tier that MJ Central manages', async () => {
        process.env[TELEMETRY_ENV.Tier] = 'HealthOnly';
        process.env[TELEMETRY_ENV.InstallID] = INSTALL;
        process.env[TELEMETRY_ENV.SigningKey] = KEY;
        await expect(TelemetryConsentStore.Instance.SetConsentTier('Off', CALLER, SYSTEM, consentDB().Provider)).rejects.toThrow(/managed by MJ Central/);
    });
});

describe('TelemetryConsentStore endpoint', () => {
    afterEach(() => { delete process.env[TELEMETRY_ENDPOINT_ENV]; });
    it('gives MJ_TELEMETRY_ENDPOINT_URL in place of the address stored on the row', async () => {
        const db = new FakeTelemetryDB();
        db.Seed(CONFIG, [ROW]);
        process.env[TELEMETRY_ENDPOINT_ENV] = 'http://localhost:7071/v1/package';
        const state = await TelemetryConsentStore.Instance.GetState(SYSTEM, db.Provider);
        expect(state.EndpointURL).toBe('http://localhost:7071/v1/package');
    });
});

describe('TelemetryConsentStore SetConsentTier', () => {
    it('saves the tier and the job status as the system user in one transaction, with the caller as the user who chose the tier', async () => {
        const db = consentDB();
        const state = await TelemetryConsentStore.Instance.SetConsentTier('HealthOnly', CALLER, SYSTEM, db.Provider);
        expect(state.ConsentTier).toBe('HealthOnly');
        const saves = db.Saves.filter((s) => s.EntityName === CONFIG || s.EntityName === JOB);
        expect(saves.map((s) => [s.EntityName, s.UserID, s.InTransaction])).toEqual([[CONFIG, SYSTEM.ID, true], [JOB, SYSTEM.ID, true]]);
        expect(db.Transactions).toBe(1);
        expect(db.Table(CONFIG)[0].ConsentChangedByUserID).toBe(CALLER.ID);
        expect(db.Table(JOB)[0].Status).toBe('Active');
    });

    it('leaves the tier unchanged when the job status cannot be saved', async () => {
        const db = consentDB();
        db.FailSaveOf = JOB;
        await expect(TelemetryConsentStore.Instance.SetConsentTier('HealthOnly', CALLER, SYSTEM, db.Provider)).rejects.toThrow(/job/);
        expect(db.Table(CONFIG)[0].ConsentTier).toBe('Off');
    });
});

describe('TelemetryConsentStore GetState', () => {
    it('reads the config row from the database, not from a cache', async () => {
        const db = consentDB();
        await TelemetryConsentStore.Instance.GetState(SYSTEM, db.Provider);
        expect(db.RunViews.filter((r) => r.Params.EntityName === CONFIG).map((r) => r.Params.BypassCache)).toEqual([true]);
    });
});

describe('TelemetryConsentStore watermarks when the tier rises', () => {
    beforeEach(() => { vi.useFakeTimers({ now: CONSENT_AT, toFake: ['Date'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('starts each section the new tier includes at the consent time, and Core at the next UTC day', async () => {
        const db = consentDB();
        db.Seed(WATERMARK, [{ ID: 'W1', SectionKey: 'Core', LastSentThrough: OLD_MARK }, { ID: 'W2', SectionKey: 'StoreUsageSection', LastSentThrough: OLD_MARK }]);
        await TelemetryConsentStore.Instance.SetConsentTier('HealthAndAggregatedUsage', CALLER, SYSTEM, db.Provider);
        expect(watermarksOf(db)).toEqual({ Core: '2026-12-12T00:00:00.000Z', StoreUsageSection: CONSENT_AT.toISOString() });
        expect(db.Saves.filter((s) => s.EntityName === WATERMARK).every((s) => s.InTransaction && s.UserID === SYSTEM.ID)).toBe(true);
    });

    it('keeps the watermark of a section the old tier already included', async () => {
        const db = consentDB();
        db.Seed(CONFIG, [{ ...ROW, ConsentTier: 'HealthAndAggregatedUsage' }]);
        db.Seed(WATERMARK, [{ ID: 'W1', SectionKey: 'Core', LastSentThrough: OLD_MARK }, { ID: 'W2', SectionKey: 'StoreUsageSection', LastSentThrough: OLD_MARK }]);
        await TelemetryConsentStore.Instance.SetConsentTier('HealthAndMetadataEvents', CALLER, SYSTEM, db.Provider);
        expect(watermarksOf(db)).toEqual({
            Core: '2026-12-12T00:00:00.000Z',
            StoreUsageSection: OLD_MARK.toISOString(),
            StoreEventSection: CONSENT_AT.toISOString(),
        });
    });
});

describe('TelemetryConsentStartup', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: CONSENT_AT, toFake: ['Date'] });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM);
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        delete process.env[TELEMETRY_ENV.Tier]; delete process.env[TELEMETRY_ENV.InstallID]; delete process.env[TELEMETRY_ENV.SigningKey];
    });

    it('turns the send job on for the tier MJ Central set and starts the newly included sections at start time', async () => {
        process.env[TELEMETRY_ENV.Tier] = 'HealthAndAggregatedUsage';
        process.env[TELEMETRY_ENV.InstallID] = INSTALL;
        process.env[TELEMETRY_ENV.SigningKey] = KEY;
        const db = consentDB();
        await TelemetryConsentStartup.Instance.HandleStartup(undefined, db.Provider);
        expect(db.Table(JOB)[0].Status).toBe('Active');
        expect(db.Table(CONFIG)[0].ConsentTier).toBe('HealthAndAggregatedUsage');
        expect(watermarksOf(db)).toEqual({ Core: '2026-12-12T00:00:00.000Z', StoreUsageSection: CONSENT_AT.toISOString() });
        expect(new Set(db.Saves.map((s) => s.UserID))).toEqual(new Set([SYSTEM.ID]));
        expect(db.Transactions).toBe(1);
    });
});

describe('TelemetryConsentStore signing key', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reloads the credential cache once when the signing key is not in it', async () => {
        const db = consentDB();
        db.Seed(CONFIG, [{ ...ROW, SigningKeyCredentialID: 'K1' }]);
        const engine = CredentialEngine.Instance;
        let loaded = false;
        const config = vi.spyOn(engine, 'Config').mockImplementation(async (forceRefresh?: boolean) => { if (forceRefresh) loaded = true; });
        vi.spyOn(engine, 'GetCredentialById').mockImplementation(() => (loaded ? ({ ID: 'K1' } as MJCredentialEntity) : undefined));
        vi.spyOn(engine, 'GetCredential').mockImplementation(async () => {
            if (!loaded) throw new CredentialNotFoundError('Telemetry Signing Key');
            return { values: { keyHex: KEY } } as unknown as ResolvedCredential<Record<string, string>>;
        });
        const provider = db.Provider;
        expect(await TelemetryConsentStore.Instance.GetSigningKeyHex(SYSTEM, provider)).toBe(KEY);
        expect(config).toHaveBeenCalledWith(true, SYSTEM, provider);
    });
});

describe('TelemetryConsentStore queued packages when the tier goes down', () => {
    const QUEUE = 'MJ: Telemetry Outbound Queues';

    /** A consent database at the given tier with the given queue rows. */
    function queueDB(tier: string, rows: Record<string, unknown>[]): FakeTelemetryDB {
        const db = consentDB();
        db.Seed(CONFIG, [{ ...ROW, ConsentTier: tier }]);
        db.Seed(QUEUE, rows);
        return db;
    }
    function statusOf(db: FakeTelemetryDB): Record<string, unknown> {
        return Object.fromEntries(db.Table(QUEUE).map((r) => [r.ID as string, r.Status]));
    }

    it('sets every Pending package to DeadLetter when the tier is set to Off, and leaves Delivered packages', async () => {
        const db = queueDB('HealthAndAggregatedUsage', [
            { ID: 'Q1', ConsentTier: 'HealthOnly', Status: 'Pending', LastError: null },
            { ID: 'Q2', ConsentTier: 'HealthAndAggregatedUsage', Status: 'Pending', LastError: null },
            { ID: 'Q3', ConsentTier: 'HealthOnly', Status: 'Delivered', LastError: null },
        ]);
        await TelemetryConsentStore.Instance.SetConsentTier('Off', CALLER, SYSTEM, db.Provider);
        expect(statusOf(db)).toEqual({ Q1: 'DeadLetter', Q2: 'DeadLetter', Q3: 'Delivered' });
        expect(db.Table(QUEUE).map((r) => r.LastError)).toEqual([TIER_LOWERED_ERROR, TIER_LOWERED_ERROR, null]);
        expect(db.Saves.filter((s) => s.EntityName === QUEUE).every((s) => s.InTransaction && s.UserID === SYSTEM.ID)).toBe(true);
    });

    it('sets only the Pending packages above the lower tier to DeadLetter', async () => {
        const db = queueDB('HealthAndMetadataEvents', [
            { ID: 'Q1', ConsentTier: 'HealthOnly', Status: 'Pending', LastError: null },
            { ID: 'Q2', ConsentTier: 'HealthAndAggregatedUsage', Status: 'Pending', LastError: null },
            { ID: 'Q3', ConsentTier: 'HealthAndMetadataEvents', Status: 'Pending', LastError: null },
        ]);
        await TelemetryConsentStore.Instance.SetConsentTier('HealthOnly', CALLER, SYSTEM, db.Provider);
        expect(statusOf(db)).toEqual({ Q1: 'Pending', Q2: 'DeadLetter', Q3: 'DeadLetter' });
    });
});
