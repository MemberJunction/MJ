/**
 * @fileoverview Single canonical definition of whether semantic graph building is enabled on a
 * `MJ: Content Sources` configuration, its strict shape validator, and its ordered target-graph
 * resolver (Finding 141 / D58 / D60).
 *
 * Lives in `@memberjunction/core-entities` so Explorer form panels, server-side Content Pipeline
 * stages, upload ingestors, and entity hooks all call this ONE implementation rather than
 * re-implementing separate rules.
 *
 * Canonical persisted JSON shape on `MJ: Content Sources.Configuration`:
 * ```json
 * {
 *   "GraphOverlay": {
 *     "Enabled": true,
 *     "GraphID": "<optional-uuid>",
 *     "TargetGraphs": [{ "GraphID": "<uuid>", ... }]
 *   }
 * }
 * ```
 *
 * Everything else (string `"Enabled": "true"`, `GraphOverlay.EnableGraphOverlay`, top-level
 * `EnableGraphOverlay`, `Options.GraphOverlay`, or an enablement flag on `ContentSourceType`) is
 * invalid and rejected by {@link ValidateGraphOverlayConfigShape}.
 *
 * @module @memberjunction/core-entities
 */

import { IsValidUUID, SafeJSONParse, UUIDSet } from '@memberjunction/global';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';

/** Supported D61 content-source governance kinds under `Configuration.GraphOverlay.SourceKind`. */
export const CANON_SOURCE_KINDS = [
    'OrganizingPolicy',
    'ProcessDocumentation',
    'EmployeeStatement',
    'GeneralReference',
] as const;

/** D61 source kind governing default proposal routing and backing requirements. */
export type CanonSourceKind = (typeof CANON_SOURCE_KINDS)[number];

/** Entity-derived trust tier configurable under `Configuration.GraphOverlay.SourceTrustTier` (Finding 634). */
export type CanonOverlaySourceTrustTier = MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];

/** Allowed values for `Configuration.GraphOverlay.SourceTrustTier`. */
export const CANON_OVERLAY_SOURCE_TRUST_TIERS: readonly CanonOverlaySourceTrustTier[] = [
    'Approved Canon',
    'Verified Active',
    'Provisional User',
    'Untrusted External',
] as const;

const CANON_SOURCE_KIND_SET: ReadonlySet<string> = new Set<string>(CANON_SOURCE_KINDS);
const CANON_SOURCE_TRUST_TIER_SET: ReadonlySet<string> = new Set<string>(CANON_OVERLAY_SOURCE_TRUST_TIERS);

/** Resolved D61 & trust-ceiling source-level overlay policy extracted from `ContentSource.Configuration.GraphOverlay`. */
export interface GraphOverlaySourcePolicy {
    readonly Enabled: boolean;
    readonly SourceKind: CanonSourceKind | null;
    readonly SourceTrustTier: CanonOverlaySourceTrustTier | null;
    readonly AuthorityTierID: string | null;
    readonly AuthorityTier: string | null;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
}

/** Result returned by {@link ValidateGraphOverlayConfigShape}. */
export interface GraphOverlayConfigValidationResult {
    readonly Valid: boolean;
    readonly Errors: readonly string[];
}

