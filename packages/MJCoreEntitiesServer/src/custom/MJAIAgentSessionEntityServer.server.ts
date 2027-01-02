import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    ResolveRLSScopeResourceID,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentSessionEntity } from '@memberjunction/core-entities';
import { FindProtectedSessionConfigChanges, IsTrustedSessionConfigWriteActive } from './sessionConfigGuard';
import { CheckAnonymousOwnershipKeyChange, IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/**
 * Server-side `MJ: AI Agent Sessions` entity.
 *
 * It keeps the **server-authoritative keys** inside `Config` (the janitor's
 * `maxSessionDeadlineIso`, the `identityVerification` state) and the server-only `CloseReason` values (`TimeLimit`,
 * `Idle`, `Janitor`, `Shutdown`) out of the session owner's reach, and keeps an
 * anonymous visitor from re-pointing an existing session's `ConversationID` (the anonymous ownership key —
 * see `CheckAnonymousOwnershipKeyChange`). The
 * owner can legitimately write the row — the `UI` and `Widget Guest` roles hold `CanUpdate` on their
 * own sessions — so the protection has to live at the entity, where the generated CRUD mutations,
 * `StartAgentSession(configJson)` and every other path converge on `Save`.
 *
 * The recording ledger's columns need no subclass: they are protected in metadata
 * (`AllowUpdateAPI=false`, #6010), so an entity save cannot write them and only the ledger's stored
 * procedures do.
 *
 * See {@link FindProtectedSessionConfigChanges} for what is protected and why, and
 * `RunWithTrustedSessionConfigWrites` for how server code opts in.
 *
 * Uses the **synchronous** `Validate()` rather than `ValidateAsync()` on purpose: `Validate()` runs on
 * every save, whereas async validation can be skipped by an option, and a guard that a caller can opt
 * out of is not a guard.
 */
/** The close reasons a session owner may record; every other value is stamped by the server. */
const OWNER_CLOSE_REASONS: ReadonlySet<string> = new Set(['Explicit', 'Error']);

/** Reference and ownership fields verified on create/update for all non-system/non-owner callers (`F-03` / `P1-7`). */
const SESSION_REF_TX_VAR_GUARDED_FIELDS = ['UserID', 'ConversationID', 'LastSessionID'] as const;

function isMetadataProvider(
    provider: IEntityDataProvider | null | undefined
): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return WellKnownUserSource.Instance.IsSystemUser(user);
}

function isSessionSystemOrOwner(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return isServerSystemUser(user) || IsOwnerOrSystemUser(user);
}

function resolveAnonymousSessionScope(actor: UserInfo): { ScopeId: string | null; VisitorKey: string | null } {
    const scopeId =
        ResolveRLSScopeResourceID(actor) ??
        (typeof actor.AnonymousVisitorID === 'string' && actor.AnonymousVisitorID.trim().length > 0
            ? actor.AnonymousVisitorID.trim()
            : null);
    const visitorKey =
        typeof actor.ReturningVisitorContext?.VisitorKey === 'string' &&
        actor.ReturningVisitorContext.VisitorKey.trim().length > 0
            ? actor.ReturningVisitorContext.VisitorKey.trim()
            : null;
    return { ScopeId: scopeId, VisitorKey: visitorKey };
}

function hasUuidReferenceChanged(
    entity: MJAIAgentSessionEntity,
    fieldName: 'ConversationID' | 'LastSessionID',
    currentValue: string
): boolean {
    if (!entity.IsSaved) {
        return true;
    }
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
    if (!field || field.OldValue === undefined) {
        return Boolean(field?.Dirty);
    }
    const oldVal = field.OldValue;
    const oldStr = typeof oldVal === 'string' && oldVal.trim().length > 0 ? oldVal.trim() : null;
    if (oldStr === null) {
        return true;
    }
    return !(IsValidUUID(oldStr) && IsValidUUID(currentValue) && UUIDsEqual(oldStr, currentValue));
}

