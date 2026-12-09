import { IMetadataProvider, LogError, RunViewParams, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type { MJAuditLogEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsValidUUID, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { SplitTopLevelAndTerms } from '@memberjunction/sql-parser';
import type { ConversationEntityKind } from './ConversationChildReadHelpers';

/** Canonical role name granted audited cross-user read access to conversations. */
export const SUPPORT_COMPLIANCE_ROLE_NAME = 'Support & Compliance';

/** Canonical `MJ: Audit Log Types.Name` recorded when a Support & Compliance holder reads another user's conversation. */
export const CONVERSATION_SUPPORT_AUDIT_LOG_TYPE = 'Conversation Support Read';

const AUDIT_LOG_ENTITY = 'MJ: Audit Logs';
const CONVERSATIONS_ENTITY = 'MJ: Conversations';
const SUPPORT_ACCESS_CONTEXT_SYMBOL = Symbol.for('__MJ_CONVERSATION_SUPPORT_ACCESS_CONTEXT__');
const RESOLVED_SUPPORT_SCOPE_SYMBOL = Symbol.for('__MJ_CONVERSATION_RESOLVED_SUPPORT_SCOPE__');

/** Caller-attached explicit scope and stated reason for a Support & Compliance conversation read. */
export interface SupportComplianceAccessContext {
    /** Stated business/ticket reason recorded in `MJ: Audit Logs`. */
    readonly Reason: string;
    /** Explicit conversation IDs authorized for this support read. */
    readonly ConversationIDs?: readonly string[];
    /** Explicit conversation owner UserID authorized for this support read. */
    readonly OwnerUserID?: string;
}

/** Validated, narrow scope governing a Support & Compliance cross-user conversation read. */
export interface SupportComplianceReadScope {
    readonly ScopeType: 'conversation-id' | 'owner-user';
    readonly ConversationIDs?: readonly string[];
    readonly OwnerUserID?: string;
    readonly Reason: string;
}

/** One cross-user conversation accessed via Support & Compliance in a single read batch. */
export interface SupportComplianceAuditEntry {
    readonly ConversationID: string;
    readonly OwnerUserID?: string | null;
}

/**
 * Returns true when `user` holds the `Support & Compliance` role.
 */
export function UserHasSupportComplianceRole(user: UserInfo | null | undefined): boolean {
    if (!user || !Array.isArray(user.UserRoles)) {
        return false;
    }
    const target = SUPPORT_COMPLIANCE_ROLE_NAME.toLowerCase();
    return user.UserRoles.some((ur) => (ur.Role ?? '').trim().toLowerCase() === target);
}

/**
 * Attaches an explicit Support & Compliance access scope and stated reason to `params`
 * via a non-serializable Symbol channel (cannot be forged over JSON).
 */
export function AttachSupportComplianceAccessContext(
    params: RunViewParams,
    context: SupportComplianceAccessContext
): RunViewParams {
    const copy: RunViewParams = { ...params };
    (copy as Record<symbol, SupportComplianceAccessContext>)[SUPPORT_ACCESS_CONTEXT_SYMBOL] = context;
    return copy;
}

/** Reads any caller-attached Support & Compliance access context from `params`. */
export function GetSupportComplianceAccessContext(
    params: RunViewParams | null | undefined
): SupportComplianceAccessContext | undefined {
    if (!params || typeof params !== 'object') {
        return undefined;
    }
    return (params as Record<symbol, SupportComplianceAccessContext | undefined>)[SUPPORT_ACCESS_CONTEXT_SYMBOL];
}

/** Stores the resolved Support & Compliance read scope computed during `PreRunView` on `params`. */
export function SetResolvedSupportComplianceScope(
    params: RunViewParams,
    scope: SupportComplianceReadScope | null
): void {
    (params as Record<symbol, SupportComplianceReadScope | null>)[RESOLVED_SUPPORT_SCOPE_SYMBOL] = scope;
}

/** Reads the resolved Support & Compliance read scope attached during `PreRunView`. */
export function GetResolvedSupportComplianceScope(
    params: RunViewParams | null | undefined
): SupportComplianceReadScope | null | undefined {
    if (!params || typeof params !== 'object') {
        return undefined;
    }
    return (params as Record<symbol, SupportComplianceReadScope | null | undefined>)[RESOLVED_SUPPORT_SCOPE_SYMBOL];
}

function unwrapOuterParens(expr: string): string {
    let cur = expr.trim();
    while (cur.startsWith('(') && cur.endsWith(')')) {
        let depth = 0;
        let wrapsEntire = true;
        for (let i = 0; i < cur.length; i++) {
            const ch = cur[i];
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0 && i < cur.length - 1) {
                    wrapsEntire = false;
                    break;
                }
            }
        }
        if (!wrapsEntire || depth !== 0) {
            break;
        }
        cur = cur.slice(1, -1).trim();
    }
    return cur;
}

