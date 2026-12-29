import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PIIPolicyConfigurationError } from '@memberjunction/pii-protection';
import { InitConfig } from '../config.js';

const settings = vi.hoisted(() => ({ piiScrubbing: {} }));
vi.mock('dotenv', () => ({ default: { config: vi.fn() } }));
vi.mock('@memberjunction/core', () => ({ LogStatus: vi.fn(), LogError: vi.fn() }));
vi.mock('@memberjunction/server', () => ({
    DEFAULT_SERVER_CONFIG: {
        databaseSettings: { connectionTimeout: 1000, requestTimeout: 1000 },
        dbDatabase: 'MJ', dbUsername: 'test', dbPassword: 'test', mjCoreSchema: '__mj',
        mcpServerSettings: settings,
    },
}));
vi.mock('@memberjunction/sqlserver-dataprovider', () => ({}));
vi.mock('cosmiconfig', () => ({ cosmiconfigSync: () => ({ search: () => null }) }));

beforeEach(() => { vi.stubEnv('MJ_API_KEY', undefined); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('MCP entity PII settings', () => {
    it.each([
        { profile: 'EnterpriseNER' },
        { profile: 'HIPAA_SafeHarbor' },
        { entityTypes: ['PERSON', 'EMAIL_ADDRESS'] },
    ])('rejects unsupported semantic detection at startup for %j', async policy => {
        settings.piiScrubbing = { enabled: true, ...policy };
        await expect(InitConfig()).rejects.toThrow(PIIPolicyConfigurationError);
    });

    it('rejects invalid policy names before initializing and preserves valid options', async () => {
        for (const invalid of [{ mode: 'bad' }, { profile: 'bad' }, { entityTypes: ['bad'] }]) {
            settings.piiScrubbing = invalid;
            await expect(InitConfig()).rejects.toThrow('Configuration validation failed');
        }
        settings.piiScrubbing = {
            profile: 'StructuredPII', mode: 'replace', entityTypes: ['EMAIL_ADDRESS'],
            allowPaths: ['**.Support'], forceRedactPaths: ['**.Notes'],
        };
        const parsed = await InitConfig();
        expect(parsed.mcpServerSettings?.piiScrubbing).toEqual({ ...settings.piiScrubbing, enabled: false });
    });
});
