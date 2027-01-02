import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    ResolveRLSScopeResourceID,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentSessionBridgeEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { MarkInternalConversationSecurityQuery } from './ConversationReadSecurityHook';
import {
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    ProtectedRowDecision,
    ReadProtectedRowStringField,
    ResolveProtectedHookProvider,
} from './ProtectedEntityReadHookHelper';

export const AI_AGENT_SESSION_BRIDGES_ENTITY_NAME = 'MJ: AI Agent Session Bridges';
const AI_AGENT_SESSIONS_ENTITY_NAME = 'MJ: AI Agent Sessions';
const CONVERSATIONS_ENTITY_NAME = 'MJ: Conversations';

/** Maximum unique AgentSessionIDs checked per batched ownership verification chunk. */
const SESSION_BRIDGE_VERIFY_CHUNK_SIZE = 200;

/** Fields on `MJ: AI Agent Session Bridges` that non-owner callers may not target with `'Use'` transaction variables. */
const SESSION_BRIDGE_TX_VAR_GUARDED_FIELDS = ['ID', 'AgentSessionID'] as const;

/** Bridge statuses that are terminal (the connection is over). */
const TERMINAL_BRIDGE_STATUSES: ReadonlySet<string> = new Set<string>(['Disconnected', 'Failed']);

function isMetadataProvider(
    provider: IEntityDataProvider | null | undefined
): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isSystemOrOwnerUser(user: UserInfo | null | undefined): boolean {
    if (!user || IsAnonymousPrincipal(user)) {
        return false;
    }
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    return IsOwnerOrSystemUser(user);
}

function resolveAnonymousBridgeScope(user: UserInfo): { ScopeId: string | null; VisitorKey: string | null } {
    const scopeId =
        ResolveRLSScopeResourceID(user) ??
        (typeof user.AnonymousVisitorID === 'string' && user.AnonymousVisitorID.trim().length > 0
            ? user.AnonymousVisitorID.trim()
            : null);
    const visitorKey =
        typeof user.ReturningVisitorContext?.VisitorKey === 'string' &&
        user.ReturningVisitorContext.VisitorKey.trim().length > 0
            ? user.ReturningVisitorContext.VisitorKey.trim()
            : null;
    return { ScopeId: scopeId, VisitorKey: visitorKey };
}

