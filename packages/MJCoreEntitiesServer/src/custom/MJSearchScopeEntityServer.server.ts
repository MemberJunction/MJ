import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    LogStatus,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJSearchScopeEntity,
    MJSearchScopePermissionEntity,
    SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY,
} from '@memberjunction/core-entities';

const SEARCH_SCOPE_GRAPHS_ENTITY = 'MJ: Search Scope Graphs';

function isMetadataProvider(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

function parseScopeConfigObject(raw: unknown): Record<string, unknown> | null {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

function hasLegacyGraphNamesKey(config: Record<string, unknown> | null): boolean {
    if (!config || !Object.prototype.hasOwnProperty.call(config, 'graphNames')) {
        return false;
    }
    const val = config['graphNames'];
    if (val === null || val === undefined) {
        return false;
    }
    if (Array.isArray(val)) {
        return val.length > 0;
    }
    return true;
}

/**
 * Server-side extension of MJSearchScopeEntity that:
 * 1. Auto-grants the creating user Manage-level permission on a freshly-created scope.
 * 2. Finding 432: permanently enforces retirement of legacy `ScopeConfig.graphNames` once a scope
 *    has ever had a governed `MJ: Search Scope Graphs` row (`hasGovernedGraphRows: true` in
 *    `ScopeConfig`, or existing rows in `MJ: Search Scope Graphs`). Refuses any save that writes
 *    `ScopeConfig.graphNames` on such a scope and preserves `hasGovernedGraphRows: true` once set.
 */
@RegisterClass(BaseEntity, 'MJ: Search Scopes')
export class MJSearchScopeEntityServer extends MJSearchScopeEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const legacyError = await this.evaluateLegacyGraphNamesErrorAsync();
        if (legacyError) {
            result.Errors.push(legacyError);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const legacyError = await this.evaluateLegacyGraphNamesErrorAsync();
            if (legacyError) {
                return this.refuseSave(legacyError.Message);
            }
        }

        // Preserve hasGovernedGraphRows: true if stored ScopeConfig had it set so callers
        // cannot clear the retirement marker and resurrect legacy graphNames.
        this.preserveGovernedGraphRowsMarker();

        const isNewRecord = !this.IsSaved;
        const saved = await super.Save(options);
        if (!saved || !isNewRecord) {
            return saved;
        }

        // Best-effort auto-grant. Don't fail the scope save if this fails.
        try {
            const md = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            const ctxUser = this.ContextCurrentUser;
            if (!md || !ctxUser?.ID) {
                LogError(`MJSearchScopeEntityServer: cannot auto-grant permission on scope ${this.ID} — no ContextCurrentUser or provider.`);
                return saved;
            }
            const perm = await md.GetEntityObject<MJSearchScopePermissionEntity>(
                'MJ: Search Scope Permissions',
                ctxUser,
            );
            perm.NewRecord();
            perm.SearchScopeID = this.ID;
            perm.UserID = ctxUser.ID;
            perm.RoleID = null;
            perm.PermissionLevel = 'Manage';
            const permSaved = await perm.Save();
            if (permSaved) {
                LogStatus(`MJSearchScopeEntityServer: auto-granted Manage on scope '${this.Name}' (${this.ID}) to user '${ctxUser.Name}' (${ctxUser.ID}).`);
            } else {
                LogError(`MJSearchScopeEntityServer: auto-grant Save returned false for scope ${this.ID}: ${perm.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJSearchScopeEntityServer: auto-grant threw for scope ${this.ID}: ${msg}`);
        }

        return saved;
    }

    private preserveGovernedGraphRowsMarker(): void {
        if (!this.IsSaved) {
            return;
        }
        const configField = this.GetFieldByName('ScopeConfig');
        if (!configField?.Dirty) {
            return;
        }
        const storedObj = parseScopeConfigObject(configField.OldValue);
        if (storedObj?.[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] !== true) {
            return;
        }
        const nextObj = parseScopeConfigObject(this.ScopeConfig) ?? {};
        if (nextObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] !== true) {
            nextObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] = true;
            this.ScopeConfig = JSON.stringify(nextObj);
        }
    }

    private async evaluateLegacyGraphNamesErrorAsync(): Promise<ValidationErrorInfo | null> {
        const nextConfig = parseScopeConfigObject(this.ScopeConfig);
        if (!hasLegacyGraphNamesKey(nextConfig)) {
            return null;
        }
        const configField = this.GetFieldByName('ScopeConfig');
        const storedConfig = this.IsSaved ? parseScopeConfigObject(configField?.OldValue) : null;
        const markedGoverned =
            nextConfig?.[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] === true ||
            storedConfig?.[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] === true;

        if (markedGoverned) {
            return new ValidationErrorInfo(
                'ScopeConfig',
                'Legacy ScopeConfig.graphNames cannot be set on a search scope that has used governed MJ: Search Scope Graphs rows. Manage graph bindings through MJ: Search Scope Graphs instead.',
                this.ScopeConfig,
                ValidationErrorType.Failure,
            );
        }

        // Also guard scopes that already have governed rows created prior to the marker (Finding 432).
        if (this.IsSaved && this.ID) {
            const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            if (provider && provider.ProviderType === 'Database' && provider.EntityByName(SEARCH_SCOPE_GRAPHS_ENTITY)) {
                const systemUser =
                    (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? this.ContextCurrentUser;
                const countRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
                    {
                        EntityName: SEARCH_SCOPE_GRAPHS_ENTITY,
                        ExtraFilter: `[SearchScopeID] = '${EscapeSQLString(this.ID)}'`,
                        ResultType: 'count_only',
                        BypassCache: true,
                    },
                    systemUser,
                );
                if (!countRes.Success || countRes.TotalRowCount > 0) {
                    return new ValidationErrorInfo(
                        'ScopeConfig',
                        'Legacy ScopeConfig.graphNames cannot be set on a search scope that has governed MJ: Search Scope Graphs rows. Manage graph bindings through MJ: Search Scope Graphs instead.',
                        this.ScopeConfig,
                        ValidationErrorType.Failure,
                    );
                }
            }
        }
        return null;
    }

    private refuseSave(message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = this.IsSaved ? 'update' : 'create';
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
