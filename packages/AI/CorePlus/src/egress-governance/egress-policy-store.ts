/**
 * Pluggable persistence contract and `MJ: User Settings` serialization helpers for
 * Agent Computer Egress Governance bundles.
 *
 * Persists policy JSON via MJ existing `MJ: User Settings` / metadata configuration without
 * requiring a schema migration in this PR, while exposing `IEgressPolicyStore` for future
 * database-backed org/agent/user policy tables.
 */

import { CreatePresetGovernanceBundle } from './egress-policy-resolver';
import { EgressGovernanceBundle, EgressGovernancePresetName } from './egress-policy-types';

/** Canonical `MJ: User Settings` key storing the active Admin Egress Governance policy bundle. */
export const EGRESS_GOVERNANCE_SETTINGS_KEY = 'mj.admin.agent-egress-governance.v1';

/** Pluggable persistence interface for loading and saving egress governance policy bundles. */
export interface IEgressPolicyStore {
    LoadBundle(): Promise<EgressGovernanceBundle>;
    SaveBundle(bundle: EgressGovernanceBundle): Promise<void>;
}

/** Serializes an `EgressGovernanceBundle` into compact canonical JSON for settings persistence. */
export function SerializeEgressGovernanceBundle(bundle: EgressGovernanceBundle): string {
    return JSON.stringify(bundle);
}

/**
 * Parses a persisted JSON string back into a validated `EgressGovernanceBundle`, falling back
 * safely to the specified default profile if the stored value is empty, corrupt, or wrong version.
 */
export function ParseEgressGovernanceBundle(
    rawJson: string | null | undefined,
    fallbackProfile: EgressGovernancePresetName = 'developer-workstation',
): { Bundle: EgressGovernanceBundle; UsedFallback: boolean; ParseError?: string } {
    if (!rawJson || !rawJson.trim()) {
        return {
            Bundle: CreatePresetGovernanceBundle(fallbackProfile),
            UsedFallback: true,
        };
    }

    try {
        const parsed = JSON.parse(rawJson) as Partial<EgressGovernanceBundle>;
        if (
            !parsed ||
            parsed.SchemaVersion !== 'mj-egress-governance/v1' ||
            !parsed.Hierarchy ||
            !parsed.Hierarchy.OrgCeiling ||
            parsed.Hierarchy.OrgCeiling.Tier !== 'org-ceiling'
        ) {
            return {
                Bundle: CreatePresetGovernanceBundle(fallbackProfile),
                UsedFallback: true,
                ParseError: 'Stored egress governance JSON is missing required schema fields or OrgCeiling tier.',
            };
        }

        return {
            Bundle: {
                SchemaVersion: 'mj-egress-governance/v1',
                ActiveProfile: parsed.ActiveProfile ?? 'custom',
                Hierarchy: parsed.Hierarchy,
                UpdatedAtISO: parsed.UpdatedAtISO ?? new Date().toISOString(),
                UpdatedBy: parsed.UpdatedBy,
            },
            UsedFallback: false,
        };
    } catch (error) {
        return {
            Bundle: CreatePresetGovernanceBundle(fallbackProfile),
            UsedFallback: true,
            ParseError: error instanceof Error ? error.message : 'Invalid JSON',
        };
    }
}

/** In-memory `IEgressPolicyStore` implementation useful for unit tests and local sandboxes. */
export class InMemoryEgressPolicyStore implements IEgressPolicyStore {
    private serialized: string;

    public constructor(initialBundle?: EgressGovernanceBundle) {
        this.serialized = SerializeEgressGovernanceBundle(
            initialBundle ?? CreatePresetGovernanceBundle('developer-workstation'),
        );
    }

    public async LoadBundle(): Promise<EgressGovernanceBundle> {
        return ParseEgressGovernanceBundle(this.serialized).Bundle;
    }

    public async SaveBundle(bundle: EgressGovernanceBundle): Promise<void> {
        this.serialized = SerializeEgressGovernanceBundle(bundle);
    }
}
