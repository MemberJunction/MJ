import { afterEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { Metadata, SetProvider } from '@memberjunction/core';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';
import { PostgreSQLProviderConfigData } from '../types.js';

function makePGConfigData(): PostgreSQLProviderConfigData {
    return new PostgreSQLProviderConfigData(
        {
            Host: 'localhost',
            Port: 5432,
            Database: 'test_rls_inherit',
            User: 'mj_app',
            Password: 'secret',
        },
        '__mj',
        0,
        undefined,
        undefined,
        false,
    );
}

function stubConnectionLifecycle(provider: PostgreSQLDataProvider): void {
    const internal = provider as unknown as {
        _connectionManager: {
            Initialize: () => Promise<void>;
            InitializeWithExistingPool: () => void;
        };
        detectServerVersion: () => Promise<void>;
    };
    vi.spyOn(internal._connectionManager, 'Initialize').mockResolvedValue();
    vi.spyOn(internal._connectionManager, 'InitializeWithExistingPool').mockImplementation(() => undefined);
    vi.spyOn(internal, 'detectServerVersion').mockResolvedValue();
}

describe('PostgreSQLDataProvider.Config / ConfigWithSharedPool RLS session-stamping inheritance', () => {
    const originalProvider = Metadata.Provider; // global-provider-ok: unit test saves and restores global provider

    afterEach(() => {
        vi.restoreAllMocks();
        if (originalProvider) {
            SetProvider(originalProvider);
        } else {
            Metadata.Provider = null as unknown as typeof Metadata.Provider; // global-provider-ok: unit test restores unset global provider
        }
    });

    it('Config() inherits RLS session-stamping configuration from providerToUse when configData omits RLSEnforcementRolloutConfig', async () => {
        vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
        const parent = new PostgreSQLDataProvider();
        parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive', AllowBootstrapEntities: true });

        const child = new PostgreSQLDataProvider();
        stubConnectionLifecycle(child);

        const ok = await child.Config(makePGConfigData(), parent);

        expect(ok).toBe(true);
        expect(child.EnableRLSSessionStamping).toBe(true);
        expect(child.RLSEnforcementRolloutConfig).toEqual({ Mode: 'sensitive', AllowBootstrapEntities: true });
    });

    it('Config() inherits RLS session-stamping configuration from Metadata.Provider when both configData and providerToUse omit it', async () => {
        vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
        const globalProv = new PostgreSQLDataProvider();
        globalProv.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        SetProvider(globalProv);

        const secondary = new PostgreSQLDataProvider();
        stubConnectionLifecycle(secondary);

        const ok = await secondary.Config(makePGConfigData());

        expect(ok).toBe(true);
        expect(secondary.EnableRLSSessionStamping).toBe(true);
        expect(secondary.RLSEnforcementRolloutConfig).toEqual({ Mode: 'sensitive' });
    });

    it('ConfigWithSharedPool() honors explicit { Mode: "off" } and otherwise inherits from providerToUse', async () => {
        vi.spyOn(GenericDatabaseProvider.prototype, 'Config').mockResolvedValue(true);
        const parent = new PostgreSQLDataProvider();
        parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });

        const inherited = new PostgreSQLDataProvider();
        stubConnectionLifecycle(inherited);
        expect(await inherited.ConfigWithSharedPool(makePGConfigData(), {} as pg.Pool, parent)).toBe(true);
        expect(inherited.EnableRLSSessionStamping).toBe(true);

        const optOut = new PostgreSQLDataProvider();
        stubConnectionLifecycle(optOut);
        const cfg = makePGConfigData();
        cfg.RLSEnforcementRolloutConfig = { Mode: 'off' };
        expect(await optOut.ConfigWithSharedPool(cfg, {} as pg.Pool, parent)).toBe(true);
        expect(optOut.EnableRLSSessionStamping).toBe(false);
        expect(optOut.RLSEnforcementRolloutConfig).toEqual({ Mode: 'off' });
    });
});
