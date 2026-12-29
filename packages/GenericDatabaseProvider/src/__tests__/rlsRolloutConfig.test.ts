import { describe, it, expect } from 'vitest';
import { ResolveRLSEnforcementRolloutConfig } from '../rlsRolloutConfig.js';

describe('ResolveRLSEnforcementRolloutConfig', () => {
    it.each([undefined, {}, { rlsEnforcement: {} }])('defaults to sensitive mode for %j', (rawConfig) => {
        expect(ResolveRLSEnforcementRolloutConfig(rawConfig)).toEqual({
            Mode: 'sensitive',
            EntityOverrides: undefined,
            AllowBootstrapEntities: false,
        });
    });

    it('maps the rlsEnforcement section of mj.config.cjs', () => {
        const rlsEnforcement = { mode: 'all', entityOverrides: { 'MJ: Conversations': 'off' }, allowBootstrapEntities: true };
        expect(ResolveRLSEnforcementRolloutConfig({ rlsEnforcement })).toEqual({
            Mode: 'all',
            EntityOverrides: { 'MJ: Conversations': 'off' },
            AllowBootstrapEntities: true,
        });
    });

    it('rejects an unknown mode', () => {
        expect(() => ResolveRLSEnforcementRolloutConfig({ rlsEnforcement: { mode: 'Sensitive' } })).toThrow(/rlsEnforcement\.mode/);
    });
});
