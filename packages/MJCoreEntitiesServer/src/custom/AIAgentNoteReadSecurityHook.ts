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
    IMetadataProvider,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    RunView,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    IsValidUUID,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    ProtectedRowDecision,
    QuoteSqlColumnForProvider,
    ReadProtectedRowStringField,
    ResolveProtectedHookProvider,
} from './ProtectedEntityReadHookHelper';

export const AI_AGENT_NOTES_ENTITY_NAME = 'MJ: AI Agent Notes';

const AI_AGENTS_ENTITY_NAME = 'MJ: AI Agents';

/** Maximum unique AgentIDs checked per batched `MJ: AI Agents` readability chunk. */
const AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE = 200;

/** Administrative/service roles exempt from personal-note isolation on `MJ: AI Agent Notes`. */
const EXEMPT_AGENT_NOTE_ROLES_LOWER: ReadonlySet<string> = new Set<string>([
    'system administrator',
    'administrator',
    'admin',
    'administration',
    'agent administrator',
    'developer',
    'integration',
    'system',
]);

/**
 * True when `user` is exempt from personal-note isolation on `MJ: AI Agent Notes`:
 * System user, `Owner` user, or holder of an administrative/service role.
 */
export function IsAIAgentNoteSecurityExemptUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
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

async function loadReadableAgentIds(
    agentIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet | null> {
    const validIds = Array.from(new Set(agentIds.filter((id) => IsValidUUID(id))));
    const readable = new UUIDSet();
    if (validIds.length === 0) {
        return readable;
    }

    const idCol = QuoteSqlColumnForProvider(provider, 'ID');
    const batchParams: RunViewParams[] = [];
    for (let offset = 0; offset < validIds.length; offset += AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE) {
        const chunk = validIds.slice(offset, offset + AGENT_NOTE_AGENT_VERIFY_CHUNK_SIZE);
        batchParams.push({
            EntityName: AI_AGENTS_ENTITY_NAME,
            ExtraFilter: `${idCol} IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID'],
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
            LogError('AIAgentNoteReadSecurityHook: MJ: AI Agents verification RunViews length mismatch; failing closed.');
            return null;
        }
        for (const res of results) {
            if (!res?.Success || !Array.isArray(res.Results)) {
                LogError(
                    `AIAgentNoteReadSecurityHook: MJ: AI Agents verification failed; failing closed: ${res?.ErrorMessage ?? 'unknown error'}`,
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
        LogError(`AIAgentNoteReadSecurityHook: MJ: AI Agents verification threw; failing closed: ${msg}`);
        return null;
    }
}

/**
 * Evaluates row-level visibility for `MJ: AI Agent Notes` rows for `contextUser`.
 * Keeps own personal notes (`UserID === contextUser.ID`), global notes (`UserID == null && AgentID == null`),
 * and shared notes (`UserID == null && AgentID` readable by `contextUser`); drops all other rows.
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

    const decisions: Array<ProtectedRowDecision | null> = new Array(rows.length).fill(null);
    const pendingAgentChecks: Array<{ Index: number; AgentId: string }> = [];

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
        if (!agentId) {
            decisions[i] = { Action: 'Keep' };
            continue;
        }
        if (!IsValidUUID(agentId)) {
            decisions[i] = { Action: 'Drop' };
            continue;
        }
        pendingAgentChecks.push({ Index: i, AgentId: agentId });
    }

    if (pendingAgentChecks.length > 0) {
        const readableAgents = await loadReadableAgentIds(
            pendingAgentChecks.map((p) => p.AgentId),
            contextUser,
            provider,
        );
        for (const pending of pendingAgentChecks) {
            decisions[pending.Index] = readableAgents && readableAgents.Has(pending.AgentId)
                ? { Action: 'Keep' }
                : { Action: 'Drop' };
        }
    }

    return decisions.map((d) => d ?? { Action: 'Drop' });
}

const agentNoteHooks = CreateProtectedEntityReadHooks({
    EntityName: AI_AGENT_NOTES_ENTITY_NAME,
    LogTag: 'AIAgentNoteReadSecurityHook',
    ExemptOwners: true,
    IsExemptUser: IsAIAgentNoteSecurityExemptUser,
    RequiredFields: () => ['ID', 'UserID', 'AgentID'],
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
