/**
 * @fileoverview Server-side `MJ: Content Sources` entity enforcing the single canonical
 * `Configuration.GraphOverlay` shape and target-graph requirement on every save (Finding 155).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    IsGraphBuildingEnabled,
    MJContentSourceEntity,
    ResolveGraphOverlaySourcePolicy,
    ResolveGraphOverlayTargetGraphIDs,
    ValidateGraphOverlayConfigShape,
    type GraphOverlaySourcePolicy,
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { CheckGraphApproveAuthorization, IsGraphOwnerUser } from './graphPermissionGuard';

/** Refusal message when a caller without Owner / per-graph Approve modifies authority-sensitive GraphOverlay keys (Findings 657 & 681). */
export const CONTENT_SOURCE_AUTHORITY_CONFIG_DENIED_MESSAGE =
    'Setting or modifying GraphOverlay authority keys (SourceTrustTier, SourceKind, AuthorityTierID, AuthorityTier, DefaultAuthorityTierID, DefaultAuthorityTier, SourceApproverUserID, SourceApproverRoleID) on MJ: Content Sources requires a direct person request from an Owner or a user holding Approve permission on every target graph; agent runs and non-approvers are refused (Finding 657).';

const AUTHORITY_OVERLAY_KEY_NAMES = [
    'SourceTrustTier',
    'SourceKind',
    'AuthorityTierID',
    'AuthorityTier',
    'DefaultAuthorityTierID',
    'DefaultAuthorityTier',
    'SourceApproverUserID',
    'SourceApproverRoleID',
] as const;

interface ParsedTargetEntriesResult {
    readonly Entries: Array<Record<string, unknown>>;
    readonly ParseFailed: boolean;
    readonly ErrorMessage?: string;
}

function parseGraphOverlayTargetEntries(rawConfig: string | null | undefined): ParsedTargetEntriesResult {
    if (typeof rawConfig !== 'string' || rawConfig.trim().length === 0) {
        return { Entries: [], ParseFailed: false };
    }
    try {
        const parsed: unknown = JSON.parse(rawConfig);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Entries: [], ParseFailed: true, ErrorMessage: 'Configuration JSON must be a plain object.' };
        }
        const overlay = (parsed as Record<string, unknown>).GraphOverlay;
        if (overlay === undefined || overlay === null) {
            return { Entries: [], ParseFailed: false };
        }
        if (typeof overlay !== 'object' || Array.isArray(overlay)) {
            return { Entries: [], ParseFailed: true, ErrorMessage: 'Configuration.GraphOverlay must be a plain object.' };
        }
        const targets = (overlay as Record<string, unknown>).TargetGraphs;
        if (!Array.isArray(targets)) {
            return { Entries: [], ParseFailed: false };
        }
        return {
            Entries: targets.filter(
                (entry): entry is Record<string, unknown> =>
                    Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry),
            ),
            ParseFailed: false,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { Entries: [], ParseFailed: true, ErrorMessage: msg };
    }
}

function targetEntryAuthoritySignature(rawConfig: string | null | undefined): string {
    const parsed = parseGraphOverlayTargetEntries(rawConfig);
    const normalized: string[] = [];
    for (const entry of parsed.Entries) {
        const authValues = AUTHORITY_OVERLAY_KEY_NAMES.map((key) => {
            const val = entry[key];
            if (typeof val !== 'string' || val.trim().length === 0) {
                return '';
            }
            return key.endsWith('ID') ? val.trim().toLowerCase() : val.trim();
        });
        if (authValues.some((v) => v.length > 0)) {
            const graphId = typeof entry.GraphID === 'string' ? entry.GraphID.trim().toLowerCase() : '';
            normalized.push(`${graphId}|${authValues.join('|')}`);
        }
    }
    return normalized.join(';');
}

function didTargetGraphListChange(
    prevGraphId: string | null | undefined,
    prevConfig: string | null | undefined,
    nextGraphId: string | null | undefined,
    nextConfig: string | null | undefined,
): boolean {
    const prevIds = ResolveGraphOverlayTargetGraphIDs(prevGraphId, prevConfig).map((id) => id.toLowerCase()).sort();
    const nextIds = ResolveGraphOverlayTargetGraphIDs(nextGraphId, nextConfig).map((id) => id.toLowerCase()).sort();
    if (prevIds.length !== nextIds.length) {
        return true;
    }
    return prevIds.some((id, idx) => id !== nextIds[idx]);
}

function hasAnyTargetEntryAuthoritySetting(rawConfig: string | null | undefined): boolean {
    const parsed = parseGraphOverlayTargetEntries(rawConfig);
    return parsed.Entries.some((entry) =>
        AUTHORITY_OVERLAY_KEY_NAMES.some((key) => typeof entry[key] === 'string' && entry[key].trim().length > 0),
    );
}