function parseQuotedUuidList(rawList: string): string[] | null {
    const parts = rawList.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) {
        return null;
    }
    const ids: string[] = [];
    for (const part of parts) {
        const m = /^N?'([0-9a-fA-F-]+)'$/i.exec(part);
        if (!m || !IsValidUUID(m[1])) {
            return null;
        }
        ids.push(m[1].trim());
    }
    return ids;
}

/**
 * Resolves an explicit, narrow Support & Compliance scope for a `RunView` request.
 *
 * Support & Compliance access is NEVER ambient:
 * - `ResultType: 'count_only'` never activates cross-user Support & Compliance access or writes audit rows.
 * - Unscoped list/grid reads (`ExtraFilter` empty or without a top-level AND predicate pinning specific
 *   conversation ID(s) or an owner `UserID`) return `null`, so a Support & Compliance holder sees only
 *   their own/shared conversations and emits zero audit rows.
 * - Top-level `OR` clauses (e.g. `ID = '...' OR 1 = 1`) are rejected because `SplitTopLevelAndTerms`
 *   yields a single disjunctive term rather than a standalone equality/IN term.
 */
export function ResolveSupportComplianceReadScope(
    params: RunViewParams,
    dialect: SQLParserDialect,
    kind: ConversationEntityKind
): SupportComplianceReadScope | null {
    if (params.ResultType === 'count_only') {
        return null;
    }

    const explicitCtx = GetSupportComplianceAccessContext(params);
    const customReason = explicitCtx?.Reason?.trim() ?? '';

    if (explicitCtx) {
        const validConvIds = (explicitCtx.ConversationIDs ?? [])
            .map((id) => id.trim())
            .filter((id) => IsValidUUID(id));
        if (validConvIds.length > 0) {
            return {
                ScopeType: 'conversation-id',
                ConversationIDs: [...new Set(validConvIds)],
                Reason: customReason || 'Explicitly scoped Support & Compliance conversation read',
            };
        }
        if (explicitCtx.OwnerUserID && IsValidUUID(explicitCtx.OwnerUserID.trim())) {
            return {
                ScopeType: 'owner-user',
                OwnerUserID: explicitCtx.OwnerUserID.trim(),
                Reason: customReason || 'Explicitly scoped Support & Compliance owner read',
            };
        }
    }

    const filterText = typeof params.ExtraFilter === 'string' ? params.ExtraFilter.trim() : '';
    if (!filterText) {
        return null;
    }

    const terms = SplitTopLevelAndTerms(filterText, dialect);
    if (!terms || terms.length === 0) {
        return null;
    }
    const allowedConvIdColumns = kind === 'family' ? new Set(['id']) : kind === 'direct-child' ? new Set(['conversationid']) : new Set<string>();

    for (const rawTerm of terms) {
        const term = unwrapOuterParens(rawTerm);
        const eqMatch = /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))\s*=\s*N?'([0-9a-fA-F-]+)'$/i.exec(term);
        if (eqMatch) {
            const col = (eqMatch[1] ?? eqMatch[2] ?? eqMatch[3] ?? '').toLowerCase();
            const val = eqMatch[4].trim();
            if (IsValidUUID(val)) {
                if (allowedConvIdColumns.has(col)) {
                    return {
                        ScopeType: 'conversation-id',
                        ConversationIDs: [val],
                        Reason: customReason || `Scoped Support & Compliance lookup by conversation ID ${val}`,
                    };
                }
                if (kind === 'family' && col === 'userid') {
                    return {
                        ScopeType: 'owner-user',
                        OwnerUserID: val,
                        Reason: customReason || `Scoped Support & Compliance lookup by owner UserID ${val}`,
                    };
                }
            }
        }

        const inMatch = /^(?:\[([A-Za-z_][A-Za-z0-9_]*)\]|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))\s+IN\s*\(([^()]+)\)$/i.exec(term);
        if (inMatch) {
            const col = (inMatch[1] ?? inMatch[2] ?? inMatch[3] ?? '').toLowerCase();
            if (allowedConvIdColumns.has(col)) {
                const ids = parseQuotedUuidList(inMatch[4]);
                if (ids && ids.length > 0) {
                    return {
                        ScopeType: 'conversation-id',
                        ConversationIDs: [...new Set(ids)],
                        Reason: customReason || `Scoped Support & Compliance lookup by ${ids.length} conversation ID(s)`,
                    };
                }
            }
        }
    }

    return null;
}

/**
 * Returns true when `row` falls inside the explicit `scope`.
 */
export function ConversationMatchesSupportScope(
    row: { ID?: string | null; UserID?: string | null },
    scope: SupportComplianceReadScope | null | undefined
): boolean {
    if (!scope) {
        return false;
    }
    if (scope.ScopeType === 'conversation-id') {
        if (!row.ID || !scope.ConversationIDs || scope.ConversationIDs.length === 0) {
            return false;
        }
        return scope.ConversationIDs.some((id) => UUIDsEqual(id, row.ID!));
    }
    if (scope.ScopeType === 'owner-user') {
        return Boolean(row.UserID && scope.OwnerUserID && UUIDsEqual(row.UserID, scope.OwnerUserID));
    }
    return false;
}

