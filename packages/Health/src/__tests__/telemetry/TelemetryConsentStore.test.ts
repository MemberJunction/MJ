import { afterEach, describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { GenerateSigningKeyHex, JobStatusForTier, ReadEnvironmentConsent, TelemetryConsentStore, TELEMETRY_ENV } from '../../telemetry/TelemetryConsentStore';
import { TELEMETRY_ENDPOINT_ENV } from '../../telemetry/TelemetryEndpoint';
import { FakeTelemetryDB } from './fake-telemetry-db';

const KEY = 'ab'.repeat(32);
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
    it('saves the tier and the job status as the system user in one transaction, with the caller as the one who changed it', async () => {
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