function hasAnyAuthorityOverlaySetting(
    policy: GraphOverlaySourcePolicy,
    rawConfig: string | null | undefined,
): boolean {
    return (
        Boolean(
            policy.SourceTrustTier ||
                policy.SourceKind ||
                policy.AuthorityTierID ||
                policy.AuthorityTier ||
                policy.SourceApproverUserID ||
                policy.SourceApproverRoleID,
        ) || hasAnyTargetEntryAuthoritySetting(rawConfig)
    );
}

function didAuthorityOverlayKeysChange(
    prevConfig: string | null | undefined,
    nextConfig: string | null | undefined,
): boolean {
    const prev = ResolveGraphOverlaySourcePolicy(prevConfig);
    const next = ResolveGraphOverlaySourcePolicy(nextConfig);
    const sameUuid = (a: string | null, b: string | null): boolean =>
        (a === null && b === null) || (a !== null && b !== null && UUIDsEqual(a, b));
    return (
        prev.SourceTrustTier !== next.SourceTrustTier ||
        prev.SourceKind !== next.SourceKind ||
        !sameUuid(prev.AuthorityTierID, next.AuthorityTierID) ||
        prev.AuthorityTier !== next.AuthorityTier ||
        !sameUuid(prev.SourceApproverUserID, next.SourceApproverUserID) ||
        !sameUuid(prev.SourceApproverRoleID, next.SourceApproverRoleID) ||
        targetEntryAuthoritySignature(prevConfig) !== targetEntryAuthoritySignature(nextConfig)
    );
}

function isMetadataProvider(provider: unknown): provider is IMetadataProvider {
    return Boolean(provider && typeof provider === 'object' && 'ProviderType' in provider);
}

/** Required canonical `ContentSource.Configuration` shape included in validation messages (Finding 155). */
export const CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE =
    '{ "GraphOverlay": { "Enabled": true, "GraphID": "<graph-uuid>" } }';

/**
 * Pure validation helper for `MJ: Content Sources` graph-overlay configuration (Finding 155):
 *   1. Enforces {@link ValidateGraphOverlayConfigShape} (rejecting malformed JSON, string `"Enabled": "true"`,
 *      legacy `EnableGraphOverlay`, `Options.GraphOverlay`, or malformed `TargetGraphs`).
 *   2. Rejects `GraphOverlay.Enabled: true` when no target graph ID is configured on either
 *      `ContentSource.GraphID`, `Configuration.GraphOverlay.GraphID`, or `Configuration.GraphOverlay.TargetGraphs`.
 */
export function ValidateContentSourceGraphOverlayConfig(
    graphID: string | null | undefined,
    configuration: string | null | undefined,
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];
    const shapeCheck = ValidateGraphOverlayConfigShape(configuration);
    if (!shapeCheck.Valid) {
        for (const message of shapeCheck.Errors) {
            errors.push(
                new ValidationErrorInfo(
                    'Configuration',
                    `${message} Legacy or invalid GraphOverlay configuration shapes are not read by Canon. Expected canonical shape: ${CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE}.`,
                    configuration ?? null,
                    ValidationErrorType.Failure,
                ),
            );
        }
        return errors;
    }

    if (IsGraphBuildingEnabled(configuration)) {
        const targetGraphIDs = ResolveGraphOverlayTargetGraphIDs(graphID, configuration);
        if (targetGraphIDs.length === 0) {
            errors.push(
                new ValidationErrorInfo(
                    'GraphID',
                    `Graph building is enabled ('GraphOverlay.Enabled: true'), but no target GraphID is configured on ContentSource.GraphID or Configuration.GraphOverlay.TargetGraphs. Expected canonical shape: ${CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE}.`,
                    graphID ?? null,
                    ValidationErrorType.Failure,
                ),
            );
        }
    }

    return errors;
}

/**
 * Server-side `MJ: Content Sources` entity validating `Configuration.GraphOverlay` on new rows and
 * whenever `Configuration` is dirty so only the single canonical shape can be written while
 * unrelated edits (e.g., rename or URL update) on existing rows with legacy shapes still save
 * (Finding 155).
 */