/**
 * Writes ONE batched `MJ: Audit Logs` entry covering all cross-user conversations accessed via
 * `Support & Compliance` during a single read operation, recording the scope and stated reason.
 *
 * Returns `true` only if the batch audit record persisted cleanly; fails closed (`false`) so
 * unaudited compliance reads cannot slip through.
 */
export async function RecordConversationSupportReadAuditBatch(
    provider: IMetadataProvider,
    user: UserInfo,
    entries: readonly SupportComplianceAuditEntry[],
    scope: SupportComplianceReadScope
): Promise<boolean> {
    const uniqueByNorm = new Map<string, SupportComplianceAuditEntry>();
    for (const entry of entries) {
        if (entry.ConversationID) {
            const norm = NormalizeUUID(entry.ConversationID);
            if (!uniqueByNorm.has(norm)) {
                uniqueByNorm.set(norm, entry);
            }
        }
    }
    const uniqueEntries = [...uniqueByNorm.values()];
    if (uniqueEntries.length === 0) {
        return true;
    }

    try {
        const writer =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            user;
        const auditTypes = provider.AuditLogTypes ?? [];
        const targetLower = CONVERSATION_SUPPORT_AUDIT_LOG_TYPE.toLowerCase();
        const auditType =
            auditTypes.find((t) => (t.Name ?? '').trim().toLowerCase() === targetLower) ??
            auditTypes.find((t) => (t.Name ?? '').trim().toLowerCase() === 'record read') ??
            null;

        if (!writer || !auditType || typeof provider.GetEntityObject !== 'function') {
            LogError(
                `Support & Compliance read audit failed: missing writer, audit log type '${CONVERSATION_SUPPORT_AUDIT_LOG_TYPE}', or GetEntityObject for ${uniqueEntries.length} conversation(s).`
            );
            return false;
        }

        const conversationIds = uniqueEntries.map((e) => e.ConversationID);
        const ownerUserIds = [...new Set(uniqueEntries.map((e) => e.OwnerUserID).filter((id): id is string => Boolean(id)))];
        const reason = scope.Reason.trim() || 'Scoped Support & Compliance read';
        const descBase = `Support & Compliance read (${scope.ScopeType}, ${uniqueEntries.length} conversation${uniqueEntries.length === 1 ? '' : 's'}): ${reason}`;

        const row = await provider.GetEntityObject<MJAuditLogEntity>(AUDIT_LOG_ENTITY, writer);
        row.NewRecord();
        row.UserID = user.ID;
        row.AuditLogTypeID = auditType.ID;
        row.Status = 'Success';
        row.EntityID = provider.EntityByName?.(CONVERSATIONS_ENTITY)?.ID ?? null;
        row.RecordID = uniqueEntries[0].ConversationID;
        row.Description = descBase.length > 500 ? descBase.slice(0, 497) + '...' : descBase;
        row.Details = JSON.stringify({
            role: SUPPORT_COMPLIANCE_ROLE_NAME,
            reason,
            scopeType: scope.ScopeType,
            scopeValue: scope.ScopeType === 'owner-user' ? scope.OwnerUserID ?? null : scope.ConversationIDs ?? conversationIds,
            conversationCount: uniqueEntries.length,
            conversationId: uniqueEntries.length === 1 ? uniqueEntries[0].ConversationID : undefined,
            conversationIds,
            ownerUserId: ownerUserIds.length === 1 ? ownerUserIds[0] : undefined,
            ownerUserIds,
            readerUserId: user.ID,
        });

        const saved = await row.Save();
        if (!saved) {
            LogError(
                `Support & Compliance batch read audit save failed for ${uniqueEntries.length} conversation(s): ${
                    row.LatestResult?.CompleteMessage ?? 'unknown error'
                }`
            );
            return false;
        }

        return true;
    } catch (error) {
        LogError(
            `Support & Compliance batch read audit threw for ${uniqueEntries.length} conversation(s): ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return false;
    }
}

/**
 * Single-conversation audit helper (used by direct single-record `Load()` / `UserCanReadConversation`).
 * Delegates to {@link RecordConversationSupportReadAuditBatch} with a single-item batch and stated reason.
 */
export async function RecordConversationSupportReadAudit(
    provider: IMetadataProvider,
    user: UserInfo,
    conversationId: string,
    ownerUserId: string | null | undefined,
    auditedKeys?: Set<string>,
    reason = 'Direct Support & Compliance single-record read'
): Promise<boolean> {
    const dedupeKey = `${NormalizeUUID(user.ID)}:${NormalizeUUID(conversationId)}`;
    if (auditedKeys?.has(dedupeKey)) {
        return true;
    }
    const ok = await RecordConversationSupportReadAuditBatch(
        provider,
        user,
        [{ ConversationID: conversationId, OwnerUserID: ownerUserId }],
        {
            ScopeType: 'conversation-id',
            ConversationIDs: [conversationId],
            Reason: reason,
        }
    );
    if (ok) {
        auditedKeys?.add(dedupeKey);
    }
    return ok;
}
