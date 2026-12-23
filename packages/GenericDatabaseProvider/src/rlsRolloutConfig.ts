import type { RLSEnforcementMode, RLSEnforcementRolloutConfig } from '@memberjunction/core';

/** The `rlsEnforcement` section of `mj.config.cjs`, before validation. */
interface RawRLSEnforcementSection {
    mode?: string;
    entityOverrides?: Record<string, 'on' | 'off'>;
    allowBootstrapEntities?: boolean;
}

const RLS_ENFORCEMENT_MODES: readonly RLSEnforcementMode[] = ['off', 'sensitive', 'all'];

function resolveMode(rawMode: string | undefined): RLSEnforcementMode {
    if (rawMode === undefined) {
        return 'sensitive';
    }
    const mode = RLS_ENFORCEMENT_MODES.find((m) => m === rawMode);
    if (!mode) {
        throw new Error(`Invalid rlsEnforcement.mode '${rawMode}' in mj.config.cjs. Must be one of: ${RLS_ENFORCEMENT_MODES.join(', ')}.`);
    }
    return mode;
}

/**
 * Resolves the row-level security rollout from a raw `mj.config.cjs` object. A provider configured
 * with the result sends the user identity that the database policies check. Mode defaults to
 * `'sensitive'`, the same default MJServer and CodeGen use.
 */
export function ResolveRLSEnforcementRolloutConfig(rawConfig: Record<string, unknown> | undefined): RLSEnforcementRolloutConfig {
    const section = rawConfig?.rlsEnforcement as RawRLSEnforcementSection | undefined;
    return {
        Mode: resolveMode(section?.mode),
        EntityOverrides: section?.entityOverrides,
        AllowBootstrapEntities: section?.allowBootstrapEntities ?? false,
    };
}
