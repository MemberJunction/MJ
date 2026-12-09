import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';

/** Environment variable enabling the CI unstamped-caller RLS stamping census gate. */
export const RLS_STAMPING_CENSUS_ENV = 'MJ_RLS_STAMPING_CENSUS';

/**
 * Returns true when the process is running in RLS stamping census mode
 * (`MJ_RLS_STAMPING_CENSUS=1` or `'true'`).
 */
export function IsRLSStampingCensusEnabled(): boolean {
    const raw = process.env[RLS_STAMPING_CENSUS_ENV]?.trim().toLowerCase();
    return raw === '1' || raw === 'true';
}

/**
 * Process-scoped observer for `MJ_RLS_STAMPING_CENSUS=1` runs.
 * Arms `EnableRLSSessionStamping = true` on a `GenericDatabaseProvider` and records every
 * unstamped SQL caller label surfaced via `OnUnstampedRLSStatement` so the integration test
 * driver can fail the bundle on ANY unstamped statement (Carry-over Item 1).
 */
export interface RLSStampingCensusScope {
    readonly ObservedLabels: readonly string[];
    DrainUniqueLabels(): string[];
    Restore(): void;
}

/**
 * Arms `provider` for unstamped-caller census observation, preserving any prior stamping flag
 * and observer callback so `Restore()` cleanly reverts when the scope ends.
 */
export function ArmRLSStampingCensus(provider: GenericDatabaseProvider): RLSStampingCensusScope {
    const prevEnabled = provider.EnableRLSSessionStamping;
    const prevCallback = provider.OnUnstampedRLSStatement;
    const labels: string[] = [];

    provider.EnableRLSSessionStamping = true;
    provider.OnUnstampedRLSStatement = (callerLabel: string) => {
        labels.push(callerLabel);
        prevCallback?.(callerLabel);
    };

    return {
        get ObservedLabels(): readonly string[] {
            return labels;
        },
        DrainUniqueLabels(): string[] {
            const unique = [...new Set(labels)].sort((a, b) => a.localeCompare(b));
            labels.length = 0;
            return unique;
        },
        Restore(): void {
            provider.EnableRLSSessionStamping = prevEnabled;
            provider.OnUnstampedRLSStatement = prevCallback;
        },
    };
}
