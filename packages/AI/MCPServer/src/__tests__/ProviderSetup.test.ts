import { readFileSync } from 'node:fs';
import sql from 'mssql';
import { describe, expect, it } from 'vitest';
import { BuildProviderConfig, RLSEnforcementSettingSchema } from '../ProviderSetup';

const pool = new sql.ConnectionPool({ server: 'localhost' });

describe('BuildProviderConfig', () => {
    it("turns native row security on for sensitive entities when mj.config.cjs says nothing, as MJAPI does", () => {
        const config = BuildProviderConfig(pool, '__mj', RLSEnforcementSettingSchema.parse(undefined));
        expect(config.RLSEnforcementRolloutConfig).toEqual({ Mode: 'sensitive', EntityOverrides: undefined, AllowBootstrapEntities: false });
    });

    it('defaults the mode when the block sets only settings MJAPI alone reads', () => {
        const config = BuildProviderConfig(pool, '__mj', RLSEnforcementSettingSchema.parse({ strictStartupCheck: false }));
        expect(config.RLSEnforcementRolloutConfig?.Mode).toBe('sensitive');
    });

    it('passes the configured mode and per-entity overrides through', () => {
        const setting = RLSEnforcementSettingSchema.parse({ mode: 'off', entityOverrides: { 'MJ: Files': 'on' }, allowBootstrapEntities: true });
        expect(BuildProviderConfig(pool, '__mj', setting).RLSEnforcementRolloutConfig)
            .toEqual({ Mode: 'off', EntityOverrides: { 'MJ: Files': 'on' }, AllowBootstrapEntities: true });
    });

    it('refuses an unknown mode', () => {
        expect(RLSEnforcementSettingSchema.safeParse({ mode: 'on' }).success).toBe(false);
    });

    it('is the only way Server.ts builds provider settings', () => {
        const server = readFileSync(new URL('../Server.ts', import.meta.url), 'utf8');
        expect(server).not.toContain('new SQLServerProviderConfigData');
        expect(server.match(/BuildProviderConfig\(pool, /g)).toHaveLength(2);
    });
});
