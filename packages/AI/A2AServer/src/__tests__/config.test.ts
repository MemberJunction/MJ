/**
 * The A2A server's config schema: `statusPollIntervalMs` has a floor, because every poll is a database read
 * per running or watched task, and 0 would turn each into a tight loop.
 */
import { describe, it, expect, vi } from 'vitest';
import type { IPIIDecisionModel } from '@memberjunction/pii-protection';

const h = vi.hoisted(() => ({ userConfig: {} as Record<string, unknown> }));

vi.mock('@memberjunction/core', () => ({ LogStatus: vi.fn(), LogError: vi.fn() }));
vi.mock('@memberjunction/server', () => ({ DEFAULT_SERVER_CONFIG: {} }));
vi.mock('@memberjunction/config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/config')>();
    return {
        ...actual,
        mergeConfigs: (base: object, user: object) => ({ ...base, ...user }),
    };
});
vi.mock('cosmiconfig', () => ({
    cosmiconfigSync: () => ({ search: () => ({ config: h.userConfig, filepath: 'mj.config.cjs', isEmpty: false }) }),
}));

const REQUIRED = {
    databaseSettings: { connectionTimeout: 1000, requestTimeout: 1000 },
    dbDatabase: 'MJ',
    dbUsername: 'user',
    dbPassword: 'password',
    mjCoreSchema: '__mj',
};

/** Loads the config module fresh over a config file with these A2A settings. */
async function loadWith(a2aServerSettings: Record<string, unknown>) {
    h.userConfig = { ...REQUIRED, a2aServerSettings };
    vi.resetModules();
    return import('../config.js');
}

describe('A2A server config: statusPollIntervalMs', () => {
    it('refuses an interval under one second', async () => {
        await expect(loadWith({ statusPollIntervalMs: 0 })).rejects.toThrow('Configuration validation failed');
        await expect(loadWith({ statusPollIntervalMs: 999 })).rejects.toThrow('Configuration validation failed');
    });

    it('accepts one second and defaults to five', async () => {
        expect((await loadWith({ statusPollIntervalMs: 1000 })).a2aServerSettings?.statusPollIntervalMs).toBe(1000);
        expect((await loadWith({})).a2aServerSettings?.statusPollIntervalMs).toBe(5000);
    });
});

describe('A2A entity PII settings', () => {
    it.each([
        { profile: 'EnterpriseNER' },
        { profile: 'HIPAA_SafeHarbor' },
        { entityTypes: ['PERSON', 'EMAIL_ADDRESS'] },
    ])('rejects unsupported semantic detection at startup for %j', async policy => {
        // loadWith resets modules, so check the stable error code across module instances.
        await expect(loadWith({ piiScrubbing: { enabled: true, ...policy } })).rejects.toMatchObject({
            Code: 'PII_POLICY_CONFIGURATION_ERROR', message: expect.stringContaining('Stage-2'),
        });
    });

    it('retains the host decision model during config validation', async () => {
        const stage2Model: IPIIDecisionModel = {
            Name: 'Configured model', TrustTier: 'Local', SupportsCandidateVerification: false,
            SupportsSpanExtraction: true, ExtractSpans: async ({ Texts }) => Texts.map(() => []),
        };
        const piiScrubbing = { enabled: true, profile: 'EnterpriseNER', stage2Model };
        const parsed = await loadWith({ piiScrubbing });
        expect(parsed.a2aServerSettings?.piiScrubbing?.stage2Model).toBe(stage2Model);
    });

    it('defaults to disabled even with a policy and preserves explicit settings', async () => {
        const policy = {
            profile: 'StructuredPII', mode: 'replace', entityTypes: ['EMAIL_ADDRESS'],
            allowPaths: ['**.Support'], forceRedactPaths: ['**.Notes'],
        };
        const off = await loadWith({ piiScrubbing: policy });
        expect(off.a2aServerSettings?.piiScrubbing).toEqual({ ...policy, enabled: false });
        const on = await loadWith({ piiScrubbing: { ...policy, enabled: true } });
        expect(on.a2aServerSettings?.piiScrubbing).toEqual({ ...policy, enabled: true });
    });

    it.each([{ mode: 'bad' }, { profile: 'bad' }, { entityTypes: ['bad'] }])('rejects invalid settings %j', async policy => {
        await expect(loadWith({ piiScrubbing: policy })).rejects.toThrow('Configuration validation failed');
    });
});
