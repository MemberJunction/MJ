import { afterEach, describe, expect, it } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { GenerateSigningKeyHex, JobStatusForTier, ReadEnvironmentConsent, TelemetryConsentStore, TELEMETRY_ENV } from '../../telemetry/TelemetryConsentStore';
import { TELEMETRY_ENDPOINT_ENV } from '../../telemetry/TelemetryEndpoint';
import { FakeTelemetryDB } from './fake-telemetry-db';

const KEY = 'ab'.repeat(32);
const INSTALL = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
const SYSTEM = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;
const CONFIG = 'MJ: Telemetry Configs';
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
        await expect(TelemetryConsentStore.Instance.SetConsentTier('Off', { ID: 'U1' } as UserInfo)).rejects.toThrow(/managed by MJ Central/);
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