async function loadScopedAnonymousConversationIds(
    conversationIds: readonly string[],
    contextUser: UserInfo,
    lookupUser: UserInfo,
    provider: IMetadataProvider,
    scopeId: string | null,
    visitorKey: string | null
): Promise<UUIDSet | null> {
    const validConvIds = Array.from(new Set(conversationIds.filter((id) => IsValidUUID(id))));
    const matching = new UUIDSet();
    if (validConvIds.length === 0) {
        return matching;
    }
    const batchParams: RunViewParams[] = [];
    for (let offset = 0; offset < validConvIds.length; offset += SESSION_BRIDGE_VERIFY_CHUNK_SIZE) {
        const chunk = validConvIds.slice(offset, offset + SESSION_BRIDGE_VERIFY_CHUNK_SIZE);
        const queryParams: RunViewParams = {
            EntityName: CONVERSATIONS_ENTITY_NAME,
            ExtraFilter: `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID', 'UserID', 'ExternalID', 'VisitorKey'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
        };
        MarkInternalConversationSecurityQuery(queryParams);
        batchParams.push(queryParams);
    }
    const results = await RunView.FromMetadataProvider(provider).RunViews<{
        ID?: string;
        UserID?: string | null;
        ExternalID?: string | null;
        VisitorKey?: string | null;
    }>(batchParams, lookupUser);
    if (!Array.isArray(results) || results.length !== batchParams.length) {
        LogError('MJAIAgentSessionBridgeEntityServer: anonymous conversation scope RunViews length mismatch; failing closed.');
        return null;
    }
    for (const res of results) {
        if (!res?.Success || !Array.isArray(res.Results)) {
            LogError(
                `MJAIAgentSessionBridgeEntityServer: anonymous conversation scope verification failed; failing closed: ${
                    res?.ErrorMessage ?? 'unknown error'
                }`
            );
            return null;
        }
        for (const conv of res.Results) {
            if (!conv?.ID || !conv.UserID || !UUIDsEqual(conv.UserID, contextUser.ID)) {
                continue;
            }
            const convExternal =
                typeof conv.ExternalID === 'string' && conv.ExternalID.trim().length > 0
                    ? conv.ExternalID.trim()
                    : null;
            const convVisitorKey =
                typeof conv.VisitorKey === 'string' && conv.VisitorKey.trim().length > 0
                    ? conv.VisitorKey.trim()
                    : null;
            const matchesExternal = Boolean(scopeId && convExternal && convExternal === scopeId);
            const matchesVisitorKey = Boolean(visitorKey && convVisitorKey && convVisitorKey === visitorKey);
            if (matchesExternal || matchesVisitorKey) {
                matching.Add(conv.ID);
            }
        }
    }
    return matching;
}

async function resolveSessionLookupUser(provider: IMetadataProvider, fallbackActor: UserInfo): Promise<UserInfo> {
    return (
        (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
        UserCache.Instance.GetSystemUser() ??
        fallbackActor
    );
}

async function loadOwnedSessionIds(
    sessionIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<UUIDSet | null> {
    const validIds = Array.from(new Set(sessionIds.filter((id) => IsValidUUID(id))));
    const owned = new UUIDSet();
    if (validIds.length === 0) {
        return owned;
    }
    const isAnon = IsAnonymousPrincipal(contextUser);
    const anonScope = isAnon ? resolveAnonymousBridgeScope(contextUser) : { ScopeId: null, VisitorKey: null };
    if (isAnon && !anonScope.ScopeId && !anonScope.VisitorKey) {
        return owned;
    }

    const lookupUser = await resolveSessionLookupUser(provider, contextUser);
    const batchParams: RunViewParams[] = [];
    for (let offset = 0; offset < validIds.length; offset += SESSION_BRIDGE_VERIFY_CHUNK_SIZE) {
        const chunk = validIds.slice(offset, offset + SESSION_BRIDGE_VERIFY_CHUNK_SIZE);
        batchParams.push({
            EntityName: AI_AGENT_SESSIONS_ENTITY_NAME,
            ExtraFilter: `ID IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID', 'UserID', 'ConversationID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
        });
    }
    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews<{
            ID?: string;
            UserID?: string | null;
            ConversationID?: string | null;
        }>(batchParams, lookupUser);
        if (!Array.isArray(results) || results.length !== batchParams.length) {
            LogError('MJAIAgentSessionBridgeEntityServer: session ownership RunViews length mismatch; failing closed.');
            return null;
        }
        const anonCandidates: Array<{ SessionId: string; ConversationId: string }> = [];
        for (const res of results) {
            if (!res?.Success || !Array.isArray(res.Results)) {
                LogError(
                    `MJAIAgentSessionBridgeEntityServer: session ownership verification failed; failing closed: ${
                        res?.ErrorMessage ?? 'unknown error'
                    }`
                );
                return null;
            }
            for (const row of res.Results) {
                if (!row?.ID || !row.UserID || !UUIDsEqual(row.UserID, contextUser.ID)) {
                    continue;
                }
                if (!isAnon) {
                    owned.Add(row.ID);
                    continue;
                }
                const convId = typeof row.ConversationID === 'string' ? row.ConversationID.trim() : '';
                if (convId && IsValidUUID(convId)) {
                    anonCandidates.push({ SessionId: row.ID, ConversationId: convId });
                }
            }
        }
        if (isAnon && anonCandidates.length > 0) {
            const matchingConvs = await loadScopedAnonymousConversationIds(
                anonCandidates.map((c) => c.ConversationId),
                contextUser,
                lookupUser,
                provider,
                anonScope.ScopeId,
                anonScope.VisitorKey
            );
            if (!matchingConvs) {
                return null;
            }
            for (const candidate of anonCandidates) {
                if (matchingConvs.Has(candidate.ConversationId)) {
                    owned.Add(candidate.SessionId);
                }
            }
        }
        return owned;
    } catch (error) {
        LogError(
            `MJAIAgentSessionBridgeEntityServer: session ownership verification threw; failing closed: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return null;
    }
}

/**
 * Evaluates row-level ownership visibility for `MJ: AI Agent Session Bridges` (`F-09`).
 * Non-System, non-Owner callers may only read bridges attached to an `MJ: AI Agent Sessions`
 * row they own (`AIAgentSession.UserID === contextUser.ID`).
 */
export async function EvaluateAIAgentSessionBridgeRows(
    rows: readonly unknown[],
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider
): Promise<ProtectedRowDecision[]> {
    if (rows.length === 0) {
        return [];
    }
    if (isSystemOrOwnerUser(contextUser)) {
        return rows.map(() => ({ Action: 'Keep' }));
    }
    if (!contextUser?.ID) {
        return rows.map(() => ({ Action: 'Drop' }));
    }

    const sessionIds: string[] = [];
    const rowSessionIds: Array<string | null> = [];
    for (const row of rows) {
        const sid = ReadProtectedRowStringField(row, 'AgentSessionID');
        if (sid && IsValidUUID(sid)) {
            sessionIds.push(sid);
            rowSessionIds.push(sid);
        } else {
            rowSessionIds.push(null);
        }
    }

    const ownedSessions = await loadOwnedSessionIds(sessionIds, contextUser, provider);
    return rowSessionIds.map((sid) =>
        sid && ownedSessions && ownedSessions.Has(sid) ? { Action: 'Keep' } : { Action: 'Drop' }
    );
}

const sessionBridgeReadHooks = CreateProtectedEntityReadHooks({
    EntityName: AI_AGENT_SESSION_BRIDGES_ENTITY_NAME,
    LogTag: 'MJAIAgentSessionBridgeEntityServer',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'AgentSessionID'],
    EvaluateRows: EvaluateAIAgentSessionBridgeRows,
});

export const AIAgentSessionBridgePreRunViewHook = sessionBridgeReadHooks.PreRunViewHook;
export const AIAgentSessionBridgePostRunViewHook = sessionBridgeReadHooks.PostRunViewHook;

/** Single-record read checker for GraphQL `MJAIAgentSessionBridge(ID)`. */
export async function CheckSingleAIAgentSessionBridgeReadAccess(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    _entityName: string,
    record: Record<string, unknown>
): Promise<boolean> {
    if (isSystemOrOwnerUser(contextUser)) {
        return true;
    }
    const resolvedProvider = ResolveProtectedHookProvider(provider, contextUser);
    if (!resolvedProvider) {
        return false;
    }
    const decisions = await EvaluateAIAgentSessionBridgeRows(
        [record],
        { EntityName: AI_AGENT_SESSION_BRIDGES_ENTITY_NAME },
        contextUser,
        resolvedProvider
    );
    return decisions[0]?.Action === 'Keep';
}

/** Registers `PreRunView`, `PostRunView`, `PostRunViewProtectedEntity`, and single-record checker for `MJ: AI Agent Session Bridges`. Idempotent. */
export function EnsureAIAgentSessionBridgeReadHookRegistered(): void {
    sessionBridgeReadHooks.EnsureRegistered();
    RegisterEntitySingleRecordReadChecker(
        AI_AGENT_SESSION_BRIDGES_ENTITY_NAME,
        CheckSingleAIAgentSessionBridgeReadAccess
    );
}

EnsureAIAgentSessionBridgeReadHookRegistered();

/**
 * Server-side `MJ: AI Agent Session Bridges` entity. The session IS the existing `AIAgentSession`;
 * this row is the transport attachment (lifecycle state machine in §7 of the architecture doc).
 *
 * The single-column value lists (`Direction`, `JoinMethod`, `TurnMode`, `Status`, `CloseReason`)
 * are already enforced by table CHECK constraints + the generated sync validator, so this server
 * focuses on **CROSS-FIELD coherence** the DB cannot express:
 *
 *   1. **Outbound needs a target.** `Direction='Outbound'` (the agent goes *to* a meeting / places
 *      a call) requires an `Address` (join URL / phone number) OR an `ExternalConnectionID` to dial.
 *      An outbound bridge with neither is unactionable.
 *   2. **Connected implies `ConnectedAt`.** Once `Status='Connected'` the media is flowing, so the
 *      connect timestamp must be stamped (mirrors the state machine; downstream metrics read it).
 *      Same for terminal states and `DisconnectedAt`.
 *   3. **`CloseReason` only on terminal status.** A close reason on a still-active bridge is
 *      contradictory; a terminal bridge should record *why* it closed.
 *
 * All three are PURE intra-row checks → no `RunView`, no DB round trips. Each is a separately
 * exported, unit-tested helper.
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Session Bridges')
export class MJAIAgentSessionBridgeEntityServer extends MJAIAgentSessionBridgeEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    /** Enable async validation so the cross-field coherence checks run. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        if (!isSystemOrOwnerUser(this.ContextCurrentUser)) {
            if (IsSetByTransactionVariable(this, SESSION_BRIDGE_TX_VAR_GUARDED_FIELDS)) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'AgentSessionID',
                        'Transaction variables cannot target ID or AgentSessionID on MJ: AI Agent Session Bridges.',
                        this.AgentSessionID ?? null,
                        ValidationErrorType.Failure
                    )
                );
                result.Success = false;
            }
        }
        return result;
    }

    public override async Load(
        ID: string,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Session Bridges' has the single key ID
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[]
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType !== 'Database') {
            return true;
        }
        const actor = this.ContextCurrentUser;
        if (isSystemOrOwnerUser(actor)) {
            return true;
        }
        if (!actor?.ID || !(await this.callerOwnsParentSession(provider, actor, this.AgentSessionID))) {
            this.NewRecord();
            return false;
        }
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            const opType: 'create' | 'update' = this.IsSaved ? 'update' : 'create';
            if (!isSystemOrOwnerUser(actor)) {
                if (!actor?.ID) {
                    return this.recordDenied(
                        opType,
                        'Authenticated user context is required to modify an AI Agent Session Bridge.'
                    );
                }
                if (IsSetByTransactionVariable(this, SESSION_BRIDGE_TX_VAR_GUARDED_FIELDS)) {
                    return this.recordDenied(
                        opType,
                        'Transaction variables cannot target ID or AgentSessionID on MJ: AI Agent Session Bridges.'
                    );
                }
                const sessionField =
                    typeof this.GetFieldByName === 'function' ? this.GetFieldByName('AgentSessionID') : null;
                const oldSessionId =
                    typeof sessionField?.OldValue === 'string' && sessionField.OldValue.trim().length > 0
                        ? sessionField.OldValue.trim()
                        : null;
                const curSessionId =
                    typeof this.AgentSessionID === 'string' && this.AgentSessionID.trim().length > 0
                        ? this.AgentSessionID.trim()
                        : null;
                if (
                    this.IsSaved &&
                    sessionField?.Dirty &&
                    oldSessionId &&
                    (!curSessionId || !UUIDsEqual(oldSessionId, curSessionId))
                ) {
                    return this.recordDenied(
                        'update',
                        'AgentSessionID is immutable on an existing AI Agent Session Bridge.'
                    );
                }
                const targetSessionId = (this.IsSaved ? oldSessionId : null) ?? curSessionId;
                if (!targetSessionId || !(await this.callerOwnsParentSession(provider, actor, targetSessionId))) {
                    return this.recordDenied(
                        opType,
                        'You can only create or modify session bridges belonging to your own AI Agent Sessions.'
                    );
                }
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType === 'Database') {
            const actor = this.ContextCurrentUser;
            if (!isSystemOrOwnerUser(actor)) {
                if (!actor?.ID) {
                    return this.recordDenied(
                        'delete',
                        'Authenticated user context is required to delete an AI Agent Session Bridge.'
                    );
                }
                const targetSessionId = await this.resolvePersistedSessionId(provider, actor);
                if (!targetSessionId || !(await this.callerOwnsParentSession(provider, actor, targetSessionId))) {
                    return this.recordDenied(
                        'delete',
                        'You can only delete session bridges belonging to your own AI Agent Sessions.'
                    );
                }
            }
        }
        return super.Delete(options);
    }

    private async resolvePersistedSessionId(
        provider: IMetadataProvider,
        actor: UserInfo
    ): Promise<string | null> {
        const sessionField =
            typeof this.GetFieldByName === 'function' ? this.GetFieldByName('AgentSessionID') : null;
        if (typeof sessionField?.OldValue === 'string' && sessionField.OldValue.trim().length > 0) {
            return sessionField.OldValue.trim();
        }
        if (this.ID && IsValidUUID(this.ID)) {
            const lookupUser = await resolveSessionLookupUser(provider, actor);
            const res = await RunView.FromMetadataProvider(provider).RunView<{ AgentSessionID?: string | null }>(
                {
                    EntityName: AI_AGENT_SESSION_BRIDGES_ENTITY_NAME,
                    ExtraFilter: `ID='${EscapeSQLString(this.ID.trim())}'`,
                    Fields: ['AgentSessionID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                lookupUser
            );
            if (res.Success && res.Results.length > 0 && res.Results[0].AgentSessionID?.trim()) {
                return res.Results[0].AgentSessionID.trim();
            }
        }
        return typeof this.AgentSessionID === 'string' && this.AgentSessionID.trim().length > 0
            ? this.AgentSessionID.trim()
            : null;
    }

    private async callerOwnsParentSession(
        provider: IMetadataProvider,
        actor: UserInfo,
        agentSessionId: string | null | undefined
    ): Promise<boolean> {
        const trimmed = typeof agentSessionId === 'string' ? agentSessionId.trim() : '';
        if (!trimmed || !IsValidUUID(trimmed)) {
            return false;
        }
        const owned = await loadOwnedSessionIds([trimmed], actor, provider);
        return Boolean(owned && owned.Has(trimmed));
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) return result;

        // Cheap intra-row checks. Each gates on the fields it actually reads so updates that don't
        // touch the lifecycle don't re-pay the (tiny) cost — and, more importantly, an unrelated
        // edit never resurfaces a pre-existing coherence quirk on a field the caller didn't change.
        const newErrors: ValidationErrorInfo[] = [];

        const directionDirty = this.GetFieldByName('Direction')?.Dirty ?? false;
        const addressDirty = this.GetFieldByName('Address')?.Dirty ?? false;
        const extConnDirty = this.GetFieldByName('ExternalConnectionID')?.Dirty ?? false;
        if (!this.IsSaved || directionDirty || addressDirty || extConnDirty) {
            const outboundError = ValidateOutboundHasTarget(this.Direction, this.Address, this.ExternalConnectionID);
            if (outboundError) {
                newErrors.push(outboundError);
            }
        }

        const statusDirty = this.GetFieldByName('Status')?.Dirty ?? false;
        const connectedAtDirty = this.GetFieldByName('ConnectedAt')?.Dirty ?? false;
        const disconnectedAtDirty = this.GetFieldByName('DisconnectedAt')?.Dirty ?? false;
        if (!this.IsSaved || statusDirty || connectedAtDirty || disconnectedAtDirty) {
            newErrors.push(...ValidateStatusTimestamps(this.Status, this.ConnectedAt ?? null, this.DisconnectedAt ?? null));
        }

        const closeReasonDirty = this.GetFieldByName('CloseReason')?.Dirty ?? false;
        if (!this.IsSaved || statusDirty || closeReasonDirty) {
            const closeError = ValidateCloseReasonCoherence(this.Status, this.CloseReason ?? null);
            if (closeError) {
                newErrors.push(closeError);
            }
        }

        // Collect all errors; only hard Failures flip Success (a Warning — e.g. a terminal bridge
        // missing a CloseReason — must not block the janitor/error paths from persisting).
        result.Errors.push(...newErrors);
        if (newErrors.some((e) => e.Type === ValidationErrorType.Failure)) {
            result.Success = false;
        }
        return result;
    }
}

/**
 * PURE invariant: an `Outbound` bridge must have somewhere to go — an `Address` (join URL / phone
 * number) or an `ExternalConnectionID` (an already-established connection to attach to). Returns
 * the error, or `null` when valid (Inbound bridges are exempt — the endpoint comes to the agent).
 */
export function ValidateOutboundHasTarget(
    direction: 'Inbound' | 'Outbound' | null | undefined,
    address: string | null | undefined,
    externalConnectionID: string | null | undefined
): ValidationErrorInfo | null {
    if (direction !== 'Outbound') {
        return null;
    }
    const hasAddress = (address ?? '').trim().length > 0;
    const hasConnection = (externalConnectionID ?? '').trim().length > 0;
    if (hasAddress || hasConnection) {
        return null;
    }
    return new ValidationErrorInfo(
        'Address',
        'An Outbound bridge must specify an Address (meeting join URL / phone number) or an ' +
            'ExternalConnectionID — the agent has no endpoint to connect to.',
        address ?? null,
        ValidationErrorType.Failure
    );
}

/**
 * PURE invariant: the lifecycle timestamps must agree with `Status`.
 *  - `Connected` ⇒ `ConnectedAt` is set (media is flowing; the timestamp anchors duration metrics).
 *  - terminal (`Disconnected`/`Failed`) ⇒ `DisconnectedAt` is set.
 * Returns all violations (empty array = valid). Earlier non-terminal states (Pending/Scheduled/
 * Connecting/Disconnecting) impose no timestamp requirement.
 */
export function ValidateStatusTimestamps(
    status: string | null | undefined,
    connectedAt: Date | null,
    disconnectedAt: Date | null
): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];
    if (status === 'Connected' && connectedAt == null) {
        errors.push(
            new ValidationErrorInfo(
                'ConnectedAt',
                "ConnectedAt must be set once Status is 'Connected' (the bridge's media is flowing).",
                connectedAt,
                ValidationErrorType.Failure
            )
        );
    }
    if (status != null && TERMINAL_BRIDGE_STATUSES.has(status) && disconnectedAt == null) {
        errors.push(
            new ValidationErrorInfo(
                'DisconnectedAt',
                `DisconnectedAt must be set once Status is terminal ('${status}').`,
                disconnectedAt,
                ValidationErrorType.Failure
            )
        );
    }
    return errors;
}

/**
 * PURE invariant: `CloseReason` is meaningful only for a terminal bridge.
 *  - a non-terminal status with a `CloseReason` set is contradictory (the bridge isn't closed).
 *  - a terminal status SHOULD record a reason (returned as a warning, not a hard failure, so the
 *    janitor / error paths that haven't yet stamped a reason aren't blocked from persisting).
 * Returns the error/warning, or `null` when coherent.
 */
export function ValidateCloseReasonCoherence(
    status: string | null | undefined,
    closeReason: string | null | undefined
): ValidationErrorInfo | null {
    const isTerminal = status != null && TERMINAL_BRIDGE_STATUSES.has(status);
    const hasReason = (closeReason ?? '').trim().length > 0;

    if (hasReason && !isTerminal) {
        return new ValidationErrorInfo(
            'CloseReason',
            `CloseReason ('${closeReason}') may only be set when Status is terminal (Disconnected/Failed); ` +
                `current Status is '${status ?? 'none'}'.`,
            closeReason,
            ValidationErrorType.Failure
        );
    }
    if (isTerminal && !hasReason) {
        return new ValidationErrorInfo(
            'CloseReason',
            `Status is terminal ('${status}') but no CloseReason is recorded — set why the bridge closed.`,
            closeReason ?? null,
            ValidationErrorType.Warning
        );
    }
    return null;
}
