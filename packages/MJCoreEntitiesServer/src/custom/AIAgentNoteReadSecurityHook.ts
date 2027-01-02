/**
 * @fileoverview Server-side read security hook and single-record checker for `MJ: AI Agent Notes`.
 *
 * Prevents cross-user leakage of personal agent memory notes (`UserID IS NOT NULL`) and notes
 * attached to private/restricted agents (`UserID IS NULL` with an `AgentID` the caller cannot
 * read), while preserving access to:
 * 1. The caller's own personal notes (`UserID = contextUser.ID`).
 * 2. Global/org notes (`UserID IS NULL` and `AgentID IS NULL`).
 * 3. Shared agent notes (`UserID IS NULL` and `AgentID` readable by `contextUser` under
 *    `MJ: AI Agents` permissions/RLS).
 * 4. Exempt principals (System user, Owner users, and administrative/service roles).
 *
 * Enforced consistently across `RunView` (with `PreRunView` SQL pushdown + `PostRunView` row
 * verification and exact visible `TotalRowCount`), direct `InnerLoad`, GraphQL single-record
 * reads (`RegisterEntitySingleRecordReadChecker`), and saved queries (`RegisterPostRunViewProtectedEntity`).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    IMetadataProvider,
    IsAnonymousPrincipal,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    IsProtectedHookSystemUser,
    ProtectedRowDecision,
    QuoteSqlColumnForProvider,
    ReadProtectedRowStringField,
    ResolveProtectedHookProvider,
} from './ProtectedEntityReadHookHelper';
import { UserCarriesSessionRowRestrictions } from './RecordChangesReadSecurityHook';

export const AI_AGENT_NOTES_ENTITY_NAME = 'MJ: AI Agent Notes';

const AI_AGENTS_ENTITY_NAME = 'MJ: AI Agents';
const CONVERSATIONS_ENTITY_NAME = 'MJ: Conversations';
const USERS_ENTITY_NAME = 'MJ: Users';

/** Maximum unique AgentIDs/ConversationIDs/scope keys checked per batched verification chunk. */
const AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE = 200;

/**
 * Service roles exempt from personal-note isolation on `MJ: AI Agent Notes` (`P1-6`).
 * Retains ONLY `'system'` (alongside System user and non-anonymous `Owner` type), matching DB RLS
 * `UI: Accessible AI Agent Notes` — `Developer` and `Integration` roles are NOT exempt.
 */
const EXEMPT_AGENT_NOTE_ROLES_LOWER: ReadonlySet<string> = new Set<string>([
    'system',
]);

/**
 * True when `user` is exempt from personal-note isolation on `MJ: AI Agent Notes`:
 * System user, non-anonymous `Owner` user (without session row restrictions), or holder of the
 * `System` role — matching DB RLS `UI: Accessible AI Agent Notes`.
 */
export function IsAIAgentNoteSecurityExemptUser(user: UserInfo | null | undefined): boolean {
    if (!user || IsAnonymousPrincipal(user)) {
        return false;
    }
    if (IsProtectedHookSystemUser(user)) {
        return true;
    }
    if (UserCarriesSessionRowRestrictions(user)) {
        return false;
    }
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    if (!Array.isArray(user.UserRoles)) {
        return false;
    }
    return user.UserRoles.some((ur) => {
        const roleName = (ur?.Role ?? '').trim().toLowerCase();
        return roleName.length > 0 && EXEMPT_AGENT_NOTE_ROLES_LOWER.has(roleName);
    });
}

async function buildAgentNoteSqlSecurityPredicate(
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (IsAIAgentNoteSecurityExemptUser(contextUser)) {
        return null;
    }
    const userId = contextUser.ID?.trim();
    if (!userId) {
        return '1 = 0';
    }
    const userIdCol = QuoteSqlColumnForProvider(provider, 'UserID');
    return `(${userIdCol} = '${EscapeSQLString(userId)}' OR ${userIdCol} IS NULL)`;
}

