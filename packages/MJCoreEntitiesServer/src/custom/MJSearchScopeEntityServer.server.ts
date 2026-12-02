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

type ParsedScopeConfigResult =
    | { readonly Status: 'empty'; readonly Value: null }
    | { readonly Status: 'ok'; readonly Value: Record<string, unknown> }
    | { readonly Status: 'invalid'; readonly Error: string };

function parseScopeConfigObject(raw: unknown): ParsedScopeConfigResult {
    if (raw === null || raw === undefined) {
        return { Status: 'empty', Value: null };
    }
    if (typeof raw !== 'string') {
        return { Status: 'invalid', Error: `ScopeConfig must be a JSON object string (received ${typeof raw}).` };
    }
    if (raw.trim().length === 0) {
        return { Status: 'empty', Value: null };
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Status: 'invalid', Error: 'ScopeConfig JSON must be a JSON object.' };
        }
        return { Status: 'ok', Value: parsed as Record<string, unknown> };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return { Status: 'invalid', Error: msg };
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
        // Finding 447: never silently overwrite corrupt non-empty ScopeConfig JSON — log and refuse.
        const nextParsed = parseScopeConfigObject(this.ScopeConfig);
        if (nextParsed.Status === 'invalid') {
            const msg = `Invalid ScopeConfig JSON: ${nextParsed.Error}`;
            LogError(`MJSearchScopeEntityServer: refusing Save for scope '${this.ID || this.Name}' — ${msg}`);
            return this.refuseSave(msg);
        }

        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const legacyError = await this.evaluateLegacyGraphNamesErrorAsync();
            if (legacyError) {
                return this.refuseSave(legacyError.Message);
            }
        }

        // Preserve hasGovernedGraphRows: true if stored ScopeConfig had it set so callers
        // cannot clear the retirement marker and resurrect legacy graphNames.
        const markerErr = this.preserveGovernedGraphRowsMarker();
        if (markerErr) {
            return this.refuseSave(markerErr);
        }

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

    private preserveGovernedGraphRowsMarker(): string | null {
        if (!this.IsSaved) {
            return null;
        }
        const configField = this.GetFieldByName('ScopeConfig');
        if (!configField?.Dirty) {
            return null;
        }
        const storedParsed = parseScopeConfigObject(configField.OldValue);
        if (storedParsed.Status === 'invalid') {
            LogError(`MJSearchScopeEntityServer: stored ScopeConfig JSON on scope '${this.ID || this.Name}' is invalid: ${storedParsed.Error}`);
            return null;
        }
        if (storedParsed.Value?.[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] !== true) {
            return null;
        }
        const nextParsed = parseScopeConfigObject(this.ScopeConfig);
        if (nextParsed.Status === 'invalid') {
            const msg = `Invalid ScopeConfig JSON: ${nextParsed.Error}`;
            LogError(`MJSearchScopeEntityServer: refusing Save while preserving governed marker on scope '${this.ID || this.Name}' — ${msg}`);
            return msg;
        }
        const nextObj: Record<string, unknown> = nextParsed.Status === 'ok' ? { ...nextParsed.Value } : {};
        if (nextObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] !== true) {
            nextObj[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] = true;
            this.ScopeConfig = JSON.stringify(nextObj);
        }
        return null;
    }

    private async evaluateLegacyGraphNamesErrorAsync(): Promise<ValidationErrorInfo | null> {
        const nextParsed = parseScopeConfigObject(this.ScopeConfig);
        if (nextParsed.Status === 'invalid') {
            const msg = `Invalid ScopeConfig JSON: ${nextParsed.Error}`;
            LogError(`MJSearchScopeEntityServer: validation failed on scope '${this.ID || this.Name}' — ${msg}`);
            return new ValidationErrorInfo(
                'ScopeConfig',
                msg,
                this.ScopeConfig,
                ValidationErrorType.Failure,
            );
        }
        const nextConfig = nextParsed.Value;
        if (!hasLegacyGraphNamesKey(nextConfig)) {
            return null;
        }
        const configField = this.GetFieldByName('ScopeConfig');
        const storedParsed = this.IsSaved ? parseScopeConfigObject(configField?.OldValue) : { Status: 'empty' as const, Value: null };
        if (storedParsed.Status === 'invalid') {
            LogError(`MJSearchScopeEntityServer: stored ScopeConfig JSON on scope '${this.ID || this.Name}' is invalid: ${storedParsed.Error}`);
        }
        const storedConfig = storedParsed.Status === 'ok' ? storedParsed.Value : null;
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
        // Finding 473: fail closed whenever the governed-row count check cannot run or fails.
        if (this.IsSaved && this.ID) {
            const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
            if (!provider || provider.ProviderType !== 'Database' || !provider.EntityByName(SEARCH_SCOPE_GRAPHS_ENTITY)) {
                const msg =
                    'Cannot verify governed MJ: Search Scope Graphs rows for this search scope; refusing legacy ScopeConfig.graphNames update.';
                LogError(`MJSearchScopeEntityServer: ${msg} (scope '${this.ID}')`);
                return new ValidationErrorInfo(
                    'ScopeConfig',
                    msg,
                    this.ScopeConfig,
                    ValidationErrorType.Failure,
                );
            }
            try {
                const systemUser =
                    (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? this.ContextCurrentUser;
                if (!systemUser) {
                    const msg =
                        'Cannot resolve user context to verify governed MJ: Search Scope Graphs rows; refusing legacy ScopeConfig.graphNames update.';
                    LogError(`MJSearchScopeEntityServer: ${msg} (scope '${this.ID}')`);
                    return new ValidationErrorInfo(
                        'ScopeConfig',
                        msg,
                        this.ScopeConfig,
                        ValidationErrorType.Failure,
                    );
                }
                const countRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
                    {
                        EntityName: SEARCH_SCOPE_GRAPHS_ENTITY,
                        ExtraFilter: `[SearchScopeID] = '${EscapeSQLString(this.ID)}'`,
                        ResultType: 'count_only',
                        BypassCache: true,
                    },
                    systemUser,
                );
                if (!countRes.Success || typeof countRes.TotalRowCount !== 'number' || !Number.isFinite(countRes.TotalRowCount)) {
                    const errDetail = countRes.ErrorMessage || 'invalid TotalRowCount';
                    LogError(`MJSearchScopeEntityServer: governed-row count query failed for scope '${this.ID}'; failing closed: ${errDetail}`);
                    return new ValidationErrorInfo(
                        'ScopeConfig',
                        'Cannot verify governed MJ: Search Scope Graphs rows for this search scope; refusing legacy ScopeConfig.graphNames update.',
                        this.ScopeConfig,
                        ValidationErrorType.Failure,
                    );
                }
                if (countRes.TotalRowCount > 0) {
                    return new ValidationErrorInfo(
                        'ScopeConfig',
                        'Legacy ScopeConfig.graphNames cannot be set on a search scope that has governed MJ: Search Scope Graphs rows. Manage graph bindings through MJ: Search Scope Graphs instead.',
                        this.ScopeConfig,
                        ValidationErrorType.Failure,
                    );
                }
            } catch (err: unknown) {
                const errDetail = err instanceof Error ? err.message : String(err);
                LogError(`MJSearchScopeEntityServer: governed-row count query threw for scope '${this.ID}'; failing closed: ${errDetail}`);
                return new ValidationErrorInfo(
                    'ScopeConfig',
                    'Cannot verify governed MJ: Search Scope Graphs rows for this search scope; refusing legacy ScopeConfig.graphNames update.',
                    this.ScopeConfig,
                    ValidationErrorType.Failure,
                );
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