@RegisterClass(BaseEntity, 'MJ: Content Sources')
export class MJContentSourceEntityServer extends MJContentSourceEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const shouldValidateConfiguration =
            !this.IsSaved || this.GetFieldByName('Configuration')?.Dirty === true;
        if (shouldValidateConfiguration) {
            const graphErrors = ValidateContentSourceGraphOverlayConfig(this.GraphID, this.Configuration);
            if (graphErrors.length > 0) {
                result.Errors.push(...graphErrors);
                result.Success = false;
            }
        } else if (this.GetFieldByName('GraphID')?.Dirty === true && IsGraphBuildingEnabled(this.Configuration)) {
            const targetGraphIDs = ResolveGraphOverlayTargetGraphIDs(this.GraphID, this.Configuration);
            if (targetGraphIDs.length === 0) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'GraphID',
                        `Graph building is enabled ('GraphOverlay.Enabled: true'), but no target GraphID is configured on ContentSource.GraphID or Configuration.GraphOverlay.TargetGraphs. Expected canonical shape: ${CANONICAL_CONTENT_SOURCE_GRAPH_OVERLAY_SHAPE}.`,
                        this.GraphID ?? null,
                        ValidationErrorType.Failure,
                    ),
                );
                result.Success = false;
            }
        }
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const authErr = await this.evaluateAuthorityOverlayGuardAsync();
        if (authErr) {
            result.Errors.push(authErr);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const authErr = await this.evaluateAuthorityOverlayGuardAsync();
            if (authErr) {
                const res = new BaseEntityResult();
                res.Success = false;
                res.Type = this.IsSaved ? 'update' : 'create';
                res.StartedAt = new Date();
                res.EndedAt = new Date();
                res.Message = authErr.Message;
                this.ResultHistory.push(res);
                return false;
            }
        }
        return super.Save(options);
    }

    /**
     * Finding 657: writing authority-sensitive `Configuration.GraphOverlay` keys (`SourceTrustTier`,
     * `SourceKind`, `AuthorityTierID`, `AuthorityTier`, `SourceApproverUserID`, `SourceApproverRoleID`)
     * requires a direct person CRUD request from an Owner or a user holding per-graph `Approve` on
     * every target graph (Owner-only if no target graph is configured).
     */
    private async evaluateAuthorityOverlayGuardAsync(): Promise<ValidationErrorInfo | null> {
        const configField = this.GetFieldByName('Configuration');
        const graphIdField = this.GetFieldByName('GraphID');
        const shouldInspectConfig = !this.IsSaved || configField?.Dirty === true;
        if (shouldInspectConfig) {
            const parsedNext = parseGraphOverlayTargetEntries(this.Configuration);
            if (parsedNext.ParseFailed) {
                // Finding 682: NEVER treat unparseable Configuration JSON as "no authority keys" — log & fail closed!
                const errDetail = parsedNext.ErrorMessage ?? 'Malformed JSON';
                LogError(
                    `MJContentSourceEntityServer: refusing save because Configuration JSON cannot be parsed for authority-key inspection: ${errDetail}`,
                );
                return new ValidationErrorInfo(
                    'Configuration',
                    `ContentSource Configuration contains invalid JSON and cannot be validated for GraphOverlay authority keys: ${errDetail}`,
                    this.Configuration,
                    ValidationErrorType.Failure,
                );
            }
        }
        const nextPolicy = ResolveGraphOverlaySourcePolicy(this.Configuration);
        const hasAuthority = hasAnyAuthorityOverlaySetting(nextPolicy, this.Configuration);
        const isCreateWithAuthority = !this.IsSaved && hasAuthority;
        const rawOldConfig = typeof configField?.OldValue === 'string' ? configField.OldValue : null;
        const rawOldGraphId = typeof graphIdField?.OldValue === 'string' ? graphIdField.OldValue : this.GraphID;
        const isUpdateChangingAuthority =
            this.IsSaved &&
            configField?.Dirty === true &&
            didAuthorityOverlayKeysChange(rawOldConfig, this.Configuration);
        const isGraphRetargetWithAuthority =
            this.IsSaved &&
            hasAuthority &&
            (graphIdField?.Dirty === true ||
                (configField?.Dirty === true &&
                    didTargetGraphListChange(rawOldGraphId, rawOldConfig, this.GraphID, this.Configuration)));
        if (!isCreateWithAuthority && !isUpdateChangingAuthority && !isGraphRetargetWithAuthority) {
            return null;
        }

        const fail = (): ValidationErrorInfo =>
            new ValidationErrorInfo(
                'Configuration',
                CONTENT_SOURCE_AUTHORITY_CONFIG_DENIED_MESSAGE,
                this.Configuration,
                ValidationErrorType.Failure,
            );

        if (!ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
            return fail();
        }
        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return fail();
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const targetGraphIds = ResolveGraphOverlayTargetGraphIDs(this.GraphID, this.Configuration);
        if (!provider || !provider.EntityByName?.('MJ: Graph Permissions') || targetGraphIds.length === 0) {
            return fail();
        }
        try {
            const denial = await CheckGraphApproveAuthorization(
                user,
                targetGraphIds,
                provider,
                'requires per-graph Approve permission on this graph',
            );
            return denial ? fail() : null;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(
                `MJContentSourceEntityServer: per-graph Approve check failed closed for graph(s) [${targetGraphIds.join(', ')}]: ${msg}`,
            );
            return fail();
        }
    }
}