/** Optional validation context for {@link ValidateGraphOverlayConfigShape}. */
export interface GraphOverlayConfigValidationOptions {
    /**
     * When true, validates a `MJ: Content Source Types.Configuration` payload: graph building
     * cannot be enabled at the content-source-type level and any `GraphOverlay.Enabled` flag is rejected.
     */
    readonly IsContentSourceType?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseRawConfigObject(
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
): { Object: Record<string, unknown> | null; ParseFailed: boolean } {
    if (rawConfig == null) {
        return { Object: null, ParseFailed: false };
    }
    if (typeof rawConfig === 'string') {
        const trimmed = rawConfig.trim();
        if (trimmed.length === 0) {
            return { Object: null, ParseFailed: false };
        }
        const parsed = SafeJSONParse<Record<string, unknown>>(trimmed);
        if (!isPlainObject(parsed)) {
            return { Object: null, ParseFailed: true };
        }
        return { Object: parsed, ParseFailed: false };
    }
    if (isPlainObject(rawConfig)) {
        return { Object: rawConfig as Record<string, unknown>, ParseFailed: false };
    }
    return { Object: null, ParseFailed: true };
}

/**
 * The ONE canonical decision of whether semantic graph building is enabled for a Content Source
 * configuration (Finding 141 / D58).
 *
 * Returns `true` IF AND ONLY IF `Configuration.GraphOverlay` is a JSON object whose `Enabled`
 * property is the strict boolean `true`. String `"true"`, legacy `EnableGraphOverlay`, top-level
 * `EnableGraphOverlay`, `Options.GraphOverlay`, and missing flags all return `false`.
 *
 * Matches the `Content Pipeline — Graph` `ScopeFilter` SQL predicate 1-to-1.
 */
export function IsGraphBuildingEnabled(
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
): boolean {
    const { Object: obj, ParseFailed } = parseRawConfigObject(rawConfig);
    if (ParseFailed || !obj) {
        return false;
    }
    const overlay = obj.GraphOverlay;
    if (!isPlainObject(overlay)) {
        return false;
    }
    return overlay.Enabled === true;
}

/**
 * Validates that a `ContentSource.Configuration` (or `ContentSourceType.Configuration`) conforms
 * to the single canonical `GraphOverlay` shape and rejects all invalid or legacy shapes
 * (Finding 141):
 *   - Malformed JSON string
 *   - Top-level `EnableGraphOverlay`
 *   - Legacy `Options.GraphOverlay`
 *   - Legacy `GraphOverlay.EnableGraphOverlay`
 *   - Non-boolean `GraphOverlay.Enabled` (e.g. string `"true"` or number `1`)
 *   - `GraphOverlay.Enabled` configured on a `ContentSourceType`
 *   - Non-array or malformed `GraphOverlay.TargetGraphs` entries
 */
export function ValidateGraphOverlayConfigShape(
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
    options: GraphOverlayConfigValidationOptions = {},
): GraphOverlayConfigValidationResult {
    const errors: string[] = [];
    const { Object: obj, ParseFailed } = parseRawConfigObject(rawConfig);
    if (ParseFailed) {
        return {
            Valid: false,
            Errors: ['Configuration must be a valid JSON object.'],
        };
    }
    if (!obj) {
        return { Valid: true, Errors: [] };
    }

    if ('EnableGraphOverlay' in obj && obj.EnableGraphOverlay !== undefined) {
        errors.push("Top-level 'EnableGraphOverlay' is not supported; use 'GraphOverlay.Enabled' (boolean) instead.");
    }

    if (isPlainObject(obj.Options) && 'GraphOverlay' in obj.Options && obj.Options.GraphOverlay !== undefined) {
        errors.push("'Options.GraphOverlay' is not supported; place 'GraphOverlay' at the top level of Configuration.");
    }

    if ('GraphOverlay' in obj && obj.GraphOverlay !== undefined) {
        const overlay = obj.GraphOverlay;
        if (!isPlainObject(overlay)) {
            errors.push("'GraphOverlay' must be a JSON object.");
        } else {
            if ('EnableGraphOverlay' in overlay && overlay.EnableGraphOverlay !== undefined) {
                errors.push("'GraphOverlay.EnableGraphOverlay' is not supported; use 'GraphOverlay.Enabled' (boolean) instead.");
            }
            if ('Enabled' in overlay && overlay.Enabled !== undefined) {
                if (typeof overlay.Enabled !== 'boolean') {
                    errors.push(
                        `'GraphOverlay.Enabled' must be a boolean (true or false), got ${typeof overlay.Enabled}.`,
                    );
                } else if (options.IsContentSourceType) {
                    errors.push(
                        "Graph building cannot be enabled on a Content Source Type; configure 'GraphOverlay.Enabled' on each Content Source instead.",
                    );
                }
            }
            if ('TargetGraphs' in overlay && overlay.TargetGraphs !== undefined) {
                if (!Array.isArray(overlay.TargetGraphs)) {
                    errors.push("'GraphOverlay.TargetGraphs' must be an array.");
                } else {
                    for (let i = 0; i < overlay.TargetGraphs.length; i++) {
                        const entry = overlay.TargetGraphs[i];
                        if (!isPlainObject(entry) || typeof entry.GraphID !== 'string' || entry.GraphID.trim().length === 0) {
                            errors.push(`'GraphOverlay.TargetGraphs[${i}]' must be an object with a non-empty string 'GraphID'.`);
                        }
                    }
                }
            }
            if ('SourceKind' in overlay && overlay.SourceKind !== undefined && overlay.SourceKind !== null) {
                if (typeof overlay.SourceKind !== 'string' || !CANON_SOURCE_KIND_SET.has(overlay.SourceKind)) {
                    errors.push(
                        `'GraphOverlay.SourceKind' must be one of ${CANON_SOURCE_KINDS.map((k) => `'${k}'`).join(', ')}.`,
                    );
                }
            }
            if ('SourceTrustTier' in overlay && overlay.SourceTrustTier !== undefined && overlay.SourceTrustTier !== null) {
                if (typeof overlay.SourceTrustTier !== 'string' || !CANON_SOURCE_TRUST_TIER_SET.has(overlay.SourceTrustTier)) {
                    errors.push(
                        `'GraphOverlay.SourceTrustTier' must be one of ${CANON_OVERLAY_SOURCE_TRUST_TIERS.map((t) => `'${t}'`).join(', ')}.`,
                    );
                }
            }
            if ('SourceApproverUserID' in overlay && overlay.SourceApproverUserID !== undefined && overlay.SourceApproverUserID !== null) {
                if (typeof overlay.SourceApproverUserID !== 'string' || !IsValidUUID(overlay.SourceApproverUserID.trim())) {
                    errors.push("'GraphOverlay.SourceApproverUserID' must be a valid UUID string or null.");
                }
            }
            if ('SourceApproverRoleID' in overlay && overlay.SourceApproverRoleID !== undefined && overlay.SourceApproverRoleID !== null) {
                if (typeof overlay.SourceApproverRoleID !== 'string' || !IsValidUUID(overlay.SourceApproverRoleID.trim())) {
                    errors.push("'GraphOverlay.SourceApproverRoleID' must be a valid UUID string or null.");
                }
            }
            if ('ExternalAudienceGraph' in overlay && overlay.ExternalAudienceGraph !== undefined) {
                errors.push(
                    "'GraphOverlay.ExternalAudienceGraph' is not supported on Content Sources; external audience exposure is governed on the target graph via MJ: Graph Decision Classes ('Graph:ExternalAudience') and MJ: Graph Permissions.",
                );
            }
            if ('AllowAutoApprovalForExternalAudience' in overlay && overlay.AllowAutoApprovalForExternalAudience !== undefined) {
                errors.push(
                    "'GraphOverlay.AllowAutoApprovalForExternalAudience' is not supported on Content Sources; external-audience auto-approval opt-in is governed on the target graph via MJ: Graph Decision Classes ('Graph:ExternalAudience').",
                );
            }
        }
    }

    return {
        Valid: errors.length === 0,
        Errors: errors,
    };
}

/**
 * Throws a descriptive `Error` when {@link ValidateGraphOverlayConfigShape} reports any invalid or
 * legacy `GraphOverlay` configuration shape.
 */
export function AssertValidGraphOverlayConfigShape(
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
    options: GraphOverlayConfigValidationOptions = {},
): void {
    const result = ValidateGraphOverlayConfigShape(rawConfig, options);
    if (!result.Valid) {
        throw new Error(`Invalid GraphOverlay configuration: ${result.Errors.join(' ')}`);
    }
}

/**
 * Resolves the ordered, case-insensitively deduplicated list of target `MJ: Graphs` IDs from a
 * Content Source's first-class `GraphID` column and its canonical `Configuration.GraphOverlay`
 * (`GraphID` and `TargetGraphs`). `explicitGraphID` always comes first when set.
 */
export function ResolveGraphOverlayTargetGraphIDs(
    explicitGraphID: string | null | undefined,
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
): string[] {
    const ordered: string[] = [];
    const seen = new UUIDSet();
    const pushIfValid = (raw: unknown): void => {
        if (typeof raw !== 'string') {
            return;
        }
        const trimmed = raw.trim();
        if (trimmed.length === 0 || seen.Has(trimmed)) {
            return;
        }
        seen.Add(trimmed);
        ordered.push(trimmed);
    };

    pushIfValid(explicitGraphID);

    const { Object: obj, ParseFailed } = parseRawConfigObject(rawConfig);
    if (ParseFailed || !obj || !isPlainObject(obj.GraphOverlay)) {
        return ordered;
    }

    const overlay = obj.GraphOverlay;
    pushIfValid(overlay.GraphID);
    if (Array.isArray(overlay.TargetGraphs)) {
        for (const entry of overlay.TargetGraphs) {
            if (isPlainObject(entry)) {
                pushIfValid(entry.GraphID);
            }
        }
    }
    return ordered;
}

/**
 * Resolves D61 source-kind and designated approver policy from a Content Source's
 * `Configuration.GraphOverlay`. Returns `SourceKind: null` when unconfigured so the caller
 * derives the default D61 source kind from the target authority tier (Finding 591).
 */
export function ResolveGraphOverlaySourcePolicy(
    rawConfig: string | Readonly<Record<string, unknown>> | null | undefined,
): GraphOverlaySourcePolicy {
    const defaults: GraphOverlaySourcePolicy = {
        Enabled: false,
        SourceKind: null,
        SourceTrustTier: null,
        AuthorityTierID: null,
        AuthorityTier: null,
        SourceApproverUserID: null,
        SourceApproverRoleID: null,
    };
    const { Object: obj, ParseFailed } = parseRawConfigObject(rawConfig);
    if (ParseFailed || !obj || !isPlainObject(obj.GraphOverlay)) {
        return defaults;
    }
    const overlay = obj.GraphOverlay;
    const sourceKind: CanonSourceKind | null =
        typeof overlay.SourceKind === 'string' && CANON_SOURCE_KIND_SET.has(overlay.SourceKind)
            ? (overlay.SourceKind as CanonSourceKind)
            : null;
    const sourceTrustTier: CanonOverlaySourceTrustTier | null =
        typeof overlay.SourceTrustTier === 'string' && CANON_SOURCE_TRUST_TIER_SET.has(overlay.SourceTrustTier)
            ? (overlay.SourceTrustTier as CanonOverlaySourceTrustTier)
            : null;
    const rawAuthorityTierId = overlay.AuthorityTierID ?? overlay.DefaultAuthorityTierID;
    const authorityTierId =
        typeof rawAuthorityTierId === 'string' && IsValidUUID(rawAuthorityTierId.trim())
            ? rawAuthorityTierId.trim()
            : null;
    const rawAuthorityTier = overlay.AuthorityTier ?? overlay.DefaultAuthorityTier;
    const authorityTier =
        typeof rawAuthorityTier === 'string' && rawAuthorityTier.trim().length > 0
            ? rawAuthorityTier.trim()
            : null;
    const approverUserId =
        typeof overlay.SourceApproverUserID === 'string' && IsValidUUID(overlay.SourceApproverUserID.trim())
            ? overlay.SourceApproverUserID.trim()
            : null;
    const approverRoleId =
        typeof overlay.SourceApproverRoleID === 'string' && IsValidUUID(overlay.SourceApproverRoleID.trim())
            ? overlay.SourceApproverRoleID.trim()
            : null;
    return {
        Enabled: overlay.Enabled === true,
        SourceKind: sourceKind,
        SourceTrustTier: sourceTrustTier,
        AuthorityTierID: authorityTierId,
        AuthorityTier: authorityTier,
        SourceApproverUserID: approverUserId,
        SourceApproverRoleID: approverRoleId,
    };
}