async function loadReadableUuidIdsForEntity(
    entityName: 'MJ: AI Agents' | 'MJ: Conversations',
    ids: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet | null> {
    const validIds = Array.from(new Set(ids.filter((id) => IsValidUUID(id))));
    const readable = new UUIDSet();
    if (validIds.length === 0) {
        return readable;
    }

    const idCol = QuoteSqlColumnForProvider(provider, 'ID');
    const batchParams: RunViewParams[] = [];
    for (let offset = 0; offset < validIds.length; offset += AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE) {
        const chunk = validIds.slice(offset, offset + AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE);
        batchParams.push({
            EntityName: entityName,
            ExtraFilter: `${idCol} IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID'], // pk-filter-ok: only called for MJ core entities 'MJ: AI Agents' and 'MJ: Conversations' whose primary key is ID
            ResultType: 'simple',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
        });
    }

    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews<{ ID?: string }>(
            batchParams,
            contextUser,
        );
        if (!Array.isArray(results) || results.length !== batchParams.length) {
            LogError(`AIAgentNoteReadSecurityHook: ${entityName} verification RunViews length mismatch; failing closed.`);
            return null;
        }
        for (const res of results) {
            if (!res?.Success || !Array.isArray(res.Results)) {
                LogError(
                    `AIAgentNoteReadSecurityHook: ${entityName} verification failed; failing closed: ${res?.ErrorMessage ?? 'unknown error'}`,
                );
                return null;
            }
            for (const row of res.Results) {
                const id = typeof row?.ID === 'string' ? row.ID.trim() : '';
                if (id.length > 0) {
                    readable.Add(id);
                }
            }
        }
        return readable;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`AIAgentNoteReadSecurityHook: ${entityName} verification threw; failing closed: ${msg}`);
        return null;
    }
}

interface ParsedScopeRecordKey {
    readonly Key: CompositeKey;
    readonly NormalizedKey: string;
}

interface PendingScopeEntityBatch {
    readonly Entity: EntityInfo;
    readonly UniqueKeys: Map<string, CompositeKey>;
}

interface PendingNoteChecks {
    readonly Index: number;
    readonly AgentId: string | null;
    readonly ConversationIds: readonly string[];
    readonly ScopeEntityId: string | null;
    readonly ScopeNormalizedKey: string | null;
}

function isValidScopePkValue(pk: EntityFieldInfo, value: string): boolean {
    const sqlType = (pk.Type ?? '').trim().toLowerCase();
    if (sqlType === 'uniqueidentifier' || sqlType === 'uuid') {
        return IsValidUUID(value);
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return /^-?\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value));
    }
    return true;
}

function parseScopeRecordKey(scopeEntity: EntityInfo, rawRecordId: string): ParsedScopeRecordKey | null {
    const trimmed = rawRecordId.trim();
    const pks = scopeEntity.PrimaryKeys;
    if (trimmed.length === 0 || !Array.isArray(pks) || pks.length === 0) {
        return null;
    }
    let key: CompositeKey;
    try {
        key = CompositeKey.FromURLSegment(scopeEntity, trimmed);
    } catch {
        return null;
    }
    if (!key.KeyValuePairs || key.KeyValuePairs.length !== pks.length) {
        return null;
    }
    const parts: string[] = [];
    for (const pk of pks) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (strVal.length === 0 || !isValidScopePkValue(pk, strVal)) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }
    return { Key: key, NormalizedKey: parts.join('\u0000') };
}

function formatScopePkLiteral(pk: EntityFieldInfo, value: unknown): string | null {
    const strVal = value != null ? String(value).trim() : '';
    if (strVal.length === 0 || !isValidScopePkValue(pk, strVal)) {
        return null;
    }
    if (pk.TSType === EntityFieldTSType.Number) {
        return strVal;
    }
    return `'${EscapeSQLString(strVal)}'`;
}

function buildScopeKeyFilter(
    scopeEntity: EntityInfo,
    keys: readonly CompositeKey[],
    provider: IMetadataProvider,
): string | null {
    if (keys.length === 0 || scopeEntity.PrimaryKeys.length === 0) {
        return null;
    }
    if (scopeEntity.PrimaryKeys.length === 1) {
        const pk = scopeEntity.FirstPrimaryKey; // first-pk-ok: single-column PK branch (PrimaryKeys.length === 1)
        const col = QuoteSqlColumnForProvider(provider, pk.Name);
        const literals: string[] = [];
        for (const key of keys) {
            const lit = formatScopePkLiteral(pk, key.KeyValuePairs[0]?.Value);
            if (lit) {
                literals.push(lit);
            }
        }
        return literals.length > 0 ? `${col} IN (${literals.join(',')})` : null;
    }
    const clauses: string[] = [];
    for (const key of keys) {
        const conjuncts: string[] = [];
        let valid = true;
        for (const pk of scopeEntity.PrimaryKeys) {
            const kv = key.KeyValuePairs.find(
                (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
            );
            const lit = formatScopePkLiteral(pk, kv?.Value);
            if (!lit) {
                valid = false;
                break;
            }
            conjuncts.push(`${QuoteSqlColumnForProvider(provider, pk.Name)} = ${lit}`);
        }
        if (valid && conjuncts.length > 0) {
            clauses.push(`(${conjuncts.join(' AND ')})`);
        }
    }
    return clauses.length > 0 ? `(${clauses.join(' OR ')})` : null;
}

function normalizeScopeRowKey(scopeEntity: EntityInfo, row: Record<string, unknown>): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    let key: CompositeKey;
    try {
        key = CompositeKey.FromEntityRecord(scopeEntity, row);
    } catch {
        return null;
    }
    const parts: string[] = [];
    for (const pk of scopeEntity.PrimaryKeys) {
        const kv = key.KeyValuePairs.find(
            (pair) => pair.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
        );
        if (!kv || kv.Value === null || kv.Value === undefined) {
            return null;
        }
        const strVal = String(kv.Value).trim();
        if (strVal.length === 0) {
            return null;
        }
        parts.push(strVal.toLowerCase());
    }
    return parts.join('\u0000');
}

async function loadReadableScopeRecords(
    pendingByEntityId: UUIDMap<PendingScopeEntityBatch>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<Set<string>> | null> {
    const visibleByEntity = new UUIDMap<Set<string>>();
    if (pendingByEntityId.Size === 0) {
        return visibleByEntity;
    }
    const batchParams: RunViewParams[] = [];
    const chunkMeta: Array<{ Entity: EntityInfo; EntityId: string }> = [];
    for (const [, batch] of pendingByEntityId) {
        const pkFields = batch.Entity.PrimaryKeys.map((pk) => pk.Name);
        const allKeys = Array.from(batch.UniqueKeys.values());
        for (let offset = 0; offset < allKeys.length; offset += AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE) {
            const keyChunk = allKeys.slice(offset, offset + AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE);
            const filter = buildScopeKeyFilter(batch.Entity, keyChunk, provider);
            if (!filter) {
                continue;
            }
            batchParams.push({
                EntityName: batch.Entity.Name,
                ExtraFilter: filter,
                Fields: pkFields,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
            });
            chunkMeta.push({ Entity: batch.Entity, EntityId: batch.Entity.ID });
        }
    }
    if (batchParams.length === 0) {
        return visibleByEntity;
    }
    try {
        const results = await RunView.FromMetadataProvider(provider).RunViews<Record<string, unknown>>(
            batchParams,
            contextUser,
        );
        if (!Array.isArray(results) || results.length !== batchParams.length) {
            LogError('AIAgentNoteReadSecurityHook: scope-record verification RunViews length mismatch; failing closed.');
            return null;
        }
        for (let i = 0; i < results.length; i++) {
            const res = results[i];
            const meta = chunkMeta[i];
            if (!res?.Success || !Array.isArray(res.Results)) {
                LogError(
                    `AIAgentNoteReadSecurityHook: scope-record verification failed for '${meta.Entity.Name}'; failing closed: ${
                        res?.ErrorMessage ?? 'unknown error'
                    }`,
                );
                continue;
            }
            let visibleSet = visibleByEntity.Get(meta.EntityId);
            if (!visibleSet) {
                visibleSet = new Set<string>();
                visibleByEntity.Set(meta.EntityId, visibleSet);
            }
            for (const row of res.Results) {
                const normalized = normalizeScopeRowKey(meta.Entity, row);
                if (normalized) {
                    visibleSet.add(normalized);
                }
            }
        }
        return visibleByEntity;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`AIAgentNoteReadSecurityHook: scope-record verification threw; failing closed: ${msg}`);
        return null;
    }
}

function providerHasConfiguredPermissions(provider: IMetadataProvider): boolean {
    try {
        const entities = provider.Entities;
        return Array.isArray(entities) && entities.some((e) => Array.isArray(e.Permissions) && e.Permissions.length > 0);
    } catch {
        return false;
    }
}

/**
 * Evaluates row-level visibility for `MJ: AI Agent Notes` rows for `contextUser`.
 * - Keeps own personal notes (`UserID === contextUser.ID`) and drops other users' personal notes.
 * - For `UserID IS NULL` notes:
 *   - Enforces `AgentID` readability whenever `AgentID` is set.
 *   - Enforces `SourceConversationID` readability whenever `SourceConversationID` is set (`F-03`).
 *   - Enforces `PrimaryScopeRecordID` ownership/readability whenever `PrimaryScopeRecordID` is set
 *     (preventing returning-visitor recaps and record-scoped notes from becoming globally readable — `F-03`).
 *   - Keeps unscoped global notes (`UserID == null && AgentID == null && SourceConversationID == null && PrimaryScopeRecordID == null`).
 */
export async function EvaluateAIAgentNoteRows(
    rows: readonly unknown[],
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProtectedRowDecision[]> {
    if (rows.length === 0) {
        return [];
    }
    if (IsAIAgentNoteSecurityExemptUser(contextUser)) {
        return rows.map(() => ({ Action: 'Keep' }));
    }

    const hasPerms = providerHasConfiguredPermissions(provider);
    const decisions: Array<ProtectedRowDecision | null> = new Array(rows.length).fill(null);
    const pendingRows: PendingNoteChecks[] = [];
    const agentIdsToVerify: string[] = [];
    const conversationIdsToVerify: string[] = [];
    const pendingScopesByEntity = new UUIDMap<PendingScopeEntityBatch>();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const noteUserId = ReadProtectedRowStringField(row, 'UserID');
        if (noteUserId) {
            decisions[i] = UUIDsEqual(noteUserId, contextUser.ID)
                ? { Action: 'Keep' }
                : { Action: 'Drop' };
            continue;
        }

        const agentId = ReadProtectedRowStringField(row, 'AgentID');
        const sourceConversationId = ReadProtectedRowStringField(row, 'SourceConversationID');
        const primaryScopeEntityId = ReadProtectedRowStringField(row, 'PrimaryScopeEntityID');
        const primaryScopeRecordId = ReadProtectedRowStringField(row, 'PrimaryScopeRecordID');

        if ((agentId && !IsValidUUID(agentId)) || (sourceConversationId && !IsValidUUID(sourceConversationId))) {
            decisions[i] = { Action: 'Drop' };
            continue;
        }
        if (primaryScopeEntityId && !IsValidUUID(primaryScopeEntityId)) {
            decisions[i] = { Action: 'Drop' };
            continue;
        }

        const rowConversationIds: string[] = [];
        if (sourceConversationId) {
            rowConversationIds.push(sourceConversationId);
        }

        let scopeEntityIdToVerify: string | null = null;
        let scopeNormalizedKey: string | null = null;

        if (primaryScopeRecordId) {
            if (!primaryScopeEntityId) {
                // Opaque or entity-less PrimaryScopeRecordID (e.g. visitor key) is never globally readable;
                // only match when it directly equals the caller's own UserID.
                if (!IsValidUUID(primaryScopeRecordId) || !UUIDsEqual(primaryScopeRecordId, contextUser.ID)) {
                    decisions[i] = { Action: 'Drop' };
                    continue;
                }
            } else {
                const scopeEntity = provider.EntityByID(primaryScopeEntityId);
                if (!scopeEntity) {
                    decisions[i] = { Action: 'Drop' };
                    continue;
                }
                const scopeNameLower = scopeEntity.Name.trim().toLowerCase();
                if (scopeNameLower === USERS_ENTITY_NAME.toLowerCase()) {
                    if (!IsValidUUID(primaryScopeRecordId) || !UUIDsEqual(primaryScopeRecordId, contextUser.ID)) {
                        decisions[i] = { Action: 'Drop' };
                        continue;
                    }
                } else if (scopeNameLower === CONVERSATIONS_ENTITY_NAME.toLowerCase()) {
                    if (!IsValidUUID(primaryScopeRecordId)) {
                        decisions[i] = { Action: 'Drop' };
                        continue;
                    }
                    rowConversationIds.push(primaryScopeRecordId);
                } else {
                    if (hasPerms && !scopeEntity.GetUserPermisions(contextUser)?.CanRead) {
                        decisions[i] = { Action: 'Drop' };
                        continue;
                    }
                    const parsed = parseScopeRecordKey(scopeEntity, primaryScopeRecordId);
                    if (!parsed) {
                        decisions[i] = { Action: 'Drop' };
                        continue;
                    }
                    let batch = pendingScopesByEntity.Get(scopeEntity.ID);
                    if (!batch) {
                        batch = { Entity: scopeEntity, UniqueKeys: new Map<string, CompositeKey>() };
                        pendingScopesByEntity.Set(scopeEntity.ID, batch);
                    }
                    if (!batch.UniqueKeys.has(parsed.NormalizedKey)) {
                        batch.UniqueKeys.set(parsed.NormalizedKey, parsed.Key);
                    }
                    scopeEntityIdToVerify = scopeEntity.ID;
                    scopeNormalizedKey = parsed.NormalizedKey;
                }
            }
        }

        if (!agentId && rowConversationIds.length === 0 && !scopeEntityIdToVerify) {
            decisions[i] = { Action: 'Keep' };
            continue;
        }

        if (agentId) {
            agentIdsToVerify.push(agentId);
        }
        for (const cid of rowConversationIds) {
            conversationIdsToVerify.push(cid);
        }
        pendingRows.push({
            Index: i,
            AgentId: agentId,
            ConversationIds: rowConversationIds,
            ScopeEntityId: scopeEntityIdToVerify,
            ScopeNormalizedKey: scopeNormalizedKey,
        });
    }

    if (pendingRows.length > 0) {
        const [readableAgents, readableConversations, readableScopeRecords] = await Promise.all([
            agentIdsToVerify.length > 0
                ? loadReadableUuidIdsForEntity(AI_AGENTS_ENTITY_NAME, agentIdsToVerify, contextUser, provider)
                : Promise.resolve(new UUIDSet()),
            conversationIdsToVerify.length > 0
                ? loadReadableUuidIdsForEntity(CONVERSATIONS_ENTITY_NAME, conversationIdsToVerify, contextUser, provider)
                : Promise.resolve(new UUIDSet()),
            pendingScopesByEntity.Size > 0
                ? loadReadableScopeRecords(pendingScopesByEntity, contextUser, provider)
                : Promise.resolve(new UUIDMap<Set<string>>()),
        ]);

        for (const pending of pendingRows) {
            const agentOk = !pending.AgentId || Boolean(readableAgents && readableAgents.Has(pending.AgentId));
            const convOk = pending.ConversationIds.every(
                (cid) => Boolean(readableConversations && readableConversations.Has(cid)),
            );
            const scopeOk =
                !pending.ScopeEntityId ||
                Boolean(
                    readableScopeRecords &&
                        pending.ScopeNormalizedKey &&
                        readableScopeRecords.Get(pending.ScopeEntityId)?.has(pending.ScopeNormalizedKey),
                );
            decisions[pending.Index] = agentOk && convOk && scopeOk
                ? { Action: 'Keep' }
                : { Action: 'Drop' };
        }
    }

    return decisions.map((d) => d ?? { Action: 'Drop' });
}

const agentNoteHooks = CreateProtectedEntityReadHooks({
    EntityName: AI_AGENT_NOTES_ENTITY_NAME,
    LogTag: 'AIAgentNoteReadSecurityHook',
    // Delegate Owner exemption exclusively to IsAIAgentNoteSecurityExemptUser so session-restricted
    // (APIKeyRowFilters / targetWithinActor) or anonymous Owners are never short-circuited (P1-4).
    ExemptOwners: false,
    IsExemptUser: IsAIAgentNoteSecurityExemptUser,
    RequiredFields: () => [
        'ID',
        'UserID',
        'AgentID',
        'PrimaryScopeEntityID',
        'PrimaryScopeRecordID',
        'SourceConversationID',
    ],
    BuildSqlSecurityPredicate: buildAgentNoteSqlSecurityPredicate,
    EvaluateRows: EvaluateAIAgentNoteRows,
});

export const AIAgentNotePreRunViewHook = agentNoteHooks.PreRunViewHook;
export const AIAgentNotePostRunViewHook = agentNoteHooks.PostRunViewHook;

/** Direct-load (`InnerLoad`) visibility check for `MJAIAgentNoteEntityServer`. */
export async function EnforceAIAgentNoteDirectLoadVisibility(
    entity: BaseEntity,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider | null | undefined,
): Promise<boolean> {
    if (IsAIAgentNoteSecurityExemptUser(contextUser)) {
        return true;
    }
    return agentNoteHooks.EnforceDirectLoad(entity, contextUser, provider);
}

/** Single-record read checker for GraphQL `MJAIAgentNote(ID)` (`ResolverBase.canMapEntityRecordForUser`). */
export async function CheckSingleAIAgentNoteReadAccess(
    provider: IMetadataProvider,
    contextUser: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsAIAgentNoteSecurityExemptUser(contextUser)) {
        return true;
    }
    const resolvedProvider = ResolveProtectedHookProvider(provider, contextUser);
    if (!resolvedProvider) {
        return false;
    }
    const decisions = await EvaluateAIAgentNoteRows(
        [record],
        { EntityName: AI_AGENT_NOTES_ENTITY_NAME },
        contextUser,
        resolvedProvider,
    );
    return decisions[0]?.Action === 'Keep';
}

/** Registers `PreRunView`, `PostRunView`, `PostRunViewProtectedEntity`, and single-record checker for `MJ: AI Agent Notes`. Idempotent. */
export function EnsureAIAgentNoteReadHookRegistered(): void {
    agentNoteHooks.EnsureRegistered();
    RegisterEntitySingleRecordReadChecker(AI_AGENT_NOTES_ENTITY_NAME, CheckSingleAIAgentNoteReadAccess);
}

EnsureAIAgentNoteReadHookRegistered();