@RegisterClass(BaseEntity, 'MJ: AI Agent Sessions')
export class MJAIAgentSessionEntityServer extends MJAIAgentSessionEntity {
    private _referencesVerifiedInSave = false;

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const violations = [
            this.checkProtectedConfigKeys(),
            this.checkServerManagedCloseReason(),
            this.checkSessionUserOwnership(),
            CheckAnonymousOwnershipKeyChange(this, 'ConversationID'),
        ].filter((v): v is ValidationErrorInfo => v !== null);
        if (violations.length > 0) {
            result.Errors.push(...violations);
            result.Success = false;
        }
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success || this._referencesVerifiedInSave) {
            return result;
        }
        const violation = await this.verifySessionReferencesForCaller();
        if (violation) {
            result.Errors.push(violation);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const violation = await this.verifySessionReferencesForCaller();
        if (violation) {
            this.recordRefusal(this.IsSaved ? 'update' : 'create', violation.Message);
            return false;
        }

        this._referencesVerifiedInSave = true;
        try {
            return await super.Save(options);
        } finally {
            this._referencesVerifiedInSave = false;
        }
    }

    /**
     * Enforces `P1-7`: for non-System / non-Owner callers, `UserID` on `MJ: AI Agent Sessions`
     * must equal `ContextCurrentUser.ID` on create and update (never spoofable via direct write,
     * pre-save overwrite, or transaction variable).
     */
    private checkSessionUserOwnership(): ValidationErrorInfo | null {
        const actor = this.ContextCurrentUser;
        if (isSessionSystemOrOwner(actor)) {
            return null;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const isDatabaseProvider = provider?.ProviderType === 'Database';
        if (IsSetByTransactionVariable(this, ['UserID'])) {
            return new ValidationErrorInfo(
                'UserID',
                'UserID on MJ: AI Agent Sessions cannot be assigned via transaction variables.',
                null,
                ValidationErrorType.Failure
            );
        }
        if (!actor?.ID) {
            if (isDatabaseProvider) {
                return new ValidationErrorInfo(
                    'UserID',
                    'Authenticated user context is required to save an AI Agent Session.',
                    this.UserID ?? null,
                    ValidationErrorType.Failure
                );
            }
            return null;
        }
        const userField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('UserID') : null;
        const oldOwner =
            typeof userField?.OldValue === 'string' && userField.OldValue.trim().length > 0
                ? userField.OldValue.trim()
                : null;
        const curOwner =
            typeof this.UserID === 'string' && this.UserID.trim().length > 0
                ? this.UserID.trim()
                : null;
        if (oldOwner && !UUIDsEqual(oldOwner, actor.ID)) {
            return new ValidationErrorInfo(
                'UserID',
                'You can only modify AI Agent Sessions that you own.',
                this.UserID ?? null,
                ValidationErrorType.Failure
            );
        }
        if (curOwner && !UUIDsEqual(curOwner, actor.ID)) {
            return new ValidationErrorInfo(
                'UserID',
                'An AI Agent Session UserID must match the current authenticated user.',
                this.UserID ?? null,
                ValidationErrorType.Failure
            );
        }
        if (isDatabaseProvider && !curOwner) {
            return new ValidationErrorInfo(
                'UserID',
                'An AI Agent Session UserID must match the current authenticated user.',
                this.UserID ?? null,
                ValidationErrorType.Failure
            );
        }
        return null;
    }

    /**
     * Enforces `F-03` & `P1-7`: for all non-system/non-owner callers on a database provider,
     * verifies `UserID === actor.ID` and that any `ConversationID` or `LastSessionID` attached on
     * create or changed on update belongs to `ContextCurrentUser` (including anonymous session
     * scope isolation via `ExternalID` / `VisitorKey`), preventing cross-user and cross-guest
     * session hijacking.
     */
    private async verifySessionReferencesForCaller(): Promise<ValidationErrorInfo | null> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType !== 'Database') {
            return null;
        }
        const actor = this.ContextCurrentUser;
        if (isSessionSystemOrOwner(actor)) {
            return null;
        }
        if (IsSetByTransactionVariable(this, SESSION_REF_TX_VAR_GUARDED_FIELDS)) {
            return new ValidationErrorInfo(
                'ConversationID',
                'UserID, ConversationID, and LastSessionID on MJ: AI Agent Sessions cannot be assigned via transaction variables.',
                null,
                ValidationErrorType.Failure
            );
        }

        const userViolation = this.checkSessionUserOwnership();
        if (userViolation) {
            return userViolation;
        }

        const convId = typeof this.ConversationID === 'string' ? this.ConversationID.trim() : '';
        if (convId.length > 0 && hasUuidReferenceChanged(this, 'ConversationID', convId)) {
            const convViolation = await this.verifyConversationOwnership(provider, actor, convId);
            if (convViolation) {
                return convViolation;
            }
        }

        const lastSessionId = typeof this.LastSessionID === 'string' ? this.LastSessionID.trim() : '';
        if (lastSessionId.length > 0 && hasUuidReferenceChanged(this, 'LastSessionID', lastSessionId)) {
            const lastSessionViolation = await this.verifyLastSessionOwnership(provider, actor, lastSessionId);
            if (lastSessionViolation) {
                return lastSessionViolation;
            }
        }

        return null;
    }

    private async verifyConversationOwnership(
        provider: IMetadataProvider,
        actor: UserInfo | undefined,
        conversationId: string
    ): Promise<ValidationErrorInfo | null> {
        if (!actor?.ID) {
            return new ValidationErrorInfo(
                'ConversationID',
                'Authenticated user context is required to link a session to a conversation.',
                conversationId,
                ValidationErrorType.Failure
            );
        }
        if (!IsValidUUID(conversationId)) {
            return new ValidationErrorInfo(
                'ConversationID',
                'ConversationID must be a valid UUID.',
                conversationId,
                ValidationErrorType.Failure
            );
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<{
                ID?: string;
                UserID?: string | null;
                ExternalID?: string | null;
                VisitorKey?: string | null;
            }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID='${EscapeSQLString(conversationId)}'`,
                    Fields: ['ID', 'UserID', 'ExternalID', 'VisitorKey'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                actor
            );
            if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
                return new ValidationErrorInfo(
                    'ConversationID',
                    'You do not have access to the specified ConversationID.',
                    conversationId,
                    ValidationErrorType.Failure
                );
            }
            const row = res.Results[0];
            if (!row?.ID || !UUIDsEqual(row.ID, conversationId)) {
                return new ValidationErrorInfo(
                    'ConversationID',
                    'You do not have access to the specified ConversationID.',
                    conversationId,
                    ValidationErrorType.Failure
                );
            }
            if (!row.UserID || !UUIDsEqual(row.UserID, actor.ID)) {
                return new ValidationErrorInfo(
                    'ConversationID',
                    'An AI Agent Session can only be linked to a conversation that you own.',
                    conversationId,
                    ValidationErrorType.Failure
                );
            }
            if (IsAnonymousPrincipal(actor)) {
                const { ScopeId, VisitorKey } = resolveAnonymousSessionScope(actor);
                if (!ScopeId && !VisitorKey) {
                    return new ValidationErrorInfo(
                        'ConversationID',
                        'An anonymous session requires a verified session scope to link to a conversation.',
                        conversationId,
                        ValidationErrorType.Failure
                    );
                }
                const convExternal =
                    typeof row.ExternalID === 'string' && row.ExternalID.trim().length > 0
                        ? row.ExternalID.trim()
                        : null;
                const convVisitorKey =
                    typeof row.VisitorKey === 'string' && row.VisitorKey.trim().length > 0
                        ? row.VisitorKey.trim()
                        : null;
                const matchesExternal = Boolean(ScopeId && convExternal && convExternal === ScopeId);
                const matchesVisitorKey = Boolean(VisitorKey && convVisitorKey && convVisitorKey === VisitorKey);
                if (!matchesExternal && !matchesVisitorKey) {
                    return new ValidationErrorInfo(
                        'ConversationID',
                        'An anonymous AI Agent Session can only be linked to a conversation matching your anonymous session scope.',
                        conversationId,
                        ValidationErrorType.Failure
                    );
                }
            }
            return null;
        } catch (error) {
            LogError(
                `MJAIAgentSessionEntityServer: failed verifying ConversationID ${conversationId} for user ${actor.ID}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return new ValidationErrorInfo(
                'ConversationID',
                'Unable to verify ownership of the specified ConversationID.',
                conversationId,
                ValidationErrorType.Failure
            );
        }
    }

    private async verifyLastSessionOwnership(
        provider: IMetadataProvider,
        actor: UserInfo | undefined,
        lastSessionId: string
    ): Promise<ValidationErrorInfo | null> {
        if (!actor?.ID) {
            return new ValidationErrorInfo(
                'LastSessionID',
                'Authenticated user context is required to chain LastSessionID.',
                lastSessionId,
                ValidationErrorType.Failure
            );
        }
        if (!IsValidUUID(lastSessionId)) {
            return new ValidationErrorInfo(
                'LastSessionID',
                'LastSessionID must be a valid UUID.',
                lastSessionId,
                ValidationErrorType.Failure
            );
        }
        if (this.ID && IsValidUUID(this.ID) && UUIDsEqual(lastSessionId, this.ID)) {
            return new ValidationErrorInfo(
                'LastSessionID',
                'A session cannot reference itself as LastSessionID.',
                lastSessionId,
                ValidationErrorType.Failure
            );
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<{ ID?: string; UserID?: string | null; ConversationID?: string | null }>(
                {
                    EntityName: 'MJ: AI Agent Sessions',
                    ExtraFilter: `ID='${EscapeSQLString(lastSessionId)}'`,
                    Fields: ['ID', 'UserID', 'ConversationID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                actor
            );
            if (!res.Success || !Array.isArray(res.Results) || res.Results.length === 0) {
                return new ValidationErrorInfo(
                    'LastSessionID',
                    'You do not have access to the specified LastSessionID.',
                    lastSessionId,
                    ValidationErrorType.Failure
                );
            }
            const row = res.Results[0];
            if (!row?.ID || !UUIDsEqual(row.ID, lastSessionId) || !row.UserID || !UUIDsEqual(row.UserID, actor.ID)) {
                return new ValidationErrorInfo(
                    'LastSessionID',
                    'LastSessionID must reference a session that you own.',
                    lastSessionId,
                    ValidationErrorType.Failure
                );
            }
            if (IsAnonymousPrincipal(actor)) {
                const priorConvId = typeof row.ConversationID === 'string' ? row.ConversationID.trim() : '';
                if (!priorConvId || !IsValidUUID(priorConvId)) {
                    return new ValidationErrorInfo(
                        'LastSessionID',
                        'LastSessionID must reference a session scoped to your anonymous conversation.',
                        lastSessionId,
                        ValidationErrorType.Failure
                    );
                }
                const convViolation = await this.verifyConversationOwnership(provider, actor, priorConvId);
                if (convViolation) {
                    return new ValidationErrorInfo(
                        'LastSessionID',
                        'LastSessionID must reference a session matching your anonymous session scope.',
                        lastSessionId,
                        ValidationErrorType.Failure
                    );
                }
            }
            return null;
        } catch (error) {
            LogError(
                `MJAIAgentSessionEntityServer: failed verifying LastSessionID ${lastSessionId} for user ${actor.ID}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return new ValidationErrorInfo(
                'LastSessionID',
                'Unable to verify ownership of the specified LastSessionID.',
                lastSessionId,
                ValidationErrorType.Failure
            );
        }
    }

    private recordRefusal(type: 'create' | 'update', message: string): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }

    /**
     * Returns a refusal when an untrusted save writes or overwrites a server-only `CloseReason`, else null. The owner may
     * close their own row as `Explicit` or `Error`; `TimeLimit` is stamped only after `SessionManager.CloseSession`
     * verifies it against the stored deadline, and `Idle`, `Janitor` and `Shutdown` belong to the janitor and the
     * host. A stamped server-only reason is the record of how the session ended, so the owner cannot replace it either.
     * Server code that stamps them saves inside `RunWithTrustedSessionConfigWrites`.
     */
    private checkServerManagedCloseReason(): ValidationErrorInfo | null {
        const field = this.GetFieldByName('CloseReason');
        if (IsTrustedSessionConfigWriteActive() || !field?.Dirty) {
            return null;
        }
        const previous = typeof field.OldValue === 'string' ? field.OldValue : null;
        const serverOnly = [this.CloseReason, previous].find((reason) => reason !== null && !OWNER_CLOSE_REASONS.has(reason));
        if (serverOnly === undefined) {
            return null;
        }
        return new ValidationErrorInfo(
            'CloseReason',
            `CloseReason '${serverOnly}' is server-managed; a session owner can close a session only as Explicit or Error, and cannot change a reason the server recorded.`,
            this.CloseReason,
            ValidationErrorType.Failure,
        );
    }

    /** Returns a refusal when an untrusted save changes a protected `Config` key, else null. */
    private checkProtectedConfigKeys(): ValidationErrorInfo | null {
        if (IsTrustedSessionConfigWriteActive()) {
            return null;
        }
        const configField = this.GetFieldByName('Config');
        if (!configField) {
            return null;
        }
        // A 'Use' transaction variable writes its field at submit, after this comparison: on Config its value is unknown
        // here, and on ID the update (and this Config) lands on another session than the one compared against.
        if (IsSetByTransactionVariable(this, ['Config', 'ID'])) {
            return new ValidationErrorInfo(
                'Config',
                'Config is server-managed in part, so neither it nor the row it is written to can come from a transaction variable.',
                null,
                ValidationErrorType.Failure,
            );
        }
        // A saved record is compared against what was loaded; a new record against nothing. For a
        // saved record whose Config was not touched there is nothing to compare.
        if (this.IsSaved && !configField.Dirty) {
            return null;
        }
        const previous = this.IsSaved && typeof configField.OldValue === 'string' ? configField.OldValue : null;
        const changed = FindProtectedSessionConfigChanges(previous, this.Config_);
        if (changed.length === 0) {
            return null;
        }
        return new ValidationErrorInfo(
            'Config',
            `Config keys [${changed.join(', ')}] are server-managed and cannot be set by the session owner.`,
            null,
            ValidationErrorType.Failure,
        );
    }
}
